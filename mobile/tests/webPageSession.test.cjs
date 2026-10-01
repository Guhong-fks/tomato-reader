const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadSession() {
  const source = fs.readFileSync(path.join(__dirname, '../src/webPageSession.ts'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, URL, Error, JSON });
  return result.exports;
}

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

test('ready snapshot waits for a parsed document and refuses old or redirected pages', () => {
  const session = loadSession();
  const script = session.readySnapshotScript('ready-1', 'https://example.com/book/1.html');
  const messages = [];
  const scope = { document: { readyState: 'loading', documentElement: { outerHTML: '<p>完整正文</p>' } },
    location: { href: 'https://example.com/book/1.html' },
    window: { ReactNativeWebView: { postMessage: (message) => messages.push(JSON.parse(message)) } } };
  vm.runInNewContext(script, scope);
  assert.equal(messages.length, 0);
  scope.document.readyState = 'interactive';
  scope.location.href = 'https://example.com/advert';
  vm.runInNewContext(script, scope);
  assert.equal(messages.length, 0);
  scope.location.href = 'https://example.com/book/1.html#text';
  vm.runInNewContext(script, scope);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].html, '<p>完整正文</p>');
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
