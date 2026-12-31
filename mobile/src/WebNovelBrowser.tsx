import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Keyboard, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';
import {
  deleteWebBookmark,
  loadWebBookmarks,
  saveWebBookmark,
  type WebBookmark,
} from './libraryRepository';
import { canonicalWebUrl } from './webNovelParser';
import { decodeWebPageSnapshot, readySnapshotScript, registerWebPageLoader, type WebPageSnapshot } from './webPageSession';

const EMPTY = '<html><body></body></html>';
let sequence = 0;
function requestId() { return `novel-${Date.now()}-${++sequence}`; }
function snapshotMessage(event: WebViewMessageEvent, id: string, expectedUrl: string): WebPageSnapshot | undefined {
  const page = decodeWebPageSnapshot(event.nativeEvent.data, id, event.nativeEvent.url, expectedUrl);
  return page ? { ...page, url: canonicalWebUrl(page.url) } : undefined;
}
function navigationAllowed(url: string) {
  try { canonicalWebUrl(url); return true; } catch { return url === 'about:blank'; }
}

/** A separate, mounted WebView retains the browser cookie store during downloads. */
export function WebPageWorker() {
  const view = useRef<WebView>(null);
  const [uri, setUri] = useState<string>();
  const lastStarted = useRef(0);
  const pending = useRef<{ id: string; url: string; started: boolean;
    resolve: (page: WebPageSnapshot) => void; reject: (error: Error) => void; cleanup: () => void } | null>(null);
  useEffect(() => {
    const unregister = registerWebPageLoader((input, signal) => new Promise((resolve, reject) => {
      if (pending.current) { reject(new Error('网页正在读取，请稍后重试')); return; }
      if (signal?.aborted) { reject(new Error('下载已取消')); return; }
      let url: string;
      try { url = canonicalWebUrl(input); } catch (error) { reject(error); return; }
      const id = requestId();
      const finishError = (error: Error) => {
        if (pending.current?.id !== id) return;
        const active = pending.current; pending.current = null; active.cleanup();
        view.current?.stopLoading(); reject(error);
      };
      const abort = () => finishError(new Error('下载已取消'));
      const timeout = setTimeout(() => finishError(new Error('网页正文或目录未能稳定加载（读取超时），请等待后重试或在“网上找书”中更换资源')), 35000);
      const poll = setInterval(() => {
        if (pending.current?.id === id && pending.current.started)
          view.current?.injectJavaScript(readySnapshotScript(id, url));
      }, 1500);
      const start = setTimeout(() => {
        if (pending.current?.id !== id) return;
        lastStarted.current = Date.now();
        setUri((previous) => { if (previous === url) view.current?.reload(); return url; });
      }, Math.max(0, lastStarted.current + 1000 - Date.now()));
      const cleanup = () => { clearTimeout(timeout); clearTimeout(start); clearInterval(poll); signal?.removeEventListener('abort', abort); };
      pending.current = { id, url, started: false, resolve, reject: finishError, cleanup };
      signal?.addEventListener('abort', abort, { once: true });
    }));
    return () => { unregister(); pending.current?.reject(new Error('网页读取器已关闭')); };
  }, []);
  return <View pointerEvents="none" style={styles.worker} collapsable={false}>
    <WebView ref={view} source={uri ? { uri } : { html: EMPTY }} javaScriptEnabled domStorageEnabled
      originWhitelist={['http://*', 'https://*', 'about:blank']} sharedCookiesEnabled
      allowFileAccess={false} allowUniversalAccessFromFileURLs={false} setSupportMultipleWindows={false}
      onShouldStartLoadWithRequest={(event) => {
        if (!navigationAllowed(event.url)) return false;
        const active = pending.current;
        // Reader pages may attempt an advertising redirect after their text has loaded.
        // Keep every frame on the requested page; page links are followed by the parser.
        return !active || event.url === 'about:blank' || canonicalWebUrl(event.url) === active.url;
      }}
      onLoadStart={(event) => { const active = pending.current;
        if (active && event.nativeEvent.url === active.url) active.started = true; }}
      onLoadEnd={(event) => { const active = pending.current;
        if (!active?.started) return;
        let finalUrl: string;
        try { finalUrl = canonicalWebUrl(event.nativeEvent.url); } catch { active.reject(new Error('网页地址无效')); return; }
        if (finalUrl !== active.url) { active.reject(new Error('网页跳转到其他地址，请在浏览器打开最终目录重新识别')); return; }
        view.current?.injectJavaScript(readySnapshotScript(active.id, active.url));
      }}
      onError={(event) => { if (pending.current?.started) pending.current.reject(new Error(`网页加载失败：${event.nativeEvent.description}`)); }}
      onHttpError={(event) => { if (pending.current?.started && event.nativeEvent.url === pending.current.url && event.nativeEvent.statusCode >= 400)
        pending.current.reject(new Error(`网页返回 HTTP ${event.nativeEvent.statusCode}`)); }}
      onMessage={(event) => { const active = pending.current; if (!active) return;
        try {
          const page = snapshotMessage(event, active.id, active.url); if (!page) return;
          if (page.url !== active.url) { active.reject(new Error('网页地址与请求不一致')); return; }
          pending.current = null; active.cleanup(); active.resolve(page);
          view.current?.stopLoading();
        } catch (error) { active.reject(error instanceof Error ? error : new Error('网页读取失败')); }
      }} />
  </View>;
}

