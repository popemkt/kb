package app.kb.capture.notifications

import app.kb.capture.capture.PayloadWriter
import app.kb.capture.delivery.Answer
import app.kb.capture.delivery.CaptureHost
import app.kb.capture.delivery.NoAnswer
import app.kb.capture.pairing.Pairing
import app.kb.capture.pairing.Pairings
import app.kb.capture.storage.Disk
import app.kb.capture.storage.Durable
import java.io.File
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.put

@Serializable
data class Notice(val id: String, val at: Long, val title: String, val node: String?) {
    /** Store-level notices originate on this device and cannot recur in a host snapshot. */
    val local get() = node == null
    val timeout get() = if (local) 60_000L else 0L
    val lookback get() = if (local) timeout else RECENT

    fun receipt(store: Pairing) = if (local) null else "${store.key}/$id/$at"
}

@Serializable
private data class Snapshot(val items: List<Notice>)

@Serializable
private data class Schedule(
    val pending: Map<String, List<Notice>> = emptyMap(),
    val delivered: Map<String, Long> = emptyMap(),
)

private sealed interface Read {
    data class Success(val items: List<Notice>) : Read
    data class Failure(val answer: Answer) : Read
}

private const val ACTION = "notifications.upcoming"
private const val RECENT = 30 * 60_000L
private val pairAgain = Problem("This phone is no longer paired. Pair the store again.")

/** off-graph: device-local — an offline alarm cache and delivery receipts for this phone. */
class Agenda(
    private val file: File,
    private val disk: Disk,
    private val pairings: Pairings,
    private val host: CaptureHost,
    private val arm: (Long?) -> Unit,
    private val post: (Pairing, Notice) -> Unit,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val refreshLock = Mutex()
    private val json = PayloadWriter.json

    private fun fetch(store: Pairing): Read {
        val from = now() - RECENT
        val to = from + 7 * 86_400_000L
        val body = CaptureHost.body(ACTION, buildJsonObject { put("from", from); put("to", to) })
        val answer = host.call(store.url, pairings.token(store), ACTION, body)
        if (answer !is Answer.Ok) return Read.Failure(answer)
        val items = runCatching { json.decodeFromJsonElement<Snapshot>(answer.output).items }.getOrNull()
        return if (items != null &&
            items.size <= 128 && items.all { it.at in from until to && it.id.isNotBlank() && !it.node.isNullOrBlank() }
        ) Read.Success(items) else Read.Failure(answer)
    }

    /** Serialise refreshes, never holding up an alarm on network I/O. */
    suspend fun refresh() = refreshLock.withLock {
        wake()
        for (store in pairings.all.value) {
            if (store.paused != null) continue
            val read = runCatching { fetch(store) }.getOrNull() as? Read.Success ?: continue
            if (pairings.byKey(store.key) == store) reconcile { key, pending ->
                if (key == store.key) pending.filter { it.local } + read.items else pending
            }
        }
    }

    /** Prove a fresh read without replacing or clearing the store's cached reminders. */
    fun test(key: String, access: DeliveryAccess): Problem? {
        val store = pairings.byKey(key)?.takeIf { it.paused == null } ?: return pairAgain
        access.problem()?.let { return it }
        val read = fetch(store)
        if (read is Read.Failure) return problem(store, read.answer)
        val current = pairings.byKey(key)
        if (current == null || current.paused != null || current.sealedToken != store.sealedToken) return pairAgain
        val test = Notice("test", now() + 10_000L, "Test notification", null)
        reconcile { target, pending ->
            if (target == key) pending.filterNot { it.local } + test else pending
        }
        return null
    }

    private fun problem(store: Pairing, answer: Answer): Problem {
        val upgrade = Problem("This store does not support notifications. Update kb on the server.")
        fun unavailable(failure: Answer.Unreachable) = Problem(
            "Cannot reach ${store.name} because ${failure.why.words}",
            if (failure.why == NoAnswer.Offline) Screen.Network else null,
        )
        return when (answer) {
            is Answer.Unauthorized -> {
                // The capture wire deliberately hides unknown actions behind a 403.
                when (val probe = host.manifest(store.url, pairings.token(store))) {
                    is Answer.Ok -> upgrade
                    is Answer.Unreachable -> unavailable(probe)
                    else -> pairAgain
                }
            }
            is Answer.Unreachable -> unavailable(answer)
            is Answer.Refused -> if (answer.code == "unknown_action") upgrade else Problem("The store refused the notification read.")
            is Answer.Ok -> Problem("The store returned invalid notifications.")
        }
    }

    fun wake() = reconcile { _, pending -> pending }

    /** Alarm intents have no payload. A late or repeated intent consults the newest schedule. */
    @Synchronized
    private fun reconcile(update: (String, List<Notice>) -> List<Notice>) {
        val before = runCatching { json.decodeFromString<Schedule>(disk.read(file).decodeToString()) }.getOrDefault(Schedule())
        val time = now()
        val delivered = before.delivered.filterValues { it >= time - RECENT }.toMutableMap()
        val pending = mutableMapOf<String, List<Notice>>()
        val due = mutableListOf<Pair<Pairing, Notice>>()
        for (store in pairings.all.value) {
            if (store.paused != null) continue
            val items = update(store.key, before.pending[store.key].orEmpty())
            val future = mutableListOf<Notice>()
            for (item in items) {
                val key = item.receipt(store)
                if (key != null && key in delivered) continue
                if (item.at > time) future.add(item)
                else if (item.at >= time - item.lookback) {
                    if (key != null) delivered[key] = item.at
                    due.add(store to item)
                }
            }
            if (future.isNotEmpty()) pending[store.key] = future
        }
        val next = Schedule(pending, delivered)
        if (next != before) Durable.replace(disk, file) { it.write(json.encodeToString(next).toByteArray()) }
        arm(pending.values.flatten().minOfOrNull { it.at })
        for ((store, item) in due) post(store, item)
    }
}
