const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadSource(name, dependencies, globals = {}) {
  dependencies = { './chapterCache': {
    cachedReaderChapter: async (_book, _chapter, _title, _signal, fetchChapter) => fetchChapter(),
    isChapterCached: async () => false,
    deleteCachedChapters: async () => {},
  }, ...dependencies };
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
  const fileAccesses = [];
  const saved = [];
  const requests = [];
  let databaseFailure = false;
  let maxReadBytes = 0;
  let fullBytesCalls = 0;
  class File {
    constructor(...parts) { this.uri = parts.map((part) => part.uri ?? part).join('/'); fileAccesses.push(this.uri); }
    get exists() { return files.has(this.uri); }
    get size() { return Buffer.byteLength(files.get(this.uri) ?? ''); }
    create(options = {}) { if (this.exists && !options.overwrite) throw Error('already exists'); files.set(this.uri, ''); }
    moveSync(destination) {
      if (destination.exists) throw Error('already exists');
      files.set(destination.uri, files.get(this.uri));
      files.delete(this.uri);
      this.uri = destination.uri;
    }
    write(value) { files.set(this.uri, value); }
    delete() { files.delete(this.uri); }
    async bytes() { fullBytesCalls += 1; return Buffer.from(files.get(this.uri)); }
    async text() { return files.get(this.uri); }
    open(mode = 'rw') {
      const uri = this.uri;
      let offset = mode === 'wa' ? this.size : 0;
      if (mode === 'w') files.set(uri, '');
      return {
        get size() { return Buffer.byteLength(files.get(uri) ?? ''); },
        get offset() { return offset; }, set offset(value) { offset = value; },
        readBytes(length) {
          maxReadBytes = Math.max(maxReadBytes, length);
          const bytes = Buffer.from(files.get(uri) ?? '').subarray(offset, offset + length);
          offset += bytes.length;
          return new Uint8Array(bytes);
        },
        writeBytes(bytes) {
          const current = Buffer.from(files.get(uri) ?? '');
          const next = Buffer.concat([current.subarray(0, offset), Buffer.from(bytes), current.subarray(offset + bytes.length)]);
          files.set(uri, next.toString('utf8'));
          offset += bytes.length;
        },
        close() {},
      };
    }
  }
  class Directory { constructor(...parts) { this.uri = parts.join('/'); } create() {} }
  const epub = loadSource('epub', { 'expo-file-system': { FileMode: { ReadOnly: 'r' } } });
  const repository = {
    loadBooks: async () => saved,
    persistBook: async (book) => { if (databaseFailure) throw Error('database unavailable'); saved.push(book); },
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
    'expo-file-system': { File, Directory, FileMode: { Append: 'wa', WriteOnly: 'w', ReadOnly: 'r' }, Paths: { document: 'documents' } },
    './epub': epub, './id': { createLocalId: () => 'local-id' },
    './libraryRepository': repository, './tomatoApi': api,
  });
  return { ...download, files, fileAccesses, saved, requests, epub, get maxReadBytes() { return maxReadBytes; }, get fullBytesCalls() { return fullBytesCalls; }, setDatabaseFailure: (value) => { databaseFailure = value; } };
}

test('online shelf entries are excluded from local file recovery and do not block separate offline downloads', async () => {
  const f = fixture();
  const online = { id: 'web~book', title: '在线书', uri: 'https://example.org/book/', format: 'txt', readingMode: 'online', officialBookId: '100', chapterCount: 3 };
  f.saved.push(online);
  await f.recoverTomatoUpdates(f.saved);
  assert.equal(f.fileAccesses.length, 0, 'recovery must never construct local File objects for online URLs');
  const result = await initial(f);
  assert.equal(result.readingMode, undefined);
  assert.equal(f.saved.length, 2);
  assert.equal(f.saved[0].uri, online.uri);
});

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

test('download streams chapter bodies and does not return an accumulated chapter array', async () => {
  const f = fixture();
  const result = await f.downloadTomatoBook({ title: '测试书', officialBookId: '100',
    chapters: Array.from({ length: 3 }, (_, index) => ({ id: String(index), title: `第${index}章` })),
    firstChapterNumber: 1, signal: new AbortController().signal, onProgress() {},
  });
  assert.equal(result.chapters, undefined);
  assert.equal(result.book.chapterCount, 3);
  const saved = f.files.get(result.book.uri);
  assert.ok(saved.indexOf('正文 0') < saved.indexOf('正文 1'));
  assert.ok(saved.indexOf('正文 1') < saved.indexOf('正文 2'));
});

