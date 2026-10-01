const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadSource(name, dependencies, globals = {}) {
  dependencies = { './chapterCache': { cachedReaderChapter: async (_book, _chapter, _title, _signal, fetchChapter) => fetchChapter() }, ...dependencies };
  if (dependencies['./downloaderClient']) dependencies = { ...dependencies,
    './downloaderClient': { isStandaloneDownloader: () => false, ...dependencies['./downloaderClient'] } };
  const source = fs.readFileSync(path.join(__dirname, '../src', name + '.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, require: (id) => {
    if (id in dependencies) return dependencies[id];
    if (id.startsWith('./') && fs.existsSync(path.join(__dirname, '../src', id + '.ts'))) return loadSource(id.slice(2), dependencies, globals);
    return require(id);
  }, URL, AbortController, setTimeout, clearTimeout, fetch, TypeError, Error, Uint8Array, ...globals });
  return result.exports;
}

function fixture() {
  const files = new Map();
  const saved = [];
  const requests = [];
  let databaseFailure = false;
  class File {
    constructor(...parts) { this.uri = parts.map((part) => part.uri ?? part).join('/'); }
    get exists() { return files.has(this.uri); }
    create(options = {}) { if (this.exists && !options.overwrite) throw Error('already exists'); files.set(this.uri, ''); }
    moveSync(destination) {
      if (destination.exists) throw Error('already exists');
      files.set(destination.uri, files.get(this.uri));
      files.delete(this.uri);
      this.uri = destination.uri;
    }
    write(value) { files.set(this.uri, value); }
    delete() { files.delete(this.uri); }
    async bytes() { return Buffer.from(files.get(this.uri)); }
    async text() { return files.get(this.uri); }
  }
  class Directory { constructor(...parts) { this.uri = parts.join('/'); } create() {} }
  const epub = loadSource('epub', {});
  const repository = {
    loadBooks: async () => saved,
    persistBook: async (book) => { saved.push(book); },
    saveTomatoUpdate: async (id, count) => {
      if (databaseFailure) throw Error('database unavailable');
      saved.find((book) => book.id === id).chapterCount = count;
    },
  };
  const api = {
    getReaderChapter: async (bookId, id, title, signal) => {
      requests.push({ bookId, id });
      if (signal.aborted) throw Error('下载已取消');
      return { title, text: '正文 ' + id };
    },
  };
  const download = loadSource('tomatoDownload', {
    'expo-file-system': { File, Directory, Paths: { document: 'documents' } },
    './epub': epub, './id': { createLocalId: () => 'local-id' },
    './libraryRepository': repository, './tomatoApi': api,
  });
  return { ...download, files, saved, requests, epub, setDatabaseFailure: (value) => { databaseFailure = value; } };
}

async function initial(f) {
  const result = await f.downloadTomatoBook({ title: '测试书', officialBookId: '100',
    chapters: [{ id: '12', title: '第二章' }], firstChapterNumber: 2,
    signal: new AbortController().signal, onProgress() {},
  });
  return result.book;
}

test('download uses Python book context; updates same URI and keeps old chapter indexes', async () => {
  const f = fixture();
  const book = await initial(f);
  const uri = book.uri;
  const original = f.files.get(uri);
  const result = await f.appendTomatoChapters(book, [{ id: '13', title: '第三章' }], new AbortController().signal, () => {});
  assert.equal(result.count, 1);
  assert.equal(book.uri, uri);
  assert.equal(f.saved.length, 1);
  assert.equal(book.chapterCount, 2);
  assert.ok(f.files.get(uri).startsWith(original));
  assert.equal(f.epub.importBookContent(Buffer.from(f.files.get(uri)), 'txt', 'book.txt').chapters[0].title, '第二章');
  assert.deepEqual(f.requests, [{ bookId: '100', id: '12' }, { bookId: '100', id: '13' }]);
  assert.equal(f.files.size, 1);
});

test('partial range update excludes earlier chapters and repeated update is empty', () => {
  const f = fixture();
  const directory = ['11', '12', '13'].map((id) => ({ id, title: id }));
  assert.deepEqual(Array.from(f.chaptersAfterSaved(directory, ['12']), (item) => item.id), ['13']);
  assert.equal(f.chaptersAfterSaved(directory, ['12', '13']).length, 0);
  assert.throws(() => f.chaptersAfterSaved(directory, ['99']), /无法安全更新/);
});

test('database failure rolls back original TXT', async () => {
  const f = fixture();
  const book = await initial(f);
  const original = f.files.get(book.uri);
  f.setDatabaseFailure(true);
  await assert.rejects(f.appendTomatoChapters(book, [{ id: '13', title: '第三章' }], new AbortController().signal, () => {}), /database unavailable/);
  assert.equal(f.files.get(book.uri), original);
  assert.equal(book.chapterCount, 1);
  assert.equal(f.files.size, 1);
});

