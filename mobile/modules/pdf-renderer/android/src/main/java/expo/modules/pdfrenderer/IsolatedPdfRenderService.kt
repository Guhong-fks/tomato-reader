package expo.modules.pdfrenderer

import android.app.Service
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sqrt

internal const val MSG_RENDER_PAGE = 1
internal const val MSG_INSPECT_PDF = 2
internal const val MSG_REPLY = 3

internal const val KEY_REQUEST_ID = "requestId"
internal const val KEY_PDF_FD = "pdfFd"
internal const val KEY_OUT_FD = "outFd"
internal const val KEY_PAGE_INDEX = "pageIndex"
internal const val KEY_MAX_WIDTH = "maxWidth"

internal const val KEY_OK = "ok"
internal const val KEY_ERROR_CODE = "errorCode"
internal const val KEY_ERROR_MESSAGE = "errorMessage"
internal const val KEY_PAGE_COUNT = "pageCount"
internal const val KEY_WIDTH = "width"
internal const val KEY_HEIGHT = "height"
internal const val KEY_PAGE_WIDTH = "pageWidth"
internal const val KEY_PAGE_HEIGHT = "pageHeight"

private const val MAX_RENDER_DIMENSION_PX = 2400
private const val MAX_RENDER_PIXELS = 4_500_000.0
private const val DEFAULT_MAX_WIDTH_PX = 1200

class IsolatedPdfRenderService : Service() {
  private val worker: ExecutorService = Executors.newSingleThreadExecutor()

  private val incomingHandler = object : Handler(Looper.getMainLooper()) {
    override fun handleMessage(msg: Message) {
      if (msg.what != MSG_RENDER_PAGE && msg.what != MSG_INSPECT_PDF) {
        super.handleMessage(msg)
        return
      }
      val replyTo = msg.replyTo ?: return
      val data = Bundle(msg.data)
      val action = msg.what
      worker.execute {
        val replyBundle = processRequest(action, data)
        val replyMsg = Message.obtain(null, MSG_REPLY).apply {
          this.data = replyBundle
        }
        try {
          replyTo.send(replyMsg)
        } catch (_: Throwable) {
          // Client process may have unbound or terminated.
        }
      }
    }
  }

  private val messenger = Messenger(incomingHandler)

  override fun onBind(intent: Intent?): IBinder = messenger.binder

  override fun onDestroy() {
    worker.shutdownNow()
    super.onDestroy()
  }

