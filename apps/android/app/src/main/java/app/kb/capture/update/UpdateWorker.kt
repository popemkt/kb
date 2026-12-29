package app.kb.capture.update

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.kb.capture.KbCapture
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Keeps the app up to date in the background: twice a day it asks the feed,
 * and installs what waits unless the person is in the app, which installing
 * closes. A build left waiting for that reason is offered on Stores, and is
 * tried again at the next run.
 */
class UpdateWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result =
        withContext(Dispatchers.IO) {
            val app = KbCapture.of(applicationContext)
            try {
                app.updates.check()?.let { if (!app.installer.inUse) app.installer.install(it.apk) }
                Result.success()
            } catch (_: IOException) {
                Result.retry()
            }
        }

    companion object {
        private const val NAME = "kb-update"

        /**
         * Follows the feed from now on. The app says so again whenever it opens
         * and after each update: that keeps the time of the next check, puts
         * back one Android has lost, and gives a phone what a newer version
         * changes here.
         */
        fun schedule(context: Context) {
            if (!KbCapture.of(context).updates.follows) return
            val request =
                PeriodicWorkRequestBuilder<UpdateWorker>(12, TimeUnit.HOURS)
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                    .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(NAME, ExistingPeriodicWorkPolicy.UPDATE, request)
        }
    }
}
