const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadSession(bindings = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../src/webPageSession.ts'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, URL, Error, JSON, ...bindings });
  return result.exports;
}

function browserHarness(component) {
  let now = 100000, sequence = 0;
  const timers = new Map(), scripts = [], effects = [];
  const bindings = { Date: { now: () => now }, AbortController,
    setTimeout(fn, ms) { const id = ++sequence; timers.set(id, { fn, at: now + ms }); return id; },
    setInterval(fn, ms) { const id = ++sequence; timers.set(id, { fn, at: now + ms, interval: ms }); return id; },
    clearTimeout: (id) => timers.delete(id), clearInterval: (id) => timers.delete(id) };
  const session = loadSession(bindings);
  const react = { useCallback: (callback) => callback, useRef: (current) => ({ current }), useState: (value) => [value, () => {}],
    useEffect: (fn) => effects.push(fn), createElement(type, props, ...children) {
      if (type === 'WebView' && props.ref) props.ref.current = { injectJavaScript: (script) => scripts.push(script), stopLoading() {} };
      return { type, props: props || {}, children };
    } };
  const result = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/WebNovelBrowser.tsx'), 'utf8');
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS,
    target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React } }).outputText, {
    ...bindings, exports: result.exports, module: result, require(name) {
      if (name === 'react') return react;
      if (name === 'react-native-webview') return { WebView: 'WebView' };
      if (name === 'react-native') return { ...Object.fromEntries(['ActivityIndicator','FlatList','Modal','Pressable','Text','TextInput','View'].map((n) => [n,n])),
        StyleSheet: { create: (s) => s }, Keyboard: { dismiss() {} } };
      if (name === './libraryRepository') return {
        loadWebBookmarks: async () => [],
        saveWebBookmark: async (item) => [item],
        deleteWebBookmark: async () => [],
      };
      if (name === './webPageSession') return session;
      if (name === './webNovelParser') return { canonicalWebUrl: (url) => new URL(url).href };
      throw new Error(name);
    } });
  const tree = component === 'worker' ? result.exports.WebPageWorker() : result.exports.default({ visible: true, query: '', onClose() {}, onInspect: async () => {} });
  const cleanups = effects.map((fn) => fn());
  const nodes = [];
  function walk(node) { if (!node || typeof node !== 'object') return; nodes.push(node); (node.children || []).flat().forEach(walk); }
  walk(tree);
  return { session, scripts, timers, nodes, web: nodes.find((n) => n.type === 'WebView').props,
    unmount() { cleanups.forEach((fn) => fn?.()); },
    tick(ms) { const target = now + ms; while (true) {
      const next = [...timers].sort((a,b) => a[1].at-b[1].at)[0];
      if (!next || next[1].at > target) break;
      now = next[1].at; if (next[1].interval) next[1].at += next[1].interval; else timers.delete(next[0]); next[1].fn();
    } now = target; } };
}

test('worker load-end cannot bypass stability and cancellation clears all host timers', async () => {
  const app = browserHarness('worker'), controller = new AbortController();
  const url = 'https://example.com/book/1.html';
  const result = app.session.requestWebPage(url, controller.signal);
  const rejected = assert.rejects(result, /下载已取消/);
  app.tick(0);
  app.web.onLoadStart({ nativeEvent: { url } });
  app.web.onLoadEnd({ nativeEvent: { url } });
  app.tick(650);
  assert.ok(app.scripts.length > 0);
  const page = renderedPage();
  app.scripts.forEach((script) => vm.runInNewContext(script, page.scope));
  assert.equal(page.messages.length, 0, 'load-end must observe stability, never emit immediately');
  controller.abort(); await rejected;
  assert.equal(app.timers.size, 0);
  const count = app.scripts.length; app.tick(40000); assert.equal(app.scripts.length, count);
  app.unmount();
});

test('visible inspection polls stable content and close cancels every host timer', () => {
  const app = browserHarness('visible');
  const inspect = app.nodes.find((n) => n.type === 'Pressable' && n.props.accessibilityLabel?.startsWith('识别当前'));
  inspect.props.onPress();
  const page = renderedPage(); page.scope.location.href = 'https://www.bing.com/';
  app.scripts.forEach((script) => vm.runInNewContext(script, page.scope));
  assert.equal(page.messages.length, 0, 'visible inspection must not take an immediate snapshot');
  const count = app.scripts.length;
  app.tick(1500); assert.ok(app.scripts.length > count, 'visible inspection must repeat observations');
  app.nodes.find((n) => n.props.accessibilityLabel === '关闭网页搜索').props.onPress();
  assert.equal(app.timers.size, 0);
  app.unmount();
});