test('startup recovery chooses committed version after interruption', async () => {
  const f = fixture();
  const book = await initial(f);
  const original = f.files.get(book.uri);
  const updated = original + '\n\n=== TOMATO_CHAPTER: 第三章 ===\n\n新正文';
  const backup = { original, updated, beforeCount: 1, afterCount: 2 };
  f.files.set(book.uri, 'interrupted write');
  f.files.set(book.uri + '.update-backup', JSON.stringify(backup));
  await f.recoverTomatoUpdates([book]);
  assert.equal(f.files.get(book.uri), original);
  book.chapterCount = 2;
  f.files.set(book.uri, 'interrupted write');
  f.files.set(book.uri + '.update-backup', JSON.stringify(backup));
  await f.recoverTomatoUpdates([book]);
  assert.equal(f.files.get(book.uri), updated);
  assert.equal(f.files.size, 1);
});

test('pause saves completed chapter; cancellation leaves original file', async () => {
  const f = fixture();
  const book = await initial(f);
  let paused = false;
  const result = await f.appendTomatoChapters(book,
    [{ id: '13', title: '第三章' }, { id: '14', title: '第四章' }],
    new AbortController().signal, () => { paused = true; }, () => paused);
  assert.equal(result.count, 1);
  assert.equal(result.paused, true);
  const original = f.files.get(book.uri);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.appendTomatoChapters(book, [{ id: '14', title: '第四章' }], controller.signal, () => {}), /更新已取消/);
  assert.equal(f.files.get(book.uri), original);
});

test('already shelved book uses update instead of duplicating files', async () => {
  const f = fixture();
  await initial(f);
  await assert.rejects(initial(f), /已在书架/);
  assert.equal(f.files.size, 1);
  assert.equal(f.saved.length, 1);
});

test('downloader configuration rejects credentials and non-HTTP schemes', () => {
  const client = loadSource('downloaderClient', {});
  assert.equal(client.normalizeDownloaderUrl(' http://192.168.1.2:5000/ '), 'http://192.168.1.2:5000');
  for (const url of ['file:///book', 'http://user:password@host:5000', 'http://host/api', 'http://host/?token=secret']) {
    assert.throws(() => client.normalizeDownloaderUrl(url));
  }
});

test('book ID and catalog links preserve long IDs without visiting official websites', () => {
  const api = loadSource('tomatoApi', { './downloaderClient': { downloaderRequest() { throw Error('network not expected'); } } });
  const id = '7143038691944959011';
  assert.equal(api.bookIdFromInput(` ${id} `), id);
  assert.equal(api.bookIdFromInput(`https://fanqienovel.com/page/${id}?source=share`), id);
  assert.equal(api.bookIdFromInput(`https://www.fanqienovel.com/page/${id}/`), id);
  for (const input of ['书名', 'https://other.test/page/100', 'https://fanqienovel.com/reader/100', '100abc']) {
    assert.equal(api.bookIdFromInput(input), undefined);
  }
});

test('reference search response and reader chapter contract work together', async () => {
  const calls = [];
  const api = loadSource('tomatoApi', { './downloaderClient': { downloaderRequest: async (path, timeout, signal, body) => {
    calls.push({ path, timeout, signal, body });
    if (path.startsWith('/api/search?')) return { code: 200, data: { search_tabs: [{ title: '书籍', data: [
      { book_data: [{ book_id: '7143038691944959011', book_name: '测试小说', author: '作者' }] },
    ] }] } };
    if (path.endsWith('/chapters')) return { title: '测试小说', chapters: [{ id: '7173216089122439711', title: '第一章' }] };
    return { chapters: [{ id: '7173216089122439711', title: '第一章', text: '下载正文', cached: false }] };
  } } });
  const books = await api.searchBooks('测试小说');
  assert.equal(books.length, 1);
  assert.equal(books[0].id, '7143038691944959011');
  const catalog = await api.getBookCatalog(books[0].id);
  assert.equal(catalog.title, '测试小说');
  assert.equal(catalog.chapters[0].id, '7173216089122439711');
  const controller = new AbortController();
  const chapter = await api.getReaderChapter(books[0].id, catalog.chapters[0].id, 'fallback', controller.signal);
  assert.equal(chapter.text, '下载正文');
  assert.equal(calls[2].signal, controller.signal);
  assert.equal(calls[2].body.chapterIds[0], '7173216089122439711');
  assert.ok(calls.every(({ path }) => path.startsWith('/api/')));
});

test('invalid catalog and mismatched or garbled chapter bodies cannot enter the reader', async () => {
  let payload;
  const api = loadSource('tomatoApi', { './downloaderClient': { downloaderRequest: async () => payload } });
  for (const value of [null, { title: '书', chapters: [] }, { title: '书', chapters: [{ id: 7173216089122439711, title: '章' }] }]) {
    payload = value;
    await assert.rejects(api.getBookCatalog('100'), /目录|章节/);
  }
  for (const value of [null, { chapters: [{ id: '12', text: 'wrong chapter' }] },
    { chapters: [{ id: '11', text: ' ' }] }, { chapters: [{ id: '11', text: '\uf000' }] }]) {
    payload = value;
    await assert.rejects(api.getReaderChapter('100', '11', '第一章'), /章节|字体/);
  }
});

