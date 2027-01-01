package app.kb.capture.notifications

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import app.kb.capture.KbCapture
import app.kb.capture.device.Channel
import app.kb.capture.pairing.Pairing
import app.kb.capture.shell.Routes
import kotlin.concurrent.thread

class Alarm : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val pending = goAsync()
        thread {
            try {
                KbCapture.of(context).agenda.wake()
                if (intent.action != null) NoticeWorker.schedule(context)
            } finally {
                pending.finish()
            }
        }
    }

    companion object {
        fun exact(manager: AlarmManager): Boolean = Build.VERSION.SDK_INT < 31 || manager.canScheduleExactAlarms()

        fun arm(context: Context, at: Long?) {
            val manager = context.getSystemService(AlarmManager::class.java)
            val wake = PendingIntent.getBroadcast(context, 0, Intent(context, Alarm::class.java), PendingIntent.FLAG_IMMUTABLE)
            if (at == null) return manager.cancel(wake)
            if (exact(manager)) {
                try {
                    return manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake)
                } catch (_: SecurityException) {
                    // Access withdrawn during scheduling. Keep a best-effort wakeup.
                }
            }
            manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, wake)
        }

        fun post(app: KbCapture, store: Pairing, item: Notice) {
            val tap = app.notifier.page(Routes.notification(store.key, item.node))
            app.notifier.post(
                Channel.Reminders, "${store.key}/${item.id}".hashCode(), item.title, store.name, tap,
                timeout = item.timeout,
            )
        }
    }
}