test('snapshot accepts Android sender origins while retaining the exact top-level URL check', () => {
  const session = loadSession();
  const url = 'https://example.com/book/catalog.html';
  const data = JSON.stringify({ kind: 'novel-snapshot', requestId: 'capture-1', url, html: '<h1>目录</h1>' });
  assert.equal(session.decodeWebPageSnapshot(data, 'capture-1', 'https://example.com', url).url, url);
  assert.equal(session.decodeWebPageSnapshot(data, 'capture-1', url, url).url, url);
  assert.equal(session.decodeWebPageSnapshot(data, 'capture-2', url, url), undefined);
  assert.throws(() => session.decodeWebPageSnapshot(data, 'capture-1', 'https://other.example/', url), /地址不一致/);
  assert.throws(() => session.decodeWebPageSnapshot(data, 'capture-1', 'https://example.com', 'https://example.com/another-book/'), /地址不一致/);
});

function renderedPage() {
  let now = 0;
  const messages = [];
  const body = { innerText: '完整正文。'.repeat(100), cloneNode() { return this; }, querySelectorAll() { return []; } };
  const scope = { Date: { now: () => now }, document: { readyState: 'interactive', body,
    querySelectorAll: () => [body], documentElement: { outerHTML: '<p>完整正文</p>' } },
    location: { href: 'https://example.com/book/1.html' },
    window: { ReactNativeWebView: { postMessage: (message) => messages.push(JSON.parse(message)) } } };
  const session = loadSession();
  return { scope, body, messages, observe(time, id = 'ready-1') {
    now = time;
    vm.runInNewContext(session.readySnapshotScript(id, 'https://example.com/book/1.html'), scope);
  } };
}

test('ready snapshot waits for repeated stable rendered text, not mutating HTML', () => {
  const page = renderedPage();
  page.observe(0);
  assert.equal(page.messages.length, 0, 'interactive is not sufficient');
  page.body.innerText += '新段落。'.repeat(40);
  page.observe(1500);
  page.body.innerText += '最后段落。'.repeat(40);
  page.observe(3000);
  assert.equal(page.messages.length, 0, 'growing body must not emit');
  page.scope.document.documentElement.outerHTML = '<p>final body</p><aside>rotating ad</aside>';
  page.observe(4500);
  assert.equal(page.messages.length, 0);
  page.scope.document.documentElement.outerHTML += '<aside>another ad</aside>';
  page.observe(6000);
  assert.equal(page.messages.length, 1);
  assert.equal(page.messages[0].html, page.scope.document.documentElement.outerHTML);
  page.observe(7500);
  assert.equal(page.messages.length, 1, 'one emission per capture');
});

test('stable loading placeholders are not captured as chapter content', () => {
  const page = renderedPage();
  page.body.innerText = '正文加载中，请稍候…';
  page.observe(0); page.observe(1500); page.observe(3000);
  assert.equal(page.messages.length, 0);
  page.body.innerText = '真正正文。'.repeat(100);
  page.observe(4500); page.observe(6000); page.observe(7500);
  assert.equal(page.messages.length, 1);
});

test('loading words inside novel prose are content, not loading placeholders', () => {
  const page = renderedPage();
  page.body.innerText = '他看到屏幕正在加载中，于是坐下来等候。';
  page.observe(0); page.observe(1500); page.observe(3000);
  assert.equal(page.messages.length, 1);
});

test('known reader containers stabilize independently of changing page ads', () => {
  for (const selector of ['#nr', '#readcontent', '.readcontent', '.content-main']) {
    const page = renderedPage();
    const reader = { innerText: '章节正文。'.repeat(100), querySelectorAll: () => [] };
    page.scope.document.querySelectorAll = (selectors) => selectors.split(',').includes(selector) ? [reader] : [];
    page.observe(0);
    page.body.innerText += '广告一'; page.observe(1500);
    page.body.innerText += '广告二'; page.observe(3000);
    assert.equal(page.messages.length, 1, selector);
  }
});

test('redirects, document loading and new request identities restart the stability window', () => {
  const page = renderedPage();
  page.observe(0); page.observe(1500);
  page.scope.location.href = 'https://example.com/advert'; page.observe(3000);
  page.scope.location.href = 'https://example.com/book/1.html#text'; page.observe(4500);
  assert.equal(page.messages.length, 0);
  page.observe(6000); page.observe(7500);
  assert.equal(page.messages.length, 1);
  page.observe(9000, 'new-request'); page.observe(10500, 'new-request');
  assert.equal(page.messages.length, 1);
  page.scope.document.readyState = 'loading'; page.observe(12000, 'new-request');
  page.scope.document.readyState = 'interactive'; page.observe(13500, 'new-request'); page.observe(15000, 'new-request');
  assert.equal(page.messages.length, 1);
  page.observe(16500, 'new-request'); assert.equal(page.messages.length, 2);
});

