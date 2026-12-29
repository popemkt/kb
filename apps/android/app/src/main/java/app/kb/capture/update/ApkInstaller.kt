package app.kb.capture.update

import android.app.ActivityManager
import android.app.ActivityManager.RunningAppProcessInfo
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageInstaller
import android.content.pm.PackageInstaller.SessionParams
import android.os.Build
import androidx.core.content.IntentCompat
import app.kb.capture.KbCapture
import app.kb.capture.R
import app.kb.capture.device.Channel
import java.io.File

/**
 * Hands an APK of this app to Android, which replaces the app with it. From
 * Android 12 on, an app that installed its own last version may do so
 * without asking. Until it has, and on older versions, Android wants the
 * person's word, and [InstallAnswers] asks for it.
 */
class ApkInstaller(private val context: Context) {
    /** Whether the person has the app on screen, which installing would close. */
    val inUse: Boolean
        get() = RunningAppProcessInfo().also(ActivityManager::getMyMemoryState).importance <= RunningAppProcessInfo.IMPORTANCE_VISIBLE

    /** Asks Android to install [apk]; the answer comes to [InstallAnswers], unless it replaces the app first. */
    fun install(apk: File) {
        val installer = context.packageManager.packageInstaller
        // One left unanswered keeps its own copy of an APK that has since been replaced.
        installer.mySessions.forEach { runCatching { installer.abandonSession(it.sessionId) } }
        val params = SessionParams(SessionParams.MODE_FULL_INSTALL)
        params.setAppPackageName(context.packageName)
        params.setSize(apk.length())
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) params.setRequireUserAction(SessionParams.USER_ACTION_NOT_REQUIRED)
        val id = installer.createSession(params)
        installer.openSession(id).use { session ->
            session.openWrite("kb.apk", 0, apk.length()).use { out ->
                apk.inputStream().use { it.copyTo(out) }
                session.fsync(out)
            }
            session.commit(answers(id).intentSender)
        }
    }

    /** Android writes its answer into this intent, so from 12 on it has to be declared mutable. */
    private fun answers(id: Int): PendingIntent {
        val mutable = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) PendingIntent.FLAG_MUTABLE else 0
        return PendingIntent.getBroadcast(context, id, Intent(context, InstallAnswers::class.java), PendingIntent.FLAG_UPDATE_CURRENT or mutable)
    }
}

/**
 * What Android answers an install with. When it wants the person's word, its
 * own question is shown at once if they are in the app, and from a
 * notification if not. A refusal is said the same two ways.
 */
class InstallAnswers : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = KbCapture.of(context)
        when (intent.getIntExtra(PackageInstaller.EXTRA_STATUS, PackageInstaller.STATUS_FAILURE)) {
            PackageInstaller.STATUS_PENDING_USER_ACTION -> {
                val question = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_INTENT, Intent::class.java) ?: return
                question.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                if (app.installer.inUse) {
                    context.startActivity(question)
                } else {
                    app.notifier.post(Channel.Updates, NOTICE, context.getString(R.string.update_ready), app.updates.waiting.value?.version.orEmpty(), question)
                }
            }
            // This is the new version, started to hear it.
            PackageInstaller.STATUS_SUCCESS -> UpdateWorker.schedule(context)
            // The person said no, or a newer install took this one's place.
            PackageInstaller.STATUS_FAILURE_ABORTED -> Unit
            else ->
                app.notifier.post(
                    Channel.Updates,
                    NOTICE,
                    context.getString(R.string.update_refused),
                    intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE).orEmpty(),
                )
        }
    }

    private companion object {
        const val NOTICE = 1
    }
}
