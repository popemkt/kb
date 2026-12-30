package app.kb.capture

import android.app.Application
import app.kb.capture.notifications.Push
import app.kb.capture.notifications.Agenda
import app.kb.capture.notifications.Alarm
import android.content.Context
import android.os.Build
import app.kb.capture.delivery.Deliverer
import app.kb.capture.delivery.DeliveryWorker
import app.kb.capture.delivery.HttpCaptureHost
import app.kb.capture.device.DeliveryNotices
import app.kb.capture.device.Notifier
import app.kb.capture.delivery.Pairer
import app.kb.capture.pairing.KeystoreVault
import app.kb.capture.pairing.Pairings
import app.kb.capture.queue.CaptureQueue
import app.kb.capture.shell.Shell
import app.kb.capture.storage.RealDisk
import app.kb.capture.storage.fsyncDirectory
import app.kb.capture.update.ApkInstaller
import app.kb.capture.update.HttpFeed
import app.kb.capture.update.Updates
import java.io.File

/**
 * The app's one composition root: the queue, the pairings and the host
 * client every page, receiver and worker share in this process. It
 * schedules no delivery itself: WorkManager starts this process to run the
 * worker, and a schedule here would replace the very run it started.
 */
class KbCapture : Application() {
    private val disk by lazy { RealDisk(::fsyncDirectory) }
    val queue by lazy { CaptureQueue(File(filesDir, "capture-queue"), disk) }
    val pairings by lazy { Pairings(File(filesDir, "pairings.json"), KeystoreVault(), disk) }
    private val host by lazy { HttpCaptureHost() }
    val push by lazy { Push(this, pairings, host) }
    val notifier by lazy { Notifier(this) }
    val agenda by lazy {
        Agenda(File(filesDir, "notifications.json"), disk, pairings, host,
            arm = { Alarm.arm(this, it) },
            post = { store, item -> Alarm.post(this, store, item) },
        )
    }
    val deliverer by lazy { Deliverer(queue, pairings, host, DeliveryNotices(notifier)) }
    val pairer by lazy { Pairer(queue, pairings, host) }
    val installer by lazy { ApkInstaller(this) }
    val updates by lazy { Updates(File(filesDir, "updates"), BuildConfig.VERSION_CODE, BuildConfig.FEED.takeIf { it.isNotEmpty() }?.let { HttpFeed(it) }) }
    val shell by lazy {
        Shell(
            queue,
            pairings,
            pairer,
            deliverSoon = { DeliveryWorker.schedule(this) },
            deviceName = Build.MODEL ?: "Android",
            updates = updates,
            install = installer::install,
            version = BuildConfig.VERSION_NAME,
        )
    }

    companion object {
        fun of(context: Context): KbCapture = context.applicationContext as KbCapture
    }
}
