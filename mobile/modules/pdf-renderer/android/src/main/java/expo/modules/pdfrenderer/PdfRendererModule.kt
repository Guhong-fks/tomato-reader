package expo.modules.pdfrenderer

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.ServiceConnection
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.Message
import android.os.Messenger
import android.os.ParcelFileDescriptor
import expo.modules.kotlin.Promise
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

private data class PendingRequest(
  val requestId: String,
  val sessionId: String,
  val generation: Long,
  val action: Int,
  val pdfFile: File,
  val finalOutFile: File,
  val tempOutFile: File,
  val pageIndex: Int,
  val maxWidth: Int,
  val promise: Promise,
  val cancelled: AtomicBoolean = AtomicBoolean(false),
  val sent: AtomicBoolean = AtomicBoolean(false),
)

class PdfRendererModule : Module() {
  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val pendingRequests = ConcurrentHashMap<String, PendingRequest>()
  private val sessionGenerations = ConcurrentHashMap<String, AtomicLong>()
  private val serviceLock = Any()

  private var remoteMessenger: Messenger? = null
  private var isBinding = false
  private var isBound = false

  private val replyHandler = object : Handler(Looper.getMainLooper()) {
    override fun handleMessage(msg: Message) {
      if (msg.what != MSG_REPLY) {
        super.handleMessage(msg)
        return
      }
      val data = msg.data
      val requestId = data.getString(KEY_REQUEST_ID).orEmpty()
      val pending = pendingRequests.remove(requestId) ?: return
      handleServiceReply(pending, data)
    }
  }

  private val replyMessenger = Messenger(replyHandler)

  private val serviceConnection = object : ServiceConnection {
    override fun onServiceConnected(name: ComponentName?, service: IBinder?) {
      val messenger = Messenger(service)
      val queuedToSend = mutableListOf<PendingRequest>()
      synchronized(serviceLock) {
        remoteMessenger = messenger
        isBinding = false
        isBound = true
        for (req in pendingRequests.values) {
          if (!req.cancelled.get() && !req.sent.get()) {
            queuedToSend.add(req)
          }
        }
      }
      for (req in queuedToSend) {
        dispatchToService(req, messenger)
      }
    }

    override fun onServiceDisconnected(name: ComponentName?) {
      synchronized(serviceLock) {
        remoteMessenger = null
        isBinding = false
        isBound = false
      }
      failAllPending("PDF_PROCESS_CRASHED", "PDF 渲染进程异常退出，文件可能已损坏")
    }
  }

  override fun definition() = ModuleDefinition {
    Name("TomatoPdfRenderer")

    AsyncFunction("inspectPdf") { fileUri: String, probeOutputUri: String, probeMaxWidth: Int, promise: Promise ->
      val requestId = "inspect-${System.nanoTime()}"
      enqueueRequest(
        requestId = requestId,
        sessionId = "__inspect__",
        action = MSG_INSPECT_PDF,
        fileUri = fileUri,
        outputUri = probeOutputUri,
        pageIndex = 0,
        maxWidth = probeMaxWidth,
        promise = promise,
      )
    }

    AsyncFunction("renderPage") {
        sessionId: String,
        fileUri: String,
        pageIndex: Int,
        targetWidthPx: Int,
        outputUri: String,
        requestId: String,
        promise: Promise ->
      enqueueRequest(
        requestId = requestId,
        sessionId = sessionId,
        action = MSG_RENDER_PAGE,
        fileUri = fileUri,
        outputUri = outputUri,
        pageIndex = pageIndex,
        maxWidth = targetWidthPx,
        promise = promise,
      )
    }

    Function("cancelRequest") { requestId: String ->
      val pending = pendingRequests.remove(requestId) ?: return@Function
      pending.cancelled.set(true)
      safeDelete(pending.tempOutFile)
      pending.promise.reject("PDF_CANCELLED", "PDF 渲染请求已取消", null)
    }

    Function("invalidateSession") { sessionId: String ->
      val gen = sessionGenerations.computeIfAbsent(sessionId) { AtomicLong(0) }
      val newGen = gen.incrementAndGet()
      val iterator = pendingRequests.entries.iterator()
      while (iterator.hasNext()) {
        val entry = iterator.next()
        val req = entry.value
        if (req.sessionId == sessionId && req.generation < newGen) {
          iterator.remove()
          req.cancelled.set(true)
          safeDelete(req.tempOutFile)
          req.promise.reject("PDF_CANCELLED", "PDF 会话已切换或关闭", null)
        }
      }
    }

    OnDestroy {
      failAllPending("PDF_MODULE_DESTROYED", "PDF 渲染模块已关闭")
      unbindServiceSafely()
    }
  }

  private fun enqueueRequest(
    requestId: String,
    sessionId: String,
    action: Int,
    fileUri: String,
    outputUri: String,
    pageIndex: Int,
    maxWidth: Int,
    promise: Promise,
  ) {
    val pdfFile = resolveLocalFile(fileUri)
    if (!pdfFile.exists() || !pdfFile.isFile) {
      promise.reject("PDF_NOT_FOUND", "PDF 文件不存在", null)
      return
    }
    val finalOutFile = resolveLocalFile(outputUri)
    val parentDir = finalOutFile.parentFile
    if (parentDir != null && !parentDir.exists()) {
      parentDir.mkdirs()
    }
    val tempOutFile = File(parentDir, "${finalOutFile.name}.tmp.${requestId.replace(Regex("[^a-zA-Z0-9_-]"), "_")}")
    val generation = sessionGenerations.computeIfAbsent(sessionId) { AtomicLong(0) }.get()

    val req = PendingRequest(
      requestId = requestId,
      sessionId = sessionId,
      generation = generation,
      action = action,
      pdfFile = pdfFile,
      finalOutFile = finalOutFile,
      tempOutFile = tempOutFile,
      pageIndex = pageIndex,
      maxWidth = maxWidth,
      promise = promise,
    )
    pendingRequests[requestId] = req

    val messenger = ensureServiceBound()
    if (messenger != null) {
      dispatchToService(req, messenger)
    }
  }

