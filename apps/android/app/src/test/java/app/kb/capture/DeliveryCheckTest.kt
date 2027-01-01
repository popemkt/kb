package app.kb.capture

import android.app.ActivityManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.provider.Settings
import app.kb.capture.device.Channel
import app.kb.capture.notifications.DeliveryAccess
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowAlarmManager

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class DeliveryCheckTest {
    @Test
    fun androidRestrictionsOpenTheCorrespondingSettings() {
        val app = RuntimeEnvironment.getApplication()
        val manager = app.getSystemService(NotificationManager::class.java)
        val activity = shadowOf(app.getSystemService(ActivityManager::class.java))
        fun settings() = DeliveryAccess.read(app).problem()!!.screen!!.intent(app.packageName)
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        shadowOf(manager).setNotificationsEnabled(true)
        assertNull(DeliveryAccess.read(app).problem())

        activity.setBackgroundRestricted(true)
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, settings().action)
        assertEquals("package:${app.packageName}", settings().dataString)
        activity.setBackgroundRestricted(false)
        ShadowAlarmManager.setCanScheduleExactAlarms(false)
        assertEquals(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM, settings().action)
        assertEquals("package:${app.packageName}", settings().dataString)
        ShadowAlarmManager.setCanScheduleExactAlarms(true)
        manager.createNotificationChannel(NotificationChannel(Channel.Reminders.id, "Reminders", NotificationManager.IMPORTANCE_NONE))
        assertEquals(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS, settings().action)
        assertEquals(Channel.Reminders.id, settings().getStringExtra(Settings.EXTRA_CHANNEL_ID))
        shadowOf(manager).setNotificationsEnabled(false)
        assertEquals(Settings.ACTION_APP_NOTIFICATION_SETTINGS, settings().action)
        assertEquals(app.packageName, settings().getStringExtra(Settings.EXTRA_APP_PACKAGE))
    }
}
