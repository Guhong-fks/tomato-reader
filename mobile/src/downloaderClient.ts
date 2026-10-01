let serviceUrl = '';
export type DownloaderMode = 'native' | 'service';
let mode: DownloaderMode = 'native';

export function configureDownloaderMode(value: DownloaderMode) { mode = value; }
export function isStandaloneDownloader(): boolean { return mode === 'native'; }

export function normalizeDownloaderUrl(value: string): string {
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('请输入有效的 HTTP 或 HTTPS 下载服务地址');
  }
  if (url.pathname !== '/') throw new Error('请输入服务根地址，例如 http://192.168.1.10:5000');
  return url.origin;
}

export function configureDownloader(value: string) {
  serviceUrl = value ? normalizeDownloaderUrl(value) : '';
  mode = value ? 'service' : 'native';
}

export async function downloaderRequest(
  path: string,
  timeoutMs = 20000,
  signal?: AbortSignal,
  body?: unknown,
  endpoint = serviceUrl,
): Promise<unknown> {
  if (!endpoint) throw new Error('请先在“发现书籍”中连接下载服务');
  if (signal?.aborted) throw new Error('下载已取消');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort, { once: true });
  const timeout = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(`${endpoint}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      signal: controller.signal,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error(response.ok ? '下载服务返回无效 JSON' : `下载服务返回 HTTP ${response.status}`);
    }
    if (!response.ok) {
      const error = typeof payload === 'object' && payload !== null && 'error' in payload ? payload.error : '';
      throw new Error(typeof error === 'string' && error ? error : `下载服务返回 HTTP ${response.status}`);
    }
    return payload;
  } catch (error) {
    if (signal?.aborted) throw new Error('下载已取消');
    if (controller.signal.aborted) throw new Error('下载服务请求超时，请重试；服务会保留已完成章节');
    if (error instanceof TypeError) throw new Error('无法连接下载服务，请确认服务已启动、地址正确且手机与电脑网络互通');
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

export async function checkDownloaderConnection(value: string): Promise<string> {
  const url = normalizeDownloaderUrl(value);
  const result = await downloaderRequest('/api/health', 8000, undefined, undefined, url);
  if (typeof result !== 'object' || result === null || !('service' in result) || result.service !== 'tomato-downloader'
    || !('version' in result) || result.version !== 1) {
    throw new Error('该地址不是兼容的番茄下载服务');
  }
  if ('upstreamConfigured' in result && result.upstreamConfigured === false
    && !('multiSource' in result && result.multiSource === true)) {
    throw new Error('下载服务尚未配置第三方 API，请在服务端设置 TOMATO_API_URL 后重启服务');
  }
  return url;
}
