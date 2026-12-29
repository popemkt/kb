package app.kb.capture.device

import app.kb.capture.delivery.Notices
import app.kb.capture.pairing.Pairing
import app.kb.capture.queue.QueuedCapture

/**
 * [Notices] as local notifications, on one channel; a tap opens the queue
 * (`kb://queue`), where the capture can be retried or discarded and a
 * paused store paired again. Posted only when the person allowed
 * notifications; the queue says the same either way.
 */
class DeliveryNotices(private val notifier: Notifier) : Notices {
    override fun refused(entry: QueuedCapture, store: Pairing, reason: String) =
        post(entry.capture.captureId.hashCode(), "${store.name} refused a capture", "${entry.capture.summary()} — $reason")

    override fun paused(store: Pairing, reason: String) =
        post(store.key.hashCode(), "${store.name} stopped accepting this phone", "Captures wait until you pair it again. $reason")

    private fun post(id: Int, title: String, text: String) = notifier.post(Channel.Delivery, id, title, text, notifier.page("kb://queue"))
}
