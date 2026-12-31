package app.kb.capture

import app.kb.capture.delivery.Answer
import app.kb.capture.delivery.CaptureHost
import app.kb.capture.notifications.Agenda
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
}