test('connection reports missing API configuration; JSON errors and cancellation are clear', async () => {
  let response = { ok: true, json: async () => ({ service: 'tomato-downloader', version: 1, upstreamConfigured: false }) };
  let requests = 0;
  const client = loadSource('downloaderClient', {}, { fetch: async () => { requests += 1; return response; } });
  await assert.rejects(client.checkDownloaderConnection('http://host:5000'), /TOMATO_API_URL/);
  response = { ok: true, json: async () => ({ service: 'tomato-downloader', version: 1, upstreamConfigured: true }) };
  assert.equal(await client.checkDownloaderConnection('http://host:5000'), 'http://host:5000');
  client.configureDownloader('http://host:5000');
  response = { ok: false, status: 502, json: async () => { throw SyntaxError('HTML instead of JSON'); } };
  await assert.rejects(client.downloaderRequest('/api/search'), /HTTP 502/);
  response = { ok: true, json: async () => { throw SyntaxError('bad JSON'); } };
  await assert.rejects(client.downloaderRequest('/api/search'), /无效 JSON/);
  const controller = new AbortController();
  controller.abort();
  const before = requests;
  await assert.rejects(client.downloaderRequest('/api/search', 1000, controller.signal), /取消/);
  assert.equal(requests, before);
});

test('multi-source search preserves separate copies and chapter source identity', async () => {
  const calls = [];
  let warning = '';
  const api = loadSource('tomatoApi', { './downloaderClient': { downloaderRequest: async (path, timeout, signal, body) => {
    calls.push({ path, timeout, body });
    if (path.startsWith('/api/search?')) return { books: [
      { id: 'alpha~MTAw', title: '测试小说', author: '甲', sourceName: '甲书源', sourceId: 'alpha' },
      { id: 'beta~MTAw', title: '测试小说', author: '甲', sourceName: '乙书源', sourceId: 'beta' },
    ], warnings: [{ sourceId: 'offline', message: 'timeout' }] };
    if (path.endsWith('/chapters')) return { title: '测试小说', sourceId: 'alpha', sourceName: '甲书源',
      chapters: [{ id: 'alpha~MTE', title: '第一章', accessible: true }] };
    return { chapters: [{ id: 'alpha~MTE', text: '正文 <真实字符>' }] };
  } } });
  const books = await api.searchBooks('测试小说', 'all', (value) => { warning = value; });
  assert.equal(books.length, 2);
  assert.equal(books[0].sourceName, '甲书源');
  assert.notEqual(books[0].id, books[1].id);
  assert.match(warning, /1 个书源/);
  assert.equal(calls.length, 1);
  assert.match(calls[0].path, /source=all/);
  const catalog = await api.getBookCatalog(books[0].id);
  assert.equal(catalog.chapters[0].accessible, true);
  assert.equal((await api.getReaderChapter(books[0].id, catalog.chapters[0].id, 'fallback')).text, '正文 <真实字符>');
  assert.equal(calls[2].body.chapterIds[0], 'alpha~MTE');
  assert.match(calls[2].path, /alpha~MTAw/);
});

test('source discovery supports old servers; catalog links resolve through Python', async () => {
  let multiSource = false;
  const api = loadSource('tomatoApi', { './downloaderClient': { downloaderRequest: async (path) => {
    if (path === '/api/health') return { multiSource };
    if (path === '/api/sources') return { sources: [{ id: 'alpha', name: '甲书源', searchable: true }] };
    return { id: 'alpha~MTAw', title: '测试小说', sourceId: 'alpha', sourceName: '甲书源' };
  } } });
  assert.equal((await api.getDownloadSources()).length, 0);
  multiSource = true;
  assert.equal((await api.getDownloadSources())[0].id, 'alpha');
  const book = await api.resolveBookLink('https://example.test/book/100/');
  assert.equal(book.id, 'alpha~MTAw');
  const client = loadSource('downloaderClient', {}, { fetch: async () => ({ ok: true,
    json: async () => ({ service: 'tomato-downloader', version: 1, upstreamConfigured: false, multiSource: true }) }) });
  assert.equal(await client.checkDownloaderConnection('http://host:5000'), 'http://host:5000');
});

test('download and update retain a non-Tomato source; locked range never writes', async () => {
  const f = fixture();
  const result = await f.downloadTomatoBook({ title: '测试书', officialBookId: 'alpha~MTAw',
    chapters: [{ id: 'alpha~MTE', title: '第一章' }], firstChapterNumber: 1,
    signal: new AbortController().signal, onProgress() {} });
  assert.equal(result.book.officialBookId, 'alpha~MTAw');
  await f.appendTomatoChapters(result.book, [{ id: 'alpha~MTI', title: '第二章' }], new AbortController().signal, () => {});
  assert.ok(f.requests.every((call) => call.bookId === 'alpha~MTAw'));
  const other = fixture();
  await assert.rejects(other.downloadTomatoBook({ title: '书', officialBookId: 'beta~MTAw',
    chapters: [{ id: 'beta~MTE', title: '锁定章', accessible: false }], firstChapterNumber: 1,
    signal: new AbortController().signal, onProgress() {} }), /登录或购买/);
  assert.equal(other.files.size, 0);
  assert.equal(other.requests.length, 0);
});
