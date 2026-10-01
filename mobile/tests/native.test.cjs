const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function modules(overrides = {}, globals = {}) {
  if (!overrides['expo-file-system']) overrides = { './chapterCache': { cachedReaderChapter: async (_book, _chapter, _title, _signal, fetchChapter) => fetchChapter() }, ...overrides };
  const cache = new Map();
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const result = { exports: {} }; cache.set(name, result);
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', name + '.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, { exports: result.exports, module: result, require: (id) => {
      if (id in overrides) return overrides[id];
      return id.startsWith('./') ? load(id.slice(2)) : require(id);
    }, URL, AbortController, setTimeout, clearTimeout, Uint8Array, TypeError, Error, ...globals });
    return result.exports;
  };
  return load;
}
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', `tianya-${name}.html`), 'utf8');

function encodeGbk(text, table) {
  const mapping = new Map();
  for (let i = 0; i < table.length; i++) if (table[i] !== '\ufffd') mapping.set(table[i], [0x81 + Math.floor(i / 191), 0x40 + i % 191]);
  return Uint8Array.from([...text].flatMap((char) => char.charCodeAt(0) < 128 ? [char.charCodeAt(0)] : mapping.get(char)));
}

test('phone decodes GBK bytes without Node Buffer or TextDecoder; invalid bytes stop', () => {
  const load = modules();
  const text = '<meta charset="gb2312">正文：第一章，老舍。';
  const bytes = encodeGbk(text, load('gbkTable').GBK_TABLE);
  const { decodeWebText } = load('webText');
  assert.equal(decodeWebText(bytes, 'text/html'), text);
  assert.equal(decodeWebText(Buffer.from('正文'), 'text/html; charset=utf-8'), '正文');
  assert.throws(() => decodeWebText(Uint8Array.of(0x81), 'charset=gbk'), /无效/);
  assert.throws(() => decodeWebText(Uint8Array.of(0x81, 0x30), 'charset=gb18030'), /无效/);
  assert.throws(() => decodeWebText(Uint8Array.of(0xff), 'charset=utf-8'), /编码异常/);
});

test('phone IDs match Python base64url and reject noncanonical or unsafe IDs', () => {
  const { sourceRef, splitSourceRef } = modules()('sourceIdentity');
  for (const raw of ['cn-laoshe22', '94164', 'a', 'ab', 'abc', 'Z_'.repeat(90)]) {
    const id = sourceRef('tianyabooks', raw);
    assert.equal(id, `tianyabooks~${Buffer.from(raw).toString('base64url')}`);
    assert.equal(splitSourceRef(id).raw, raw);
  }
  for (const bad of ['tianyabooks~YR', 'tianyabooks~a', 'tianyabooks~Li4v', 'bad~w6k']) assert.throws(() => splitSourceRef(bad), /无效/);
});

