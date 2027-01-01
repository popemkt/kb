package app.kb.capture.notifications

import android.app.ActivityManager
import android.app.AlarmManager
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import app.kb.capture.device.Channel

/** Only restrictions Android can report. Battery optimisation alone is normal. */
data class DeliveryAccess(
    val notifications: Boolean,
    val reminders: Boolean,
    val exact: Boolean,
    val restricted: Boolean,
) {
    fun problem(): Problem? = when {
        !notifications -> Problem("Notifications are off for kb.", Screen.Notifications)
        !reminders -> Problem("The Reminders channel is off.", Screen.Reminders)
        !exact -> Problem("Allow alarms and reminders for kb to ring on time.", Screen.Alarms)
        restricted -> Problem("Battery settings restrict kb in the background. Allow background use.", Screen.App)
        else -> null
    }

    companion object {
        fun read(context: Context): DeliveryAccess {
            val manager = context.getSystemService(NotificationManager::class.java)
            return DeliveryAccess(
                notifications = manager.areNotificationsEnabled(),
                reminders = manager.getNotificationChannel(Channel.Reminders.id)?.importance != NotificationManager.IMPORTANCE_NONE,
                exact = Alarm.exact(context.getSystemService(AlarmManager::class.java)),
                restricted = Build.VERSION.SDK_INT >= 28 && context.getSystemService(ActivityManager::class.java).isBackgroundRestricted,
            )
        }
    }
}

data class Problem(val message: String, val screen: Screen? = null)

enum class Screen {
    Notifications, Reminders, Alarms, App, Network;

    fun intent(packageName: String): Intent {
        val app = Uri.fromParts("package", packageName, null)
        return when (this) {
            Notifications -> Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
            Reminders -> Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, packageName)
                .putExtra(Settings.EXTRA_CHANNEL_ID, Channel.Reminders.id)
            Alarms -> Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, app)
            App -> Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, app)
            Network -> Intent(Settings.ACTION_WIRELESS_SETTINGS)
        }
    }
}