type Props = { visible: boolean; query: string; onClose: () => void; onInspect: (page: WebPageSnapshot, signal: AbortSignal) => Promise<void> };
export default function WebNovelBrowser({ visible, query, onClose, onInspect }: Props) {
  const view = useRef<WebView>(null);
  const [uri, setUri] = useState('https://www.bing.com/');
  const [navigationRevision, setNavigationRevision] = useState(0);
  const [address, setAddress] = useState(uri);
  const [canGoBack, setCanGoBack] = useState(false);
  const [canGoForward, setCanGoForward] = useState(false);
  const [pageTitle, setPageTitle] = useState('');
  const [webBookmarks, setWebBookmarks] = useState<WebBookmark[]>([]);
  const [showBookmarks, setShowBookmarks] = useState(false);
  const [loading, setLoading] = useState(false);
  const [inspecting, setInspecting] = useState(false);
  const [error, setError] = useState('');
  const navigationUrl = useRef(uri);
  const capture = useRef<{ id: string; url: string; cleanup: () => void } | null>(null);
  const inspectionController = useRef<AbortController | null>(null);
  const visibleBefore = useRef(false);

  const open = useCallback((url: string) => { try { const canonical = canonicalWebUrl(url); Keyboard.dismiss();
    setUri(canonical); setNavigationRevision((value) => value + 1); setAddress(canonical); setError(''); setShowBookmarks(false); }
    catch (error) { setError(error instanceof Error ? error.message : '网址无效'); } }, []);
  const search = useCallback((engine: 'bing' | 'baidu') => {
    const keyword = query.trim();
    const searchText = keyword ? `${keyword} 小说 目录` : '小说 目录';
    open(engine === 'bing' ? `https://www.bing.com/search?q=${encodeURIComponent(searchText)}`
      : `https://www.baidu.com/s?wd=${encodeURIComponent(searchText)}`);
  }, [open, query]);

  useEffect(() => {
    if (visible && !visibleBefore.current) {
      if (/^https?:\/\//i.test(query)) open(query); else search('bing');
      if (typeof loadWebBookmarks === 'function') {
        void Promise.resolve(loadWebBookmarks())
          .then((loaded) => { if (Array.isArray(loaded)) setWebBookmarks(loaded); })
          .catch(() => {});
      }
    }
    visibleBefore.current = visible;
    if (!visible && capture.current) { capture.current.cleanup(); capture.current = null; setInspecting(false); }
    if (!visible) setShowBookmarks(false);
  }, [open, query, search, visible]);
  useEffect(() => () => { if (capture.current) capture.current.cleanup(); inspectionController.current?.abort(); }, []);

  const close = () => {
    inspectionController.current?.abort(); inspectionController.current = null;
    if (capture.current) capture.current.cleanup();
    capture.current = null; setInspecting(false); setShowBookmarks(false); onClose();
  };

  const toggleBookmarkCurrent = async () => {
    try {
      const canonical = canonicalWebUrl(navigationUrl.current || address);
      const exists = webBookmarks.some((item) => item.url === canonical);
      if (exists) {
        const next = typeof deleteWebBookmark === 'function'
          ? await deleteWebBookmark(canonical)
          : webBookmarks.filter((item) => item.url !== canonical);
        setWebBookmarks(next);
      } else {
        const bookmark: WebBookmark = {
          url: canonical,
          title: pageTitle.trim() || new URL(canonical).hostname,
          createdAt: Date.now(),
        };
        const next = typeof saveWebBookmark === 'function'
          ? await saveWebBookmark(bookmark)
          : [bookmark, ...webBookmarks];
        setWebBookmarks(next);
      }
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法收藏当前网址');
    }
  };

  const removeBookmark = async (url: string) => {
    try {
      const next = typeof deleteWebBookmark === 'function'
        ? await deleteWebBookmark(url)
        : webBookmarks.filter((item) => item.url !== url);
      setWebBookmarks(next);
    } catch { /* Ignore bookmark deletion error. */ }
  };

  const currentBookmarked = webBookmarks.some((item) => item.url === navigationUrl.current);

  const inspect = () => {
    if (inspecting) return;
    setError(''); setInspecting(true);
    inspectionController.current = new AbortController();
    const id = requestId();
    const url = navigationUrl.current;
    const observe = () => { if (capture.current?.id === id) view.current?.injectJavaScript(readySnapshotScript(id, url)); };
    const timer = setTimeout(() => {
      if (capture.current?.id !== id) return;
      capture.current.cleanup(); capture.current = null;
      inspectionController.current?.abort(); setInspecting(false);
      setError('正文或目录未能稳定加载，可能仍在加载或停留在占位页面；请等待后重试或更换来源');
    }, 35000);
    const poll = setInterval(observe, 1500);
    capture.current = { id, url, cleanup: () => { clearTimeout(timer); clearInterval(poll); } };
    observe();
  };
  return <Modal visible={visible} animationType="slide" onRequestClose={close}>
    <View style={styles.browser}>
      <View style={styles.row}>
        <Pressable accessibilityLabel="关闭网页搜索" onPress={close} style={styles.button}><Text>{inspecting ? '取消识别' : '返回应用'}</Text></Pressable>
        <Text style={styles.title} numberOfLines={1}>网上找书 · 自选来源</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={currentBookmarked ? '取消收藏当前网页' : '收藏当前网页'}
          disabled={inspecting}
          onPress={() => void toggleBookmarkCurrent()}
          style={[styles.button, currentBookmarked && styles.buttonActive]}
        >
          <Text style={currentBookmarked ? styles.buttonActiveText : undefined}>{currentBookmarked ? '已收藏' : '收藏'}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开网页书签"
          disabled={inspecting}
          onPress={() => setShowBookmarks((openPanel) => !openPanel)}
          style={styles.button}
        >
          <Text>书签 ({webBookmarks.length})</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <Pressable disabled={inspecting} onPress={() => search('bing')} style={styles.button}><Text>必应</Text></Pressable>
        <Pressable disabled={inspecting} onPress={() => search('baidu')} style={styles.button}><Text>百度</Text></Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="网页后退"
          disabled={inspecting || !canGoBack}
          onPress={() => view.current?.goBack()}
          style={[styles.button, (inspecting || !canGoBack) && styles.buttonDisabled]}
        >
          <Text>后退</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="网页前进"
          disabled={inspecting || !canGoForward}
          onPress={() => view.current?.goForward()}
          style={[styles.button, (inspecting || !canGoForward) && styles.buttonDisabled]}
        >
          <Text>前进</Text>
        </Pressable>
      </View>
      <View style={styles.row}>
        <TextInput accessibilityLabel="网页地址" value={address} onChangeText={setAddress} autoCapitalize="none" autoCorrect={false}
          editable={!inspecting} style={styles.address} onSubmitEditing={() => open(address)} returnKeyType="go" />
        <Pressable disabled={inspecting} onPress={() => open(address)} style={styles.button}><Text>前往</Text></Pressable>
      </View>
      {showBookmarks ? (
        <View style={styles.bookmarkPanel}>
          <Text style={styles.bookmarkPanelTitle}>常用书签</Text>
          <FlatList
            data={webBookmarks}
            keyExtractor={(item) => item.url}
            style={{ maxHeight: 180 }}
            ListEmptyComponent={<Text style={styles.caption}>暂无网页书签，点击右上角“收藏”即可保存当前站点</Text>}
            renderItem={({ item }) => (
              <View style={styles.bookmarkItem}>
                <Pressable style={{ flex: 1 }} onPress={() => open(item.url)}>
                  <Text style={styles.bookmarkTitle} numberOfLines={1}>{item.title}</Text>
                  <Text style={styles.bookmarkUrl} numberOfLines={1}>{item.url}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`删除网页书签 ${item.title}`}
                  onPress={() => void removeBookmark(item.url)}
                  style={styles.button}
                >
                  <Text>删除</Text>
                </Pressable>
              </View>
            )}
          />
        </View>
      ) : null}
      <Text style={styles.caption}>打开小说章节或目录后识别；阅读模式会提取正文，减少广告和页面导航干扰。</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      {(loading || inspecting) ? <ActivityIndicator color="#b64c3d" /> : null}
      <View style={styles.page} pointerEvents={inspecting ? 'none' : 'auto'}>
        <WebView key={navigationRevision} ref={view} source={{ uri }} javaScriptEnabled domStorageEnabled sharedCookiesEnabled
          originWhitelist={['http://*', 'https://*']} allowFileAccess={false} allowUniversalAccessFromFileURLs={false}
          setSupportMultipleWindows={false} onShouldStartLoadWithRequest={(event) => navigationAllowed(event.url)}
          onNavigationStateChange={(state) => {
            setCanGoBack(Boolean(state.canGoBack));
            setCanGoForward(Boolean(state.canGoForward));
            if (typeof state.title === 'string') setPageTitle(state.title);
            if (!capture.current) {
              navigationUrl.current = state.url;
              setAddress(state.url);
            }
          }}
          onLoadStart={() => setLoading(true)} onLoadEnd={() => setLoading(false)}
          onError={(event) => { setLoading(false); setError(`网页加载失败：${event.nativeEvent.description}`); }}
          onMessage={async (event) => {
            const active = capture.current; if (!active) return;
            const controller = inspectionController.current;
            try {
              const page = snapshotMessage(event, active.id, active.url); if (!page) return;
              active.cleanup(); capture.current = null;
              if (!controller || controller.signal.aborted) return;
              await onInspect(page, controller.signal);
            } catch (error) {
              if (inspectionController.current !== controller) return;
              active.cleanup(); capture.current = null;
              setError(error instanceof Error ? error.message : '目录识别失败');
            }
            finally { if (inspectionController.current === controller && !capture.current) setInspecting(false); }
          }} />
      </View>
      <Pressable accessibilityLabel="识别当前章节或目录" disabled={inspecting} onPress={inspect}
        style={[styles.inspect, inspecting && { opacity: 0.5 }]}>
        <Text style={styles.inspectText}>{inspecting ? '正在识别章节或目录…' : '识别章节或目录 · 在线阅读或下载'}</Text>
      </Pressable>
    </View>
  </Modal>;
}

