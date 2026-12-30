package app.kb.capture.notifications

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import app.kb.capture.KbCapture
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class NoticeWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        val app = KbCapture.of(applicationContext)
        app.agenda.refresh()
        app.push.refresh()
        Result.success()
    }

    companion object {
        fun schedule(context: Context) {
            val periodic = PeriodicWorkRequestBuilder<NoticeWorker>(15, TimeUnit.MINUTES)
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .build()
            WorkManager.getInstance(context).enqueueUniquePeriodicWork("kb-notices", ExistingPeriodicWorkPolicy.UPDATE, periodic)
            refresh(context)
        }

        fun refresh(context: Context) {
            WorkManager.getInstance(context).enqueueUniqueWork(
                "kb-notices-now", ExistingWorkPolicy.REPLACE, OneTimeWorkRequestBuilder<NoticeWorker>().build(),
            )
        }
    }
}