test('standalone search → GBK catalog → download → append uses only public source with no Python service', async () => {
  const files = new Map(), saved = [], fetched = [];
  class File {
    constructor(...parts) { this.uri = parts.map((part) => part.uri ?? part).join('/'); }
    get exists() { return files.has(this.uri); }
    get name() { return this.uri.split('/').pop(); }
    async text() { return files.get(this.uri); }
    create() { files.set(this.uri, ''); }
    write(value) { files.set(this.uri, value); }
    delete() { files.delete(this.uri); }
    moveSync(destination) { files.set(destination.uri, files.get(this.uri)); files.delete(this.uri); this.uri = destination.uri; }
    async bytes() { return Buffer.from(files.get(this.uri)); }
  }
  class Directory { constructor(...parts) { this.uri = parts.join('/'); } create() {} }
  let load;
  load = modules({
    'expo-file-system': { File, Directory, Paths: { document: 'documents' } },
    './id': { createLocalId: () => 'native-book' },
    './libraryRepository': {
      loadBooks: async () => saved,
      persistBook: async (book) => saved.push(book),
      saveTomatoUpdate: async (id, count) => { saved.find((book) => book.id === id).chapterCount = count; },
    },
  }, { fetch: async (url) => {
    fetched.push(url);
    assert.ok(url.startsWith('https://www.tianyabooks.com/'));
    if (fetched.length === 1) throw new TypeError('connection reset');
    if (fetched.length === 2) return { ok: false, status: 503 };
    let html = url.endsWith('/cn/') ? fixture('index') : /\.html$/.test(url) && !url.endsWith('/cn/2.html') ? fixture('chapter') : fixture('catalog');
    if (url.endsWith('/cn/2.html')) html = '<meta charset="gb2312"><div class="mulu-list"><a href="/cn/second/">作者：次页书</a></div>';
    const bytes = encodeGbk(html, load('gbkTable').GBK_TABLE);
    return { ok: true, url, headers: { get: () => 'text/html' }, arrayBuffer: async () => bytes.buffer };
  } });
  const api = load('tomatoApi'), client = load('downloaderClient');
  assert.equal(client.isStandaloneDownloader(), true);
  assert.deepEqual(Array.from(await api.getDownloadSources(), (source) => source.id), ['tomato', 'biquge5', 'tianyabooks']);
  assert.equal(fetched.length, 0);
  const books = await api.searchBooks('正红旗下', 'tianyabooks');
  assert.equal(books[0].author, '老舍');
  assert.equal(fetched[0], fetched[1]);
  assert.equal(fetched[1], fetched[2]);
  assert.equal((await api.searchBooks('次页书', 'tianyabooks'))[0].title, '次页书');
  const resolved = await api.resolveBookLink('https://www.tianyabooks.com/cn/laoshe22/');
  assert.equal(books[0].id, resolved.id);
  const catalog = await api.getBookCatalog(books[0].id);
  assert.equal(catalog.chapters.length, 11);
  const workflow = load('tomatoDownload');
  const { book } = await workflow.downloadTomatoBook({ title: catalog.title, officialBookId: books[0].id,
    chapters: catalog.chapters.slice(0, 1), firstChapterNumber: 1, signal: new AbortController().signal, onProgress() {} });
  const original = files.get(book.uri);
  assert.ok(original.includes('假若我姑母'));
  await workflow.appendTomatoChapters(book, catalog.chapters.slice(1, 2), new AbortController().signal, () => {});
  assert.ok(files.get(book.uri).startsWith(original));
  assert.equal(book.chapterCount, 2);
  assert.equal(saved.length, 1);
  assert.equal([...files.keys()].filter((uri) => uri.endsWith('.txt')).length, 1);
  assert.equal([...files.keys()].filter((uri) => uri.endsWith('.json')).length, 2);
  const beforeCachedRead = fetched.length;
  await api.getReaderChapter(book.officialBookId, catalog.chapters[0].id, '第一章');
  assert.equal(fetched.length, beforeCachedRead);
  const fetchedBefore = fetched.length;
  const foreign = load('sourceIdentity').sourceRef('tianyabooks', '999999');
  await assert.rejects(api.getReaderChapter(book.officialBookId, foreign, '错章'), /不属于/);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(api.getReaderChapter(book.officialBookId, catalog.chapters[0].id, '章', controller.signal), /取消/);
  await assert.rejects(api.getBookCatalog(load('sourceIdentity').sourceRef('alpha', '123')), /下载服务模式/);
  assert.equal(fetched.length, fetchedBefore);
  client.configureDownloader('http://host:5000');
  assert.equal(client.isStandaloneDownloader(), false);
  client.configureDownloaderMode('native');
  assert.equal(client.isStandaloneDownloader(), true);
});

test('new installations default native; legacy service settings and mode survive reload without book migration', async () => {
  let url = '', mode;
  const sql = [];
  const db = {
    execAsync: async () => {},
    getAllAsync: async () => [{ name: 'officialBookId' }, { name: 'pageTurnMode' }],
    getFirstAsync: async (query) => query.includes('app_settings') ? (mode ? { value: mode } : null) : { serviceUrl: url },
    runAsync: async (query, ...args) => { sql.push(query); if (query.includes('app_settings')) mode = args[1]; },
  };
  const repo = modules({ 'expo-sqlite': { openDatabaseAsync: async () => db } })('libraryRepository');
  assert.equal(await repo.loadDownloaderMode(), 'native');
  url = 'http://host:5000';
  assert.equal(await repo.loadDownloaderMode(), 'service');
  await repo.persistDownloaderMode('native');
  assert.equal(await repo.loadDownloaderMode(), 'native');
  assert.equal(url, 'http://host:5000');
  assert.ok(sql.every((query) => !query.includes('books')));
});

test('same-site redirects to another book cannot enter a native catalog', async () => {
  const api = modules({}, { fetch: async () => ({ ok: true, url: 'https://www.tianyabooks.com/cn/other/',
    headers: { get: () => 'text/html' }, arrayBuffer: async () => { throw Error('must not decode'); } }) })('tomatoApi');
  await assert.rejects(api.getBookCatalog('tianyabooks~Y24tbGFvc2hlMjI'), /跳转到其他页面/);
});

test('persistent RN connection failures retry finitely and surface a phone-network message', async () => {
  let calls = 0;
  const api = modules({}, { fetch: async () => { calls += 1; throw new Error('fetch failed: java.net.SocketException: Connection reset'); } })('tomatoApi');
  await assert.rejects(api.getBookCatalog('tianyabooks~Y24tbGFvc2hlMjI'), /检查手机网络/);
  assert.equal(calls, 3);
});