const styles = StyleSheet.create({
  worker: { position: 'absolute', width: 1, height: 1, opacity: 0, left: 0, top: 0, overflow: 'hidden' },
  browser: { flex: 1, paddingTop: 38, paddingBottom: 12, backgroundColor: '#f6f2ec' },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, gap: 6, marginBottom: 8 },
  button: { paddingHorizontal: 10, paddingVertical: 8, borderRadius: 10, backgroundColor: '#eee3d6' },
  buttonActive: { backgroundColor: '#b64c3d' },
  buttonActiveText: { color: '#fff', fontWeight: '600' },
  buttonDisabled: { opacity: 0.45 },
  title: { fontSize: 16, fontWeight: '600', flex: 1 },
  address: { flex: 1, padding: 9, backgroundColor: '#fff', borderRadius: 8, fontSize: 13 },
  caption: { marginHorizontal: 14, marginBottom: 8, fontSize: 12, color: '#786c60' },
  error: { marginHorizontal: 14, marginBottom: 8, color: '#b64c3d', fontSize: 13 },
  bookmarkPanel: { marginHorizontal: 10, marginBottom: 8, padding: 10, borderRadius: 12, backgroundColor: '#fffdf9', borderWidth: 1, borderColor: '#e8ded2' },
  bookmarkPanelTitle: { fontSize: 13, fontWeight: '700', color: '#4d392f', marginBottom: 6 },
  bookmarkItem: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6, borderTopWidth: 1, borderTopColor: '#f1e8de' },
  bookmarkTitle: { fontSize: 12, fontWeight: '600', color: '#3e3028' },
  bookmarkUrl: { fontSize: 10, color: '#9c8676', marginTop: 2 },
  page: { flex: 1 },
  inspect: { margin: 10, padding: 14, backgroundColor: '#b64c3d', borderRadius: 12, alignItems: 'center' },
  inspectText: { color: '#fff', fontSize: 16, fontWeight: '600' },
});