test('worker and visible stable waits are bounded and clear polling on timeout', async () => {
  const app = browserHarness('worker');
  const result = app.session.requestWebPage('https://example.com/book/1.html');
  const rejected = assert.rejects(result, /正文|目录|稳定/);
  app.tick(35000); await rejected; assert.equal(app.timers.size, 0); app.unmount();
  const browser = browserHarness('visible');
  browser.nodes.find((n) => n.props.accessibilityLabel?.startsWith('识别当前')).props.onPress();
  browser.tick(35000); assert.equal(browser.timers.size, 0); browser.unmount();
});

test('browser entry copy allows either a chapter or a catalog', () => {
  const app = browserHarness('visible');
  assert.ok(app.nodes.some((n) => n.props.accessibilityLabel === '识别当前章节或目录'));
  assert.ok(app.nodes.some((n) => n.type === 'Text' && n.children.some((text) => typeof text === 'string' && /章节.*目录/.test(text))));
  app.unmount();
});

test('loader registration, replacement and unregister only clears its own handler', async () => {
  const session = loadSession();
  await assert.rejects(session.requestWebPage('https://example.com/'), /网页读取器尚未就绪，请重试/);

  const first = async () => ({ url: 'https://example.com/a', html: '<p>first</p>' });
  const second = async () => ({ url: 'https://example.com/b', html: '<p>second</p>' });
  const unregisterFirst = session.registerWebPageLoader(first);
  const unregisterSecond = session.registerWebPageLoader(second);
  unregisterFirst();
  assert.equal((await session.requestWebPage('https://example.com/b')).html, '<p>second</p>');
  unregisterSecond();
  await assert.rejects(session.requestWebPage('https://example.com/'), /网页读取器尚未就绪，请重试/);
});

test('checks cancellation before invoking loader, and passes the signal through', async () => {
  const session = loadSession();
  let calls = 0;
  let receivedSignal;
  session.registerWebPageLoader(async (url, signal) => {
    calls++;
    receivedSignal = signal;
    return { url, html: '<html></html>' };
  });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(session.requestWebPage('https://example.com/', controller.signal), (error) => error.name === 'AbortError');
  assert.equal(calls, 0);
  const activeController = new AbortController();
  await session.requestWebPage('https://example.com/', activeController.signal);
  assert.equal(receivedSignal, activeController.signal);
});

test('passes loader errors through and rejects malformed, redirected, and oversized snapshots', async () => {
  const session = loadSession();
  const loaderError = new Error('loader failed');
  session.registerWebPageLoader(async () => { throw loaderError; });
  await assert.rejects(session.requestWebPage('https://example.com/'), (error) => error === loaderError);

  for (const snapshot of [
    { url: 'https://example.com/', html: '' },
    { url: 'https://example.com/other', html: '<html></html>' },
    { url: 'https://other.example/', html: '<html></html>' },
    { url: 'https://user:pass@example.com/', html: '<html></html>' },
    { url: 'https://example.com/', html: 'x'.repeat(4 * 1024 * 1024 + 1) },
  ]) {
    session.registerWebPageLoader(async () => snapshot);
    await assert.rejects(session.requestWebPage('https://example.com/'));
  }
  session.registerWebPageLoader(async () => ({ url: 'https://example.com/#fragment', html: '<html></html>' }));
  assert.equal((await session.requestWebPage('https://example.com/')).url, 'https://example.com/#fragment');
});

test('validates request URL length, protocol, and credentials', async () => {
  const session = loadSession();
  let calls = 0;
  session.registerWebPageLoader(async (url) => { calls++; return { url, html: '<html></html>' }; });
  for (const url of ['file:///tmp/a', 'https://user@example.com/', `https://example.com/${'x'.repeat(1536)}`]) {
    await assert.rejects(session.requestWebPage(url));
  }
  assert.equal(calls, 0);
});

test('snapshot script posts URL and HTML with an inert JSON-encoded request id', () => {
  const { snapshotScript } = loadSession();
  const requestId = `x');globalThis.injected=true;//`;
  const messages = [];
  const context = {
    location: { href: 'https://example.com/book?x=1' },
    document: { documentElement: { outerHTML: '<html><body>book</body></html>' } },
    window: { ReactNativeWebView: { postMessage: (message) => messages.push(message) } },
  };
  assert.equal(vm.runInNewContext(snapshotScript(requestId), context), true);
  assert.equal(context.injected, undefined);
  assert.deepEqual(JSON.parse(messages[0]), {
    kind: 'novel-snapshot', requestId, url: context.location.href,
    html: context.document.documentElement.outerHTML,
  });
  assert.match(snapshotScript(requestId), /true;$/);
});


test('cancellation during a loader is checked again before its snapshot is returned', async () => {
  const session = loadSession();
  const controller = new AbortController();
  session.registerWebPageLoader(async (url) => {
    controller.abort();
    return { url, html: '<html>body</html>' };
  });
  await assert.rejects(session.requestWebPage('https://example.com/', controller.signal), /下载已取消/);
});
