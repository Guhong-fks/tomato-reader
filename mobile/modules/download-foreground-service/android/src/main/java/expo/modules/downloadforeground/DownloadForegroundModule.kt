package expo.modules.downloadforeground

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class DownloadForegroundModule : Module() {
  private val context: Context?
    get() = appContext.reactContext

  override fun definition() = ModuleDefinition {
    Name("TomatoDownloadForeground")

    AsyncFunction("requestNotificationPermission") {
      val ctx = context ?: return@AsyncFunction false
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) return@AsyncFunction true
      val granted = ContextCompat.checkSelfPermission(
        ctx,
        Manifest.permission.POST_NOTIFICATIONS,
      ) == PackageManager.PERMISSION_GRANTED
      if (granted) return@AsyncFunction true
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      activity.runOnUiThread {
        try {
          ActivityCompat.requestPermissions(
            activity,
            arrayOf(Manifest.permission.POST_NOTIFICATIONS),
            PERMISSION_REQUEST_CODE,
          )
        } catch (_: Throwable) {
          // Ignore if activity cannot display permission dialog.
        }
      }
      return@AsyncFunction false
    }

    AsyncFunction("startOrUpdate") { title: String, detail: String, completed: Int, total: Int ->
      val ctx = context ?: return@AsyncFunction false
      if (DownloadForegroundService.isRunning) {
        val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        if (manager != null) {
          try {
            val notification = DownloadForegroundService.buildNotification(ctx, title, detail, completed, total)
            manager.notify(DownloadForegroundService.NOTIFICATION_ID, notification)
            return@AsyncFunction true
          } catch (_: Throwable) {
            // Fall through to service intent.
          }
        }
      }
      val intent = Intent(ctx, DownloadForegroundService::class.java).apply {
        action = DownloadForegroundService.ACTION_UPDATE
        putExtra(DownloadForegroundService.EXTRA_TITLE, title)
        putExtra(DownloadForegroundService.EXTRA_DETAIL, detail)
        putExtra(DownloadForegroundService.EXTRA_COMPLETED, completed)
        putExtra(DownloadForegroundService.EXTRA_TOTAL, total)
      }
      return@AsyncFunction try {
        ContextCompat.startForegroundService(ctx, intent)
        true
      } catch (_: Throwable) {
        false
      }
    }

    AsyncFunction("stop") {
      val ctx = context ?: return@AsyncFunction null
      try {
        if (DownloadForegroundService.isRunning) {
          val intent = Intent(ctx, DownloadForegroundService::class.java).apply {
            action = DownloadForegroundService.ACTION_STOP
          }
          ctx.startService(intent)
        } else {
          ctx.stopService(Intent(ctx, DownloadForegroundService::class.java))
        }
        val manager = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager
        manager?.cancel(DownloadForegroundService.NOTIFICATION_ID)
      } catch (_: Throwable) {
        // Ignore cleanup errors when process is shutting down.
      }
      null
    }

    OnDestroy {
      val ctx = context ?: return@OnDestroy
      try {
        ctx.stopService(Intent(ctx, DownloadForegroundService::class.java))
      } catch (_: Throwable) {
        // Best-effort cleanup on destroy.
      }
    }
  }

  companion object {
    private const val PERMISSION_REQUEST_CODE = 4202
  }
}
