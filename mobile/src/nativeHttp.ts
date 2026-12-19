import { decodeWebText } from './webText';

const nextRequests = new Map<string, number>();

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(new Error('请求已取消'));
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(new Error('请求已取消')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, ms);
    signal.addEventListener('abort', abort, { once: true });
  });
}

type PublicRequestOptions = {
  method?: 'GET' | 'POST';
  body?: string;
  headers?: Record<string, string>;
  credentials?: 'omit' | 'include';
  /** One declared verification navigation may return to its exact query-free path. */
  verificationReturnUrl?: string;
};

/** Public-source requests only: no service credentials, no arbitrary redirects. */
export async function nativeRequestText(url: string, signal?: AbortSignal, timeoutMs = 25000,
  options: PublicRequestOptions = {}): Promise<string> {
  if (signal?.aborted) throw new Error('下载已取消');
  const origin = new URL(url).origin;
  const delay = Math.max(0, (nextRequests.get(origin) ?? 0) - Date.now());
  nextRequests.set(origin, Date.now() + delay + 1000);
  try {
    if (delay) await pause(delay, signal ?? new AbortController().signal);
    let response: Response | undefined;
    let lastAttemptTimedOut = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (signal?.aborted) throw new Error('下载已取消');
      lastAttemptTimedOut = false;
      const attemptController = new AbortController();
      const abortAttempt = () => attemptController.abort();
      signal?.addEventListener('abort', abortAttempt, { once: true });
      const timeout = setTimeout(() => {
        lastAttemptTimedOut = true;
        attemptController.abort();
      }, timeoutMs);
      try {
        response = await fetch(url, { signal: attemptController.signal, credentials: options.credentials ?? 'omit',
          method: options.method ?? 'GET', body: options.body, headers: {
          Accept: 'text/html,application/json',
          'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
          ...options.headers,
        } });
      } catch (error) {
        if (signal?.aborted) throw error;
        if (attempt === 2) {
          if (lastAttemptTimedOut) throw new Error('书源请求超时，请重试');
          throw error;
        }
        await pause(attempt === 0 ? 1000 : 2000, signal ?? new AbortController().signal);
        continue;
      } finally {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', abortAttempt);
      }
      if ((response.status === 429 || response.status >= 500) && attempt < 2) {
        await pause(attempt === 0 ? 1000 : 2000, signal ?? new AbortController().signal);
        continue;
      }
      break;
    }
    if (!response) throw new Error('书源没有返回响应');
    if (!response.ok) throw new Error(`书源返回 HTTP ${response.status}`);
    if (response.url && new URL(response.url).href !== url) {
      const destination = new URL(response.url);
      const requested = new URL(url);
      const expected = options.verificationReturnUrl ? new URL(options.verificationReturnUrl) : undefined;
      const verificationReturn = requested.searchParams.has('challenge') && expected
        && expected.origin === requested.origin && expected.pathname === requested.pathname
        && !expected.search && !expected.hash && !expected.username && !expected.password
        && destination.href === expected.href;
      if (!verificationReturn) throw new Error(`书源跳转到其他页面，已停止读取（${destination.origin}${destination.pathname}）`);
    }
    const declaredLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > 4 * 1024 * 1024) throw new Error('网页过大，已停止读取');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length > 4 * 1024 * 1024) throw new Error('网页过大，已停止读取');
    return decodeWebText(bytes, response.headers.get('content-type') ?? '');
  } catch (error) {
    if (signal?.aborted) throw new Error('下载已取消');
    if (error instanceof TypeError || (error instanceof Error && /fetch failed|network request failed/i.test(error.message))) {
      throw new Error('无法访问书源，请检查手机网络或更换书源');
    }
    throw error;
  }
}
