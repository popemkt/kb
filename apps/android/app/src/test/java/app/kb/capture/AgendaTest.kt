package app.kb.capture

import app.kb.capture.delivery.Answer
import app.kb.capture.delivery.CaptureHost
import app.kb.capture.notifications.Agenda
import app.kb.capture.notifications.DeliveryAccess
import app.kb.capture.notifications.Screen
import app.kb.capture.delivery.NoAnswer
import org.junit.Assert.assertTrue
import app.kb.capture.shell.Routes
import app.kb.capture.storage.RealDisk
import java.io.File
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Test

class AgendaTest {
    @Test
    fun distributorTokensAreScopedToOnePairing() {
        val stores = newPairings(tempDir())
        for (id in listOf("a", "b")) {
            stores.save(id, id, "https://$id", id, listOf(1), "now")
            stores.update(id) { it.copy(connector = "for-$id") }
        }
        assertEquals(false, stores.received("unknown", "first"))
        assertEquals(true, stores.received("for-a", "first"))
        assertEquals(false, stores.received("for-a", "first"))
        assertEquals(true, stores.received("for-a", "changed"))
        assertEquals("changed", stores.endpoint(stores.byKey("a")!!))
        assertEquals(null, stores.endpoint(stores.byKey("b")!!))
        stores.forget("a")
        assertEquals(false, stores.received("for-a", "stale"))
    }

    @Test
    fun replacementCancellationAndOfflineRecovery() = runTest {
        val root = tempDir()
        val pairings = newPairings(root)
        val stores = listOf("a", "b").map { pairings.save(it, it, "https://$it", it, listOf(1), "now") }
        var now = 100L
        var alarm: Long? = null
        val seen = mutableListOf<String>()
        val times = mutableMapOf("a" to 200L, "b" to 200L)
        var offline = false
        val host = CaptureHost { _, token, action, _ ->
            assertEquals("notifications.upcoming", action)
            if (offline) Answer.Unauthorized("old host")
            else {
                val item = times[token]?.let { """{"id":"same","title":"Dentist","node":"n","at":$it}""" }.orEmpty()
                Answer.Ok(Json.parseToJsonElement("""{"items":[$item]}"""))
            }
        }
        fun restart() = Agenda(File(root, "agenda"), RealDisk(), pairings, host,
            arm = { alarm = it }, post = { p, n -> seen.add(p.key + n.title) }, now = { now })
        val app = restart()
        app.refresh()
        assertEquals(200L, alarm)
        times["a"] = 300L
        times.remove("b")
        app.refresh()
        assertEquals(300L, alarm)
        offline = true
        restart().refresh()
        now = 300L
        restart().wake()
        offline = false
        restart().refresh()
        assertEquals(listOf("aDentist"), seen)
        assertEquals(null, alarm)
        val link = Routes.notification("a", "one/two")
        assertEquals("https://a/node/one%2Ftwo", Routes.forLink(link, stores.last(), stores = stores))
        assertEquals(Routes.STORES, Routes.forLink(link, stores.last()))
    }

    private val allowed = DeliveryAccess(notifications = true, reminders = true, exact = true, restricted = false)

    @Test
    fun testsShareTheEarliestAlarmSurviveRefreshAndLeaveNoReceipt() = runTest {
        val root = tempDir()
        val file = File(root, "agenda")
        val pairings = newPairings(root)
        val stores = listOf("a", "b").map { pairings.save(it, it, "https://$it", it, listOf(1), "now") }
        var now = 0L
        var alarm: Long? = null
        val shown = mutableListOf<String>()
        var empty = false
        val host = CaptureHost { url, token, action, _ ->
            assertEquals("notifications.upcoming", action)
            assertEquals("https://$token", url)
            val at = if (token == "a") 5000 else 20000
            val item = if (empty) "" else """{"id":"r","node":"n","title":"Real","at":$at}"""
            Answer.Ok(Json.parseToJsonElement("""{"items":[$item]}"""))
        }
        fun restart() = Agenda(file, RealDisk(), pairings, host, { alarm = it }, { store, notice ->
            shown.add(store.key + notice.title)
            val link = Routes.notification(store.key, notice.node)
            if (notice.node == null) assertEquals("https://a/", Routes.forLink(link, stores.last(), stores = stores))
        }, { now })
        restart().refresh()
        empty = true
        assertEquals(null, restart().test("a", allowed))
        now = 1000
        assertEquals(null, restart().test("a", allowed))
        assertEquals(5000L, alarm)
        now = 5000
        restart().wake()
        assertEquals(listOf("aReal"), shown)
        assertEquals(11000L, alarm)
        empty = false
        restart().refresh()
        now = 11000
        restart().wake()
        restart().wake()
        assertEquals(20000L, alarm)
        assertEquals(listOf("aReal", "aTest notification"), shown)
        assertTrue(!file.readText().contains("test", ignoreCase = true))
        now = 20000
        restart().wake()
        assertEquals(listOf("aReal", "aTest notification", "bReal"), shown)
        assertEquals(null, alarm)
    }

    @Test
    fun aBlockedTestNeverChangesTheSchedule() {
        val root = tempDir()
        val file = File(root, "agenda")
        val pairings = newPairings(root)
        pairings.save("a", "A", "https://a", "a", listOf(1), "now")
        var reply: Answer = Answer.Unreachable(NoAnswer.Refused)
        var manifest: Answer = Answer.Unauthorized("revoked")
        val host = CaptureHost { _, token, action, _ ->
            assertEquals("a", token)
            when (action) {
                "kb.manifest" -> manifest
                "notifications.upcoming" -> reply
                else -> error("unexpected action")
            }
        }
        val agenda = Agenda(file, RealDisk(), pairings, host, { error("armed") }, { _, _ -> error("posted") })
        fun reason() = agenda.test("a", allowed)!!.message
        assertTrue(reason().contains("Cannot reach A"))
        reply = Answer.Unreachable(NoAnswer.Offline)
        assertEquals(Screen.Network, agenda.test("a", allowed)?.screen)
        reply = Answer.Unauthorized("forbidden")
        assertTrue(reason().contains("Pair the store again"))
        manifest = Answer.Ok(Json.parseToJsonElement("{}"))
        assertTrue(reason().contains("Update kb"))
        reply = Answer.Refused("unknown_action", "old host")
        assertTrue(reason().contains("Update kb"))
        reply = Answer.Ok(Json.parseToJsonElement("""{"items":[{"id":"test","title":"Test","at":1,"node":null}]}"""))
        assertTrue(reason().contains("invalid"))
        reply = Answer.Ok(Json.parseToJsonElement("""{"items":[]}"""))
        for (access in listOf(allowed.copy(notifications = false), allowed.copy(reminders = false),
            allowed.copy(exact = false), allowed.copy(restricted = true))) {
            assertEquals(access.problem(), agenda.test("a", access))
        }
        pairings.update("a") { it.copy(paused = "revoked") }
        assertTrue(reason().contains("Pair the store again"))
        pairings.forget("a")
        assertTrue(reason().contains("Pair the store again"))
        assertTrue(!file.exists())
    }
}