test('update copies an existing file in bounded reads without loading it as bytes', async () => {
  const f = fixture();
  const book = await initial(f);
  const uri = book.uri;
  f.files.set(uri, f.files.get(uri) + '旧正文'.repeat(200000));
  await f.appendTomatoChapters(book, [{ id: '13', title: '第三章' }], new AbortController().signal, () => {});
  assert.equal(f.fullBytesCalls, 0);
  assert.ok(f.maxReadBytes <= 256 * 1024);
  assert.ok(f.files.get(uri).endsWith('正文 13'));
});

test('initial database failure removes the promoted download file', async () => {
  const f = fixture();
  f.setDatabaseFailure(true);
  await assert.rejects(initial(f), /database unavailable/);
  assert.equal(f.files.size, 0);
  assert.equal(f.saved.length, 0);
});

test('version 2 recovery restores original when SQLite did not commit and keeps promoted file after commit', async () => {
  const f = fixture();
  const book = await initial(f);
  const original = f.files.get(book.uri);
  const originalUri = `${book.uri}.update-original`;
  const stagedUri = `${book.uri}.update-stage`;
  const journal = { version: 2, beforeCount: 1, afterCount: 2, originalUri, stagedUri };

  f.files.set(originalUri, original);
  f.files.set(book.uri, 'partial or uncommitted updated bytes');
  f.files.set(book.uri + '.update-backup', JSON.stringify(journal));
  await f.recoverTomatoUpdates([book]);
  assert.equal(f.files.get(book.uri), original);
  assert.equal(f.files.has(book.uri + '.update-backup'), false);

  const updated = original + '\n\n=== TOMATO_CHAPTER: 第三章 ===\n\n新正文';
  f.files.set(originalUri, original);
  f.files.set(book.uri, updated);
  f.files.set(book.uri + '.update-backup', JSON.stringify(journal));
  book.chapterCount = 2;
  await f.recoverTomatoUpdates([book]);
  assert.equal(f.files.get(book.uri), updated);
  assert.equal(f.files.has(originalUri), false);
  assert.equal(f.files.has(book.uri + '.update-backup'), false);
});

test('updates reject a damaged export or chapter-count mismatch without modifying the source file', async () => {
  const f = fixture();
  const book = await initial(f);
  const uri = book.uri;
  const original = f.files.get(uri);
  f.files.set(uri, original.replace('=== TOMATO_CHAPTER:', '=== CORRUPTED_CHAPTER:'));
  const damaged = f.files.get(uri);
  await assert.rejects(f.appendTomatoChapters(book, [{ id: '13', title: '第三章' }], new AbortController().signal, () => {}), /章节数量校验/);
  assert.equal(f.files.get(uri), damaged);
  assert.equal(f.files.has(uri + '.update-backup'), false);

  f.files.set(uri, '普通 TXT，不能用番茄更新覆盖');
  const ordinary = f.files.get(uri);
  await assert.rejects(f.appendTomatoChapters(book, [{ id: '13', title: '第三章' }], new AbortController().signal, () => {}), /格式不支持/);
  assert.equal(f.files.get(uri), ordinary);
});

test('startup removes abandoned staging files when a crash happened before journaling', async () => {
  const f = fixture();
  const book = await initial(f);
  const original = f.files.get(book.uri);
  f.files.set(book.uri + '.update-stage', 'incomplete staged bytes');
  f.files.set(book.uri + '.update-backup.tmp', 'incomplete journal');
  await f.recoverTomatoUpdates([book]);
  assert.equal(f.files.get(book.uri), original);
  assert.equal(f.files.has(book.uri + '.update-stage'), false);
  assert.equal(f.files.has(book.uri + '.update-backup.tmp'), false);
});

test('already shelved book uses update instead of duplicating files', async () => {
  const f = fixture();
  await initial(f);
  await assert.rejects(initial(f), /已在书架/);
  assert.equal(f.files.size, 1);
  assert.equal(f.saved.length, 1);
});

