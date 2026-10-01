export type WebPageSnapshot = { url: string; html: string };
export type WebPageLoader = (url: string, signal?: AbortSignal) => Promise<WebPageSnapshot>;

const MAX_URL_LENGTH = 1536;
const MAX_HTML_LENGTH = 4 * 1024 * 1024;
const NOT_READY = '网页读取器尚未就绪，请重试';

let registeredLoader: WebPageLoader | undefined;

export function registerWebPageLoader(loader: WebPageLoader): () => void {
  registeredLoader = loader;
  return () => {
    if (registeredLoader === loader) registeredLoader = undefined;
  };
}

function canonicalUrl(value: string): string {
  if (value.length > MAX_URL_LENGTH) throw new Error('网页地址无效');
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('网页地址无效');
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('网页地址无效');
  }
  parsed.hash = '';
  return parsed.href;
}

export async function requestWebPage(url: string, signal?: AbortSignal): Promise<WebPageSnapshot> {
  const checkCancelled = () => { if (signal?.aborted) { const error = new Error('下载已取消'); error.name = 'AbortError'; throw error; } };
  checkCancelled();
  const requestedCanonical = canonicalUrl(url);
  const loader = registeredLoader;
  if (!loader) throw new Error(NOT_READY);

  const snapshot = await loader(url, signal);
  checkCancelled();
  if (!snapshot || typeof snapshot.url !== 'string' || !snapshot.url.length ||
      typeof snapshot.html !== 'string' || !snapshot.html.length) {
    throw new Error('网页读取结果无效');
  }
  if (snapshot.html.length > MAX_HTML_LENGTH) throw new Error('网页内容过大');
  if (canonicalUrl(snapshot.url) !== requestedCanonical) throw new Error('网页地址与请求不一致');
  return snapshot;
}

export function snapshotScript(requestId: string): string {
  const encodedRequestId = JSON.stringify(requestId);
  return `(()=>{const requestId=${encodedRequestId};const url=location.href;const html=document.documentElement.outerHTML;window.ReactNativeWebView.postMessage(JSON.stringify({kind:'novel-snapshot',requestId,url,html}));})();true;`;
}

export function readySnapshotScript(requestId: string, expectedUrl: string): string {
  // Interactive means the full document has been parsed, even if images or ads keep loading.
  return `if(document.readyState!=='loading'&&location.href.split('#')[0]===${JSON.stringify(expectedUrl)}){${snapshotScript(requestId)}}true;`;
}

/** Android's WebMessageListener reports the sender origin; older bridges report a full URL. */
export function decodeWebPageSnapshot(data: string, requestId: string, nativeUrl: string, expectedUrl: string): WebPageSnapshot | undefined {
  if (data.length > 8 * 1024 * 1024) throw new Error('网页内容过大');
  let parsed: unknown;
  try { parsed = JSON.parse(data); } catch { return; }
  if (!parsed || typeof parsed !== 'object') return;
  const value = parsed as Record<string, unknown>;
  if (value.kind !== 'novel-snapshot' || value.requestId !== requestId) return;
  if (typeof value.url !== 'string' || typeof value.html !== 'string' || !value.html || value.html.length > MAX_HTML_LENGTH)
    throw new Error('网页读取结果无效或内容过大');
  const url = canonicalUrl(value.url);
  if (url !== canonicalUrl(expectedUrl) || new URL(url).origin !== new URL(canonicalUrl(nativeUrl)).origin)
    throw new Error('网页响应地址不一致');
  return { url, html: value.html };
}
