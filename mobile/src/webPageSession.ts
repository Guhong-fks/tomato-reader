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
  // Host-owned polling bounds the wait and is cancelled with the capture. Do not
  // compare outerHTML: ad attributes, scripts and clocks can mutate forever.
  return `(()=>{
    const requestId=${JSON.stringify(requestId)},expectedUrl=${JSON.stringify(expectedUrl)};
    const url=location.href.split('#')[0],now=Date.now();
    let state=window.__novelStableCapture;
    if(!state||state.requestId!==requestId||state.expectedUrl!==expectedUrl||state.url!==url){
      state=window.__novelStableCapture={requestId,expectedUrl,url,text:'',since:now,count:0,sent:false};
    }
    if(url!==expectedUrl||document.readyState==='loading'||!document.body){state.count=0;return;}
    if(state.sent)return;
    const nodes=Array.from(document.querySelectorAll('#chaptercontent,#chapter-content,#booktxt,#content,#nr,#readcontent,.readcontent,.content-main,.read-content,.chapter-content,.chaptercontent,article,main'));
    let text='';
    for(const node of (nodes.length?nodes:[document.body])){
      let value=node.innerText||'';
      for(const noise of node.querySelectorAll('script,style,noscript,iframe,nav,header,footer,aside,[role="navigation"],[role="banner"],[aria-hidden="true"],.ad,.ads,.advertisement,[id^="ad_"],[class^="ad-"]')){
        const ignored=noise.innerText;if(ignored)value=value.split(ignored).join('');
      }
      value=value.replace(/\\s+/g,' ').trim();
      if(value.length>text.length)text=value;
    }
    const placeholder=/^(?:(?:正文|章节|内容)?(?:正在)?加载中|正在(?:加载|读取)(?:正文|章节|内容)?|loading)(?:[\\s，,。.!！…]*(?:请稍(?:候|后)|please wait))?[\\s，,。.!！…]*$/i;
    if(!text||(text.length<100&&placeholder.test(text))){state.count=0;state.text='';return;}
    if(text!==state.text||!state.count){state.text=text;state.since=now;state.count=1;return;}
    state.count++;
    if(state.count>=3&&now-state.since>=2400){state.sent=true;${snapshotScript(requestId)}}
  })();true;`;
}

/** The native listener reports the sender origin; compatibility bridges can report a full URL. */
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