test('legacy persisted IDs remain valid without exposing the removed numeric import helper', () => {
  const api = loadSource('tomatoApi', {});
  const id = '7143038691944959011';
  assert.equal(api.validRemoteId(id), true);
  assert.equal(api.bookIdFromInput, undefined);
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

test('resumable downloads reuse a stable file ID and reconcile promotion before database commit', async () => {
  const f = fixture();
  f.files.set('documents/books/resume-id.txt', 'orphaned promoted bytes');
  const options = {
    title: '可恢复书', officialBookId: '100', localBookId: 'resume-id',
    chapters: [{ id: '11', title: '第一章' }, { id: '12', title: '第二章' }],
    firstChapterNumber: 1, signal: new AbortController().signal, onProgress() {},
  };
  const first = await f.downloadTomatoBook(options);
  assert.equal(first.book.id, 'resume-id');
  assert.match(f.files.get(first.book.uri), /正文 11[\s\S]*正文 12/);
  assert.equal(f.files.size, 1);
  const requestCount = f.requests.length;

  const repeated = await f.downloadTomatoBook(options);
  assert.equal(repeated.book.id, 'resume-id');
  assert.equal(f.saved.length, 1);
  assert.equal(f.requests.length, requestCount);
});

test('classifyDownloadError separates retryable and permanent failures', () => {
  const f = fixture();
  assert.equal(f.classifyDownloadError(new Error('书源请求超时，请重试')).retryable, true);
  assert.equal(f.classifyDownloadError(new Error('书源请求超时，请重试')).kind, 'timeout');
  assert.equal(f.classifyDownloadError(new Error('书源返回 HTTP 429')).kind, 'rate_limit');
  assert.equal(f.classifyDownloadError(new Error('无法访问书源，请检查手机网络或更换书源')).kind, 'network');
  assert.equal(f.classifyDownloadError(new Error('此章节需要登录或购买')).retryable, false);
  assert.equal(f.classifyDownloadError(new Error('此章节需要登录或购买')).kind, 'vip');
  assert.equal(f.classifyDownloadError(new Error('书源返回 HTTP 403')).kind, 'challenge');
  assert.equal(f.classifyDownloadError(new Error('来源返回的章节正文为空或包含无效字符')).kind, 'encoding');
  assert.equal(f.classifyDownloadError(new Error('书源返回 HTTP 404')).kind, 'missing');
});

test('savePartialDownloadBook saves the contiguous cached prefix and skips skipped chapters', async () => {
  const cached = new Set(['11', '13']);
  const deleted = [];
  const f = fixture();
  const download = loadSource('tomatoDownload', {
    'expo-file-system': {
      File: class File {
        constructor(...parts) { this.uri = parts.map((part) => part.uri ?? part).join('/'); }
        get exists() { return f.files.has(this.uri); }
        get size() { return Buffer.byteLength(f.files.get(this.uri) ?? ''); }
        create() { f.files.set(this.uri, ''); }
        moveSync(dest) { f.files.set(dest.uri, f.files.get(this.uri)); f.files.delete(this.uri); this.uri = dest.uri; }
        write(v) { f.files.set(this.uri, v); }
        delete() { f.files.delete(this.uri); }
        async text() { return f.files.get(this.uri); }
      },
      Directory: class Directory { constructor(...parts) { this.uri = parts.join('/'); } create() {} },
      FileMode: { Append: 'wa', WriteOnly: 'w', ReadOnly: 'r' },
      Paths: { document: 'documents' },
    },
    './chapterCache': {
      isChapterCached: async (_bookId, chapterId) => cached.has(chapterId),
      deleteCachedChapters: async (bookId, ids) => { deleted.push({ bookId, ids }); },
      cachedReaderChapter: async (_b, _c, _t, _s, fetch) => fetch(),
    },
    './epub': f.epub,
    './id': { createLocalId: () => 'partial-id' },
    './libraryRepository': { loadBooks: async () => f.saved, persistBook: async (book) => { f.saved.push(book); }, saveTomatoUpdate: async () => {} },
    './tomatoApi': { getReaderChapter: async (_bookId, id, title) => ({ title, text: '缓存正文 ' + id }) },
  });

  const savedResult = await download.savePartialDownloadBook({
    title: '部分保存书',
    officialBookId: 'alpha~book',
    localBookId: 'partial-1',
    firstChapterNumber: 1,
    chapters: [
      { id: '11', title: '第一章' },
      { id: '12', title: '第二章', skipped: true },
      { id: '13', title: '第三章' },
      { id: '14', title: '第四章' },
    ],
  });
  assert.equal(savedResult.savedCount, 2);
  assert.equal(savedResult.book.chapterCount, 2);
  assert.match(f.files.get(savedResult.book.uri), /缓存正文 11[\s\S]*缓存正文 13/);

  await download.discardTomatoDownloadFiles('unsaved-id', { officialBookId: 'alpha~book', chapterIds: ['11', '12'] });
  assert.deepEqual(deleted, [{ bookId: 'alpha~book', ids: ['11', '12'] }]);
});

test('downloadTomatoBook skips chapters marked skipped and throws DownloadChapterError with progress', async () => {
  const f = fixture();
  const calls = [];
  const download = loadSource('tomatoDownload', {
    'expo-file-system': {
      File: class File {
        constructor(...parts) { this.uri = parts.map((part) => part.uri ?? part).join('/'); }
        get exists() { return f.files.has(this.uri); }
        get size() { return Buffer.byteLength(f.files.get(this.uri) ?? ''); }
        create() { f.files.set(this.uri, ''); }
        moveSync(dest) { f.files.set(dest.uri, f.files.get(this.uri)); f.files.delete(this.uri); this.uri = dest.uri; }
        write(v) { f.files.set(this.uri, v); }
        delete() { f.files.delete(this.uri); }
        async text() { return f.files.get(this.uri); }
      },
      Directory: class Directory { constructor(...parts) { this.uri = parts.join('/'); } create() {} },
      FileMode: { Append: 'wa', WriteOnly: 'w', ReadOnly: 'r' },
      Paths: { document: 'documents' },
    },
    './epub': f.epub,
    './id': { createLocalId: () => 'skip-id' },
    './libraryRepository': { loadBooks: async () => f.saved, persistBook: async (book) => { f.saved.push(book); }, saveTomatoUpdate: async () => {} },
    './tomatoApi': {
      getReaderChapter: async (_bookId, id, title) => {
        calls.push(id);
        if (id === '13') throw new Error('此章节需要登录或购买');
        return { title, text: '正文 ' + id };
      },
    },
  });

  await assert.rejects(
    download.downloadTomatoBook({
      title: '测试跳过',
      officialBookId: 'alpha~skip',
      firstChapterNumber: 1,
      chapters: [
        { id: '11', title: '第一章' },
        { id: '12', title: '第二章', skipped: true },
        { id: '13', title: '第三章' },
      ],
      signal: new AbortController().signal,
      onProgress() {},
    }),
    (error) => {
      assert.equal(error.name, 'DownloadChapterError');
      assert.equal(error.completedCount, 1);
      assert.equal(error.failure.chapterIndex, 2);
      assert.equal(error.failure.kind, 'vip');
      assert.equal(error.failure.retryable, false);
      return true;
    },
  );
  assert.deepEqual(calls, ['11', '13']);
});

test('downloadTomatoBook fetches and saves multi-source chapters using each chapter sourceBookId', async () => {
  const f = fixture();
  const requests = [];
  const savedMeta = [];
  const download = loadSource('tomatoDownload', {
    'expo-file-system': {
      File: class File {
        constructor(...parts) { this.uri = parts.map((part) => part.uri ?? part).join('/'); }
        get exists() { return f.files.has(this.uri); }
        get size() { return Buffer.byteLength(f.files.get(this.uri) ?? ''); }
        create() { f.files.set(this.uri, ''); }
        moveSync(dest) { f.files.set(dest.uri, f.files.get(this.uri)); f.files.delete(this.uri); this.uri = dest.uri; }
        write(v) { f.files.set(this.uri, v); }
        delete() { f.files.delete(this.uri); }
        async text() { return f.files.get(this.uri); }
      },
      Directory: class Directory { constructor(...parts) { this.uri = parts.join('/'); } create() {} },
      FileMode: { Append: 'wa', WriteOnly: 'w', ReadOnly: 'r' },
      Paths: { document: 'documents' },
    },
    './epub': f.epub,
    './id': { createLocalId: () => 'multi-id' },
    './libraryRepository': {
      loadBooks: async () => f.saved,
      persistBook: async (book, chapters) => { f.saved.push(book); savedMeta.push(...chapters); },
      saveTomatoUpdate: async () => {},
    },
    './tomatoApi': {
      getReaderChapter: async (bookId, id, title) => {
        requests.push({ bookId, id });
        return { title, text: `${bookId}:${id}` };
      },
    },
  });

  const result = await download.downloadTomatoBook({
    title: '多源书',
    officialBookId: 'beta~book',
    firstChapterNumber: 1,
    chapters: [
      { id: 'alpha~c1', title: '第一章', sourceBookId: 'alpha~book' },
      { id: 'beta~c2', title: '第二章', sourceBookId: 'beta~book' },
    ],
    signal: new AbortController().signal,
    onProgress() {},
  });
  assert.deepEqual(requests, [
    { bookId: 'alpha~book', id: 'alpha~c1' },
    { bookId: 'beta~book', id: 'beta~c2' },
  ]);
  assert.equal(savedMeta[0].sourceBookId, 'alpha~book');
  assert.equal(savedMeta[1].sourceBookId, 'beta~book');
  assert.match(f.files.get(result.book.uri), /alpha~book:alpha~c1[\s\S]*beta~book:beta~c2/);
});
