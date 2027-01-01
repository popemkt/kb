package app.kb.capture.device

import android.Manifest
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.annotation.StringRes
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import app.kb.capture.R
import app.kb.capture.shell.ShellActivity

/** What the app notifies about, each a channel the person can silence in Android's settings. */
enum class Channel(val id: String, @StringRes val label: Int, @StringRes val about: Int, val importance: Int) {
    Reminders("reminders", R.string.channel_reminders, R.string.channel_reminders_description, NotificationManager.IMPORTANCE_HIGH),
    Delivery("delivery", R.string.channel_delivery, R.string.channel_delivery_description, NotificationManager.IMPORTANCE_DEFAULT),
    Updates("updates", R.string.channel_updates, R.string.channel_updates_description, NotificationManager.IMPORTANCE_LOW),
}

/** Posts the app's local notifications, when the person allowed them. */
class Notifier(private val context: Context) {
    /** Posts [title] and [text] in place of the last one with [id] on [channel]; a tap opens [tap]. */
    fun post(channel: Channel, id: Int, title: String, text: String, tap: Intent = page("kb://stores"), timeout: Long = 0) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            return
        }
        val manager = NotificationManagerCompat.from(context)
        manager.createNotificationChannel(
            NotificationChannel(channel.id, context.getString(channel.label), channel.importance).apply {
                description = context.getString(channel.about)
            },
        )
        val open = PendingIntent.getActivity(context, channel.ordinal, tap, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        val notification =
            NotificationCompat.Builder(context, channel.id)
                .setSmallIcon(R.drawable.ic_capture)
                .setColor(ContextCompat.getColor(context, R.color.kb_primary))
                .setContentTitle(title)
                .setContentText(text)
                .setStyle(NotificationCompat.BigTextStyle().bigText(text))
                .setContentIntent(open)
                .setAutoCancel(true)
                .setTimeoutAfter(timeout)
                .build()
        try {
            manager.notify(channel.id, id, notification)
        } catch (_: SecurityException) {
            // Permission withdrawn between the check and the post: the app's pages still show it.
        }
    }

    /** Opens the app at [link]. */
    fun page(link: String): Intent =
        Intent(Intent.ACTION_VIEW, Uri.parse(link), context, ShellActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
}
