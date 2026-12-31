package app.kb.capture.notifications

import android.app.BroadcastOptions
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Binder
import android.os.Build
import app.kb.capture.KbCapture
import app.kb.capture.delivery.Answer
import app.kb.capture.delivery.CaptureHost
import app.kb.capture.pairing.Pairing
import app.kb.capture.pairing.Pairings
import java.util.UUID
import kotlin.concurrent.thread
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put

private const val DISTRIBUTOR = "org.unifiedpush.android.distributor."
private const val CONNECTOR = "org.unifiedpush.android.connector."
private const val NTFY = "io.heckel.ntfy"
private const val ACTION = "notifications.subscribe"

/** UnifiedPush through ntfy. Only the kb host supplies content, through the ordinary refresh. */
class Push(private val context: Context, private val pairings: Pairings, private val host: CaptureHost) {
    private fun send(action: String, token: String) {
        val intent = Intent(DISTRIBUTOR + action).setPackage(NTFY)
            .putExtra("token", token)
            .putExtra("application", context.packageName)
        if (Build.VERSION.SDK_INT >= 34) {
            context.sendBroadcast(intent, null, BroadcastOptions.makeBasic().setShareIdentityEnabled(true).toBundle())
        } else {
            val proof = Intent("org.unifiedpush.dummy_app").setPackage(context.packageName)
            intent.putExtra("pi", PendingIntent.getBroadcast(context, 0, proof, PendingIntent.FLAG_IMMUTABLE))
            context.sendBroadcast(intent)
        }
    }

    fun unregister(store: Pairing) {
        store.connector?.let { send("UNREGISTER", it) }
    }

    fun refresh() {
        val register = Intent(DISTRIBUTOR + "REGISTER").setPackage(NTFY)
        if (context.packageManager.queryBroadcastReceivers(register, 0).isEmpty()) return
        for (store in pairings.all.value) {
            if (store.paused != null) continue
            runCatching {
                val address = pairings.endpoint(store)
                val body = CaptureHost.body(ACTION, buildJsonObject { address?.let { put("endpoint", it) } })
                val answer = host.call(store.url, pairings.token(store), ACTION, body)
                if (answer !is Answer.Ok || pairings.byKey(store.key) != store) return@runCatching
                if (answer.output.jsonObject["enabled"] != JsonPrimitive(true)) {
                    unregister(store)
                    if (store.connector != null) pairings.update(store.key) { it.copy(connector = null, sealedEndpoint = null) }
                    return@runCatching
                }
                val token = store.connector ?: UUID.randomUUID().toString().also { id ->
                    pairings.update(store.key) { it.copy(connector = id) }
                }
                send("REGISTER", token)
            }
        }
    }
}

/** Allows ntfy to bind briefly before broadcasting to a sleeping process. */
class WakeService : Service() {
    override fun onBind(intent: Intent) = Binder()
}

class PushReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val token = intent.getStringExtra("token") ?: return
        val stores = KbCapture.of(context).pairings
        if (stores.all.value.none { it.connector == token && it.paused == null }) return
        val pending = goAsync()
        thread {
            try {
                when (intent.action) {
                    CONNECTOR + "NEW_ENDPOINT" -> {
                        val endpoint = intent.getStringExtra("endpoint") ?: return@thread
                        if (endpoint.length <= 2048 && stores.received(token, endpoint)) NoticeWorker.refresh(context)
                    }
                    CONNECTOR + "MESSAGE" -> {
                        NoticeWorker.refresh(context)
                        intent.getStringExtra("id")?.let { id ->
                            context.sendBroadcast(Intent(DISTRIBUTOR + "MESSAGE_ACK").setPackage(NTFY)
                                .putExtra("token", token).putExtra("id", id))
                        }
                    }
                    CONNECTOR + "UNREGISTERED", CONNECTOR + "REGISTRATION_FAILED" -> stores.received(token, null)
                }
            } finally {
                pending.finish()
            }
        }
    }
}