  private fun processRequest(action: Int, data: Bundle): Bundle {
    data.classLoader = ParcelFileDescriptor::class.java.classLoader
    val requestId = data.getString(KEY_REQUEST_ID).orEmpty()
    val pdfFd = getParcelFileDescriptor(data, KEY_PDF_FD)
    val outFd = getParcelFileDescriptor(data, KEY_OUT_FD)
    val pageIndex = data.getInt(KEY_PAGE_INDEX, 0)
    val requestedMaxWidth = data.getInt(KEY_MAX_WIDTH, DEFAULT_MAX_WIDTH_PX)
      .coerceIn(120, MAX_RENDER_DIMENSION_PX)

    try {
      if (pdfFd == null || outFd == null) {
        return errorBundle(requestId, "PDF_IO", "PDF 渲染句柄无效")
      }

      var renderer: PdfRenderer? = null
      try {
        renderer = PdfRenderer(pdfFd)
        val pageCount = renderer.pageCount
        if (pageCount <= 0) {
          return errorBundle(requestId, "PDF_EMPTY", "PDF 文件没有可阅读的页面")
        }

        val targetPageIndex = if (action == MSG_INSPECT_PDF) 0 else pageIndex
        if (targetPageIndex < 0 || targetPageIndex >= pageCount) {
          return errorBundle(requestId, "PDF_PAGE_RANGE", "PDF 页码超出范围")
        }

        var page: PdfRenderer.Page? = null
        var bitmap: Bitmap? = null
        try {
          page = renderer.openPage(targetPageIndex)
          val pageWidth = max(1, page.width)
          val pageHeight = max(1, page.height)
          val (renderWidth, renderHeight) = computeTargetSize(pageWidth, pageHeight, requestedMaxWidth)

          bitmap = Bitmap.createBitmap(renderWidth, renderHeight, Bitmap.Config.ARGB_8888)
          val canvas = Canvas(bitmap)
          canvas.drawColor(Color.WHITE)
          page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)

          FileOutputStream(outFd.fileDescriptor).use { stream ->
            val compressed = bitmap.compress(Bitmap.CompressFormat.JPEG, 90, stream)
            stream.flush()
            if (!compressed) {
              return errorBundle(requestId, "PDF_ENCODE", "PDF 页面图像编码失败")
            }
          }

          return Bundle().apply {
            putBoolean(KEY_OK, true)
            putString(KEY_REQUEST_ID, requestId)
            putInt(KEY_PAGE_COUNT, pageCount)
            putInt(KEY_WIDTH, renderWidth)
            putInt(KEY_HEIGHT, renderHeight)
            putInt(KEY_PAGE_WIDTH, pageWidth)
            putInt(KEY_PAGE_HEIGHT, pageHeight)
          }
        } finally {
          bitmap?.recycle()
          try {
            page?.close()
          } catch (_: Throwable) {
          }
        }
      } catch (_: SecurityException) {
        return errorBundle(requestId, "PDF_ENCRYPTED", "暂不支持受密码保护的 PDF 文件")
      } catch (_: IOException) {
        return errorBundle(requestId, "PDF_CORRUPT", "PDF 文件损坏或格式无效")
      } catch (_: IllegalStateException) {
        return errorBundle(requestId, "PDF_CORRUPT", "PDF 文件无法正常解析")
      } catch (_: OutOfMemoryError) {
        return errorBundle(requestId, "PDF_OOM", "PDF 页面过大，内存不足以渲染")
      } catch (t: Throwable) {
        return errorBundle(requestId, "PDF_RENDER_FAILED", t.message ?: "PDF 渲染失败")
      } finally {
        try {
          renderer?.close()
        } catch (_: Throwable) {
        }
      }
    } finally {
      try {
        pdfFd?.close()
      } catch (_: Throwable) {
      }
      try {
        outFd?.close()
      } catch (_: Throwable) {
      }
    }
  }

  private fun computeTargetSize(pageWidth: Int, pageHeight: Int, maxWidth: Int): Pair<Int, Int> {
    val scaleByWidth = maxWidth.toDouble() / pageWidth.toDouble()
    var width = max(1, (pageWidth * scaleByWidth).roundToInt())
    var height = max(1, (pageHeight * scaleByWidth).roundToInt())

    val maxDim = max(width, height)
    if (maxDim > MAX_RENDER_DIMENSION_PX) {
      val factor = MAX_RENDER_DIMENSION_PX.toDouble() / maxDim.toDouble()
      width = max(1, (width * factor).roundToInt())
      height = max(1, (height * factor).roundToInt())
    }

    val pixels = width.toDouble() * height.toDouble()
    if (pixels > MAX_RENDER_PIXELS) {
      val factor = sqrt(MAX_RENDER_PIXELS / pixels)
      width = max(1, min(MAX_RENDER_DIMENSION_PX, (width * factor).roundToInt()))
      height = max(1, min(MAX_RENDER_DIMENSION_PX, (height * factor).roundToInt()))
    }

    return Pair(width, height)
  }

  private fun errorBundle(requestId: String, code: String, message: String): Bundle {
    return Bundle().apply {
      putBoolean(KEY_OK, false)
      putString(KEY_REQUEST_ID, requestId)
      putString(KEY_ERROR_CODE, code)
      putString(KEY_ERROR_MESSAGE, message)
    }
  }

  private fun getParcelFileDescriptor(data: Bundle, key: String): ParcelFileDescriptor? {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      data.getParcelable(key, ParcelFileDescriptor::class.java)
    } else {
      @Suppress("DEPRECATION")
      data.getParcelable(key)
    }
  }
}
