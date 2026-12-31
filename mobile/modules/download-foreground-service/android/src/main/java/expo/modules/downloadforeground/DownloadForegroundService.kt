package expo.modules.downloadforeground

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

class DownloadForegroundService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      ACTION_STOP -> {
        isRunning = false
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
        return START_NOT_STICKY
      }
      ACTION_UPDATE -> {
        val title = intent.getStringExtra(EXTRA_TITLE)?.takeIf { it.isNotBlank() } ?: "正在下载小说"
        val detail = intent.getStringExtra(EXTRA_DETAIL)?.takeIf { it.isNotBlank() } ?: "正在后台同步章节…"
        val completed = intent.getIntExtra(EXTRA_COMPLETED, 0).coerceAtLeast(0)
        val total = intent.getIntExtra(EXTRA_TOTAL, 0).coerceAtLeast(0)
        val notification = buildNotification(this, title, detail, completed, total)
        try {
          if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ServiceCompat.startForeground(
              this,
              NOTIFICATION_ID,
              notification,
              ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC,
            )
          } else {
            startForeground(NOTIFICATION_ID, notification)
          }
          isRunning = true
        } catch (_: Throwable) {
          isRunning = false
          stopSelf()
        }
        return START_NOT_STICKY
      }
      else -> {
        isRunning = false
        stopSelf()
        return START_NOT_STICKY
      }
    }
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    isRunning = false
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    isRunning = false
    super.onDestroy()
  }

  companion object {
    const val ACTION_UPDATE = "expo.modules.downloadforeground.ACTION_UPDATE"
    const val ACTION_STOP = "expo.modules.downloadforeground.ACTION_STOP"
    const val EXTRA_TITLE = "title"
    const val EXTRA_DETAIL = "detail"
    const val EXTRA_COMPLETED = "completed"
    const val EXTRA_TOTAL = "total"
    const val CHANNEL_ID = "tomato_reader_download_channel"
    const val NOTIFICATION_ID = 4201

    @Volatile
    var isRunning: Boolean = false

    fun ensureChannel(context: Context) {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
      val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as? NotificationManager ?: return
      if (manager.getNotificationChannel(CHANNEL_ID) != null) return
      val channel = NotificationChannel(
        CHANNEL_ID,
        "小说下载进度",
        NotificationManager.IMPORTANCE_LOW,
      ).apply {
        description = "展示后台章节下载进度"
        setShowBadge(false)
      }
      manager.createNotificationChannel(channel)
    }

    fun buildNotification(
      context: Context,
      title: String,
      detail: String,
      completed: Int,
      total: Int,
    ): Notification {
      ensureChannel(context)
      val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
        flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
      }
      val pendingFlags = PendingIntent.FLAG_UPDATE_CURRENT or
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) PendingIntent.FLAG_IMMUTABLE else 0
      val contentIntent = launchIntent?.let {
        PendingIntent.getActivity(context, 0, it, pendingFlags)
      }
      val iconRes = context.applicationInfo.icon.takeIf { it != 0 } ?: android.R.drawable.stat_sys_download
      val builder = NotificationCompat.Builder(context, CHANNEL_ID)
        .setSmallIcon(iconRes)
        .setContentTitle(title)
        .setContentText(detail)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setPriority(NotificationCompat.PRIORITY_LOW)
        .setCategory(NotificationCompat.CATEGORY_PROGRESS)
      if (contentIntent != null) {
        builder.setContentIntent(contentIntent)
      }
      if (total > 0) {
        builder.setProgress(total, completed.coerceAtMost(total), false)
      } else {
        builder.setProgress(0, 0, true)
      }
      return builder.build()
    }
  }
}