  private fun ensureServiceBound(): Messenger? {
    synchronized(serviceLock) {
      remoteMessenger?.let { return it }
      if (!isBinding) {
        isBinding = true
        val intent = Intent(context, IsolatedPdfRenderService::class.java)
        val bound = try {
          context.bindService(intent, serviceConnection, Context.BIND_AUTO_CREATE)
        } catch (_: Throwable) {
          false
        }
        if (!bound) {
          isBinding = false
          failAllPending("PDF_SERVICE_UNAVAILABLE", "无法启动 PDF 隔离渲染服务")
        }
      }
      return null
    }
  }

  private fun dispatchToService(req: PendingRequest, messenger: Messenger) {
    if (req.cancelled.get() || !req.sent.compareAndSet(false, true)) {
      return
    }
    var pdfPfd: ParcelFileDescriptor? = null
    var outPfd: ParcelFileDescriptor? = null
    try {
      pdfPfd = ParcelFileDescriptor.open(req.pdfFile, ParcelFileDescriptor.MODE_READ_ONLY)
      outPfd = ParcelFileDescriptor.open(
        req.tempOutFile,
        ParcelFileDescriptor.MODE_CREATE or ParcelFileDescriptor.MODE_TRUNCATE or ParcelFileDescriptor.MODE_WRITE_ONLY,
      )
      val msg = Message.obtain(null, req.action).apply {
        replyTo = replyMessenger
        data = Bundle().apply {
          putString(KEY_REQUEST_ID, req.requestId)
          putParcelable(KEY_PDF_FD, pdfPfd)
          putParcelable(KEY_OUT_FD, outPfd)
          putInt(KEY_PAGE_INDEX, req.pageIndex)
          putInt(KEY_MAX_WIDTH, req.maxWidth)
        }
      }
      messenger.send(msg)
    } catch (t: Throwable) {
      pendingRequests.remove(req.requestId)
      safeDelete(req.tempOutFile)
      if (!req.cancelled.get()) {
        req.promise.reject("PDF_IPC_ERROR", t.message ?: "无法发送 PDF 渲染请求", t)
      }
    } finally {
      try {
        pdfPfd?.close()
      } catch (_: Throwable) {
      }
      try {
        outPfd?.close()
      } catch (_: Throwable) {
      }
    }
  }

  private fun handleServiceReply(req: PendingRequest, data: Bundle) {
    val currentGen = sessionGenerations[req.sessionId]?.get() ?: 0L
    if (req.cancelled.get() || req.generation < currentGen) {
      safeDelete(req.tempOutFile)
      req.promise.reject("PDF_CANCELLED", "PDF 渲染请求已失效", null)
      return
    }

    val ok = data.getBoolean(KEY_OK, false)
    if (!ok) {
      safeDelete(req.tempOutFile)
      val code = data.getString(KEY_ERROR_CODE) ?: "PDF_RENDER_FAILED"
      val message = data.getString(KEY_ERROR_MESSAGE) ?: "PDF 渲染失败"
      req.promise.reject(code, message, null)
      return
    }

    try {
      if (!req.tempOutFile.exists() || req.tempOutFile.length() <= 0L) {
        safeDelete(req.tempOutFile)
        req.promise.reject("PDF_EMPTY_OUTPUT", "PDF 页面渲染输出为空", null)
        return
      }
      if (req.finalOutFile.exists()) {
        req.finalOutFile.delete()
      }
      if (!req.tempOutFile.renameTo(req.finalOutFile)) {
        req.tempOutFile.copyTo(req.finalOutFile, overwrite = true)
        safeDelete(req.tempOutFile)
      }
      req.promise.resolve(
        mapOf(
          "uri" to Uri.fromFile(req.finalOutFile).toString(),
          "pageCount" to data.getInt(KEY_PAGE_COUNT, 0),
          "width" to data.getInt(KEY_WIDTH, 0),
          "height" to data.getInt(KEY_HEIGHT, 0),
          "pageWidth" to data.getInt(KEY_PAGE_WIDTH, 0),
          "pageHeight" to data.getInt(KEY_PAGE_HEIGHT, 0),
        ),
      )
    } catch (t: Throwable) {
      safeDelete(req.tempOutFile)
      req.promise.reject("PDF_CACHE_WRITE_FAILED", t.message ?: "无法保存渲染页面", t)
    }
  }

  private fun failAllPending(code: String, message: String) {
    val iterator = pendingRequests.entries.iterator()
    while (iterator.hasNext()) {
      val entry = iterator.next()
      val req = entry.value
      iterator.remove()
      safeDelete(req.tempOutFile)
      if (!req.cancelled.get()) {
        req.promise.reject(code, message, null)
      }
    }
  }

  private fun unbindServiceSafely() {
    synchronized(serviceLock) {
      if (isBound || isBinding) {
        try {
          context.unbindService(serviceConnection)
        } catch (_: Throwable) {
        }
      }
      remoteMessenger = null
      isBinding = false
      isBound = false
    }
  }

  private fun resolveLocalFile(uriString: String): File {
    return if (uriString.startsWith("file://")) {
      File(Uri.parse(uriString).path ?: uriString.removePrefix("file://"))
    } else {
      File(uriString)
    }
  }

  private fun safeDelete(file: File) {
    try {
      if (file.exists()) file.delete()
    } catch (_: Throwable) {
    }
  }
}
