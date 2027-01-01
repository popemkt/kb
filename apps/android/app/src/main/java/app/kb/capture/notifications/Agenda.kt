package app.kb.capture.notifications

import app.kb.capture.capture.PayloadWriter
import app.kb.capture.delivery.Answer
import app.kb.capture.delivery.CaptureHost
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
data class Notice(val id: String, val at: Long, val title: String, val node: String)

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
            items.size <= 128 && items.all { it.at in from until to && it.id.isNotBlank() && it.node.isNotBlank() }
        ) Read.Success(items) else Read.Failure(answer)
    }

    /** Serialise refreshes, never holding up an alarm on network I/O. */
    suspend fun refresh() = refreshLock.withLock {
        wake()
        for (store in pairings.all.value) {
            if (store.paused != null) continue
            val read = runCatching { fetch(store) }.getOrNull() as? Read.Success ?: continue
            if (pairings.byKey(store.key) == store) reconcile { key, pending -> if (key == store.key) read.items else pending }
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
                val key = "${store.key}/${item.id}/${item.at}"
                if (key in delivered) continue
                if (item.at > time) future.add(item)
                else if (item.at >= time - RECENT) {
                    delivered[key] = item.at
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
