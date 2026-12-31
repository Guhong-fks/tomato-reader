const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');

function createAdapter(db) {
  const adapter = {
    execAsync: async (sql) => db.exec(sql),
    getAllAsync: async (sql, ...args) => db.prepare(sql).all(...args),
    getFirstAsync: async (sql, ...args) => db.prepare(sql).get(...args) ?? null,
    runAsync: async (sql, ...args) => db.prepare(sql).run(...args),
    async withTransactionAsync(action) {
      db.exec('BEGIN');
      try { await action(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
    },
    async withExclusiveTransactionAsync(action) {
      return adapter.withTransactionAsync(() => action(adapter));
    },
  };
  return adapter;
}

function loadRepository(adapter) {
  const loadTs = (filePath, extraRequire) => {
    const code = ts.transpileModule(fs.readFileSync(filePath, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const result = { exports: {} };
    vm.runInNewContext(code, {
      exports: result.exports,
      module: result,
      require: extraRequire,
      Date, Error, Math, Map, Number, JSON, Set, String,
    });
    return result.exports;
  };
  return loadTs(path.join(__dirname, '../src/libraryRepository.ts'), (id) => {
    if (id === 'expo-sqlite') return { openDatabaseAsync: async () => adapter };
    if (id === './libraryBackup') return loadTs(path.join(__dirname, '../src/libraryBackup.ts'), (dep) => require(dep));
    return require(id);
  });
}

function createLegacyDatabase() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE books (
      id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, uri TEXT NOT NULL,
      format TEXT NOT NULL, createdAt INTEGER NOT NULL, chapterCount INTEGER NOT NULL,
      officialBookId TEXT
    );
    CREATE TABLE reading_progress (
      bookId TEXT PRIMARY KEY NOT NULL, chapterIndex INTEGER NOT NULL DEFAULT 0,
      scrollY REAL NOT NULL DEFAULT 0, updatedAt INTEGER NOT NULL
    );
    CREATE TABLE reader_preferences (
      id INTEGER PRIMARY KEY CHECK(id=1), darkMode INTEGER NOT NULL DEFAULT 0,
      fontSize INTEGER NOT NULL DEFAULT 18, lineSpacing REAL NOT NULL DEFAULT 1.9
    );
    CREATE TABLE tomato_book_chapters (
      bookId TEXT NOT NULL, chapterId TEXT NOT NULL, title TEXT NOT NULL,
      chapterOrder INTEGER NOT NULL, PRIMARY KEY(bookId, chapterId)
    );
    CREATE TABLE downloader_settings (id INTEGER PRIMARY KEY CHECK(id=1), serviceUrl TEXT NOT NULL);
    CREATE TABLE app_settings (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);
    CREATE TABLE download_tasks (
      id INTEGER PRIMARY KEY CHECK(id=1), taskJson TEXT NOT NULL, updatedAt INTEGER NOT NULL
    );
    INSERT INTO books (id,title,uri,format,createdAt,chapterCount,officialBookId)
      VALUES ('old-book','旧书','file:///old.txt','txt',42,1,'alpha~book');
    INSERT INTO reading_progress (bookId,chapterIndex,scrollY,updatedAt)
      VALUES ('old-book',3,88,43);
  `);
  const task = {
    version: 1, outputBookId: 'old-task', title: '旧任务', officialBookId: 'alpha~book',
    chapters: [{ id: 'alpha~chapter-1', title: '第一章' }], firstChapterNumber: 1,
    status: 'paused', lastError: '',
  };
  db.prepare('INSERT INTO download_tasks (id,taskJson,updatedAt) VALUES (1,?,?)').run(JSON.stringify(task), 44);
  return { db, task };
}

const task = (id, title = id) => ({
  version: 1, outputBookId: id, title, officialBookId: `alpha~${id}`,
  chapters: [{ id: `alpha~chapter-${id}`, title: '第一章' }], firstChapterNumber: 1,
  status: 'paused', lastError: '',
});

test('versioned migration preserves legacy shelf data and expands the single task slot', async (t) => {
  const { db, task: legacyTask } = createLegacyDatabase();
  t.after(() => db.close());
  const repository = loadRepository(createAdapter(db));

  const books = await repository.loadBooks();
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 7);
  assert.deepEqual(JSON.parse(JSON.stringify(books[0])), {
    id: 'old-book', title: '旧书', sourceTitle: '旧书', uri: 'file:///old.txt', format: 'txt',
    createdAt: 42, chapterCount: 1, officialBookId: 'alpha~book', readingMode: 'local', fileHash: null, coverUri: null,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadProgress('old-book'))), {
    chapterIndex: 3, scrollY: 88, textOffset: 0,
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadDownloadTasks())), [legacyTask]);

  const schema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='download_tasks'").get().sql;
  assert.match(schema, /taskId TEXT PRIMARY KEY/);
  assert.doesNotMatch(schema, /CHECK\s*\(\s*id\s*=\s*1\s*\)/i);

  await repository.persistDownloadTask(task('second-task'));
  await repository.persistDownloadTask(task('old-task', '更新后的旧任务'));
  const tasks = await repository.loadDownloadTasks();
  assert.equal(tasks.length, 2);
  assert.equal(tasks.find((item) => item.outputBookId === 'old-task').title, '更新后的旧任务');

  await repository.clearDownloadTask('old-task');
  assert.deepEqual(JSON.parse(JSON.stringify((await repository.loadDownloadTasks()).map((item) => item.outputBookId))), ['second-task']);

  const pdfBook = {
    id: 'pdf-1', title: '扫描书', uri: 'file:///pdf-1.pdf', format: 'pdf',
    createdAt: 100, chapterCount: 12, fileHash: '1024:abcd:1234',
  };
  await repository.persistBook(pdfBook);
  await repository.persistPdfProgress('pdf-1', { pageIndex: 7, pageCount: 12 });
  assert.equal((await repository.findBookByFileHash('pdf', '1024:abcd:1234')).id, 'pdf-1');
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadPdfProgress('pdf-1'))), { pageIndex: 7, pageCount: 12 });
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadProgress('old-book'))), {
    chapterIndex: 3, scrollY: 88, textOffset: 0,
  });
  await repository.removeBookFromLibrary('pdf-1');
  assert.equal(await repository.findBookByFileHash('pdf', '1024:abcd:1234'), null);
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadPdfProgress('pdf-1'))), { pageIndex: 0, pageCount: 0 });
});

test('persistBook upserts a duplicate id, replaces chapter mappings, and preserves reading progress', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const repository = loadRepository(createAdapter(db));
  const initial = {
    id: 'same-book', title: '旧书名', sourceTitle: '原始名', uri: 'file:///old.txt', format: 'txt',
    createdAt: 10, chapterCount: 2, officialBookId: 'alpha~book', readingMode: 'local',
  };
  await repository.persistBook(initial, [
    { id: 'chapter-1', title: '第一章', order: 0 },
    { id: 'chapter-2', title: '第二章', order: 1 },
  ]);
  await repository.persistProgress('same-book', { chapterIndex: 1, scrollY: 200, textOffset: 0 });
  await repository.persistBook({ ...initial, title: '新书名', uri: 'file:///new.txt', createdAt: 20, chapterCount: 1 }, [
    { id: 'chapter-1', title: '第一章（修订）', order: 0 },
  ]);

  const [book] = await repository.loadBooks();
  assert.equal(book.title, '新书名');
  assert.equal(book.uri, 'file:///new.txt');
  assert.equal(book.createdAt, 20);
  assert.deepEqual(await repository.loadTomatoChapterIds('same-book'), ['chapter-1']);
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadProgress('same-book'))), {
    chapterIndex: 1, scrollY: 200, textOffset: 0,
  });

  await repository.persistBook({ ...initial, title: '再次保存', createdAt: 30 });
  assert.deepEqual(await repository.loadTomatoChapterIds('same-book'), ['chapter-1']);
});

test('parallel book persistence serializes transactions without losing either book', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const repository = loadRepository(createAdapter(db));
  const book = (id) => ({
    id, title: id, uri: `file:///${id}.txt`, format: 'txt', createdAt: 1,
    chapterCount: 1, officialBookId: `alpha~${id}`, readingMode: 'local',
  });

  await Promise.all([
    repository.persistBook(book('parallel-a'), [{ id: 'chapter-a', title: 'A', order: 0 }]),
    repository.persistBook(book('parallel-b'), [{ id: 'chapter-b', title: 'B', order: 0 }]),
  ]);

  assert.deepEqual((await repository.loadBooks()).map((item) => item.id).sort(), ['parallel-a', 'parallel-b']);
  assert.deepEqual(await repository.loadTomatoChapterIds('parallel-a'), ['chapter-a']);
  assert.deepEqual(await repository.loadTomatoChapterIds('parallel-b'), ['chapter-b']);
});

test('refuses to open a database created by a newer schema version', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('PRAGMA user_version = 9');
  const repository = loadRepository(createAdapter(db));
  await assert.rejects(repository.loadBooks(), /比当前应用更新/);
  assert.equal(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='books'").get(), undefined);
});

test('schema v4 adds sourceBookId to tomato_book_chapters and preserves per-chapter provenance', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const repository = loadRepository(createAdapter(db));
  await repository.persistBook(
    {
      id: 'multi-book',
      title: '多源书',
      uri: 'file:///multi.txt',
      format: 'txt',
      createdAt: 10,
      chapterCount: 2,
      officialBookId: 'beta~book',
      readingMode: 'local',
    },
    [
      { id: 'alpha~c1', title: '第一章', order: 0, sourceBookId: 'alpha~book' },
      { id: 'beta~c2', title: '第二章', order: 1, sourceBookId: 'beta~book' },
    ],
  );
  const rows = db.prepare('SELECT chapterId, sourceBookId FROM tomato_book_chapters WHERE bookId=? ORDER BY chapterOrder').all('multi-book');
  assert.deepEqual(rows.map((r) => ({ chapterId: r.chapterId, sourceBookId: r.sourceBookId })), [
    { chapterId: 'alpha~c1', sourceBookId: 'alpha~book' },
    { chapterId: 'beta~c2', sourceBookId: 'beta~book' },
  ]);
});

test('loadShelfBooks joins reading and pdf progress without N+1 queries and app settings round-trip', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const repository = loadRepository(createAdapter(db));
  await repository.persistBook({
    id: 'txt-1', title: '小说', uri: 'file:///a.txt', format: 'txt', createdAt: 10, chapterCount: 50, readingMode: 'local',
  });
  await repository.persistBook({
    id: 'pdf-1', title: '文档', uri: 'file:///b.pdf', format: 'pdf', createdAt: 20, chapterCount: 80, readingMode: 'local',
  });
  await repository.persistProgress('txt-1', { chapterIndex: 11, scrollY: 0, textOffset: 0 });
  await repository.persistPdfProgress('pdf-1', { pageIndex: 14, pageCount: 80 });

  const shelf = await repository.loadShelfBooks();
  const txt = shelf.find((item) => item.id === 'txt-1');
  const pdf = shelf.find((item) => item.id === 'pdf-1');
  assert.equal(txt.readChapterIndex, 11);
  assert.ok(typeof txt.lastReadAt === 'number' && txt.lastReadAt > 0);
  assert.equal(pdf.readPageIndex, 14);
  assert.ok(typeof pdf.lastReadAt === 'number' && pdf.lastReadAt > 0);

  assert.equal(await repository.loadAppSetting('shelf_sort_mode'), null);
  await repository.persistAppSetting('shelf_sort_mode', 'title');
  assert.equal(await repository.loadAppSetting('shelf_sort_mode'), 'title');
});

test('schema v5 preserves reader preferences, supports themes/padding/spacing, and persists bookmarks', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const repository = loadRepository(createAdapter(db));

  await repository.persistReaderPreferences({
    darkMode: false,
    fontSize: 22,
    lineSpacing: 2.1,
    pageTurnMode: 'tap',
    theme: 'green',
    horizontalPadding: 28,
    paragraphSpacing: 'loose',
  });
  const prefs = await repository.loadReaderPreferences();
  assert.equal(prefs.theme, 'green');
  assert.equal(prefs.darkMode, false);
  assert.equal(prefs.horizontalPadding, 28);
  assert.equal(prefs.paragraphSpacing, 'loose');
  assert.equal(prefs.fontSize, 22);

  await repository.persistBook({
    id: 'bm-book', title: '书签书', uri: 'file:///bm.txt', format: 'txt', createdAt: 1, chapterCount: 5,
  });
  await repository.saveBookmark({
    id: 'bm-1', bookId: 'bm-book', chapterIndex: 2, chapterTitle: '第三章',
    scrollY: 120, textOffset: 0, excerpt: '精彩片段', createdAt: 1000,
  });
  const loaded = await repository.loadBookmarks('bm-book');
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].chapterTitle, '第三章');
  assert.equal(loaded[0].excerpt, '精彩片段');

  await repository.deleteBookmark('bm-1');
  assert.equal((await repository.loadBookmarks('bm-book')).length, 0);

  await repository.saveBookmark({
    id: 'bm-2', bookId: 'bm-book', chapterIndex: 3, chapterTitle: '第四章',
    scrollY: 0, textOffset: 0, excerpt: '待级联删除', createdAt: 2000,
  });
  await repository.removeBookFromLibrary('bm-book');
  assert.equal((await repository.loadBookmarks('bm-book')).length, 0);
});

test('schema v6 supports coverUri, transferOnlineBookToLocal, search history, and web bookmarks', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const repository = loadRepository(createAdapter(db));

  await repository.persistBook({
    id: 'epub-cover', title: '带封面书', uri: 'file:///a.epub', format: 'epub',
    createdAt: 10, chapterCount: 3, coverUri: 'file:///covers/epub-cover.jpg',
  });
  const [savedCover] = await repository.loadBooks();
  assert.equal(savedCover.coverUri, 'file:///covers/epub-cover.jpg');

  await repository.persistOnlineBook({
    id: 'web~aHR0cHM6Ly9leGFtcGxlLmNvbS9ib29r', title: '在线转离线',
    uri: 'https://example.com/book', format: 'txt', createdAt: 20, chapterCount: 30,
    officialBookId: 'web~aHR0cHM6Ly9leGFtcGxlLmNvbS9ib29r', readingMode: 'online',
  });
  await repository.persistProgress('web~aHR0cHM6Ly9leGFtcGxlLmNvbS9ib29r', { chapterIndex: 14, scrollY: 320, textOffset: 0 });
  await repository.saveBookmark({
    id: 'bm-online', bookId: 'web~aHR0cHM6Ly9leGFtcGxlLmNvbS9ib29r', chapterIndex: 14,
    chapterTitle: '第十五章', scrollY: 320, textOffset: 0, excerpt: '在线书签', createdAt: 50,
  });
  await repository.persistBook({
    id: 'local-offline', title: '在线转离线', uri: 'file:///local-offline.txt', format: 'txt',
    createdAt: 30, chapterCount: 30, officialBookId: 'web~aHR0cHM6Ly9leGFtcGxlLmNvbS9ib29r', readingMode: 'local',
  });
  await repository.transferOnlineBookToLocal('web~aHR0cHM6Ly9leGFtcGxlLmNvbS9ib29r', 'local-offline');

  const booksAfter = await repository.loadBooks();
  assert.equal(booksAfter.some((b) => b.id === 'web~aHR0cHM6Ly9leGFtcGxlLmNvbS9ib29r'), false);
  const transferredProgress = await repository.loadProgress('local-offline');
  assert.equal(transferredProgress.chapterIndex, 14);
  assert.equal(transferredProgress.scrollY, 320);
  const transferredBookmarks = await repository.loadBookmarks('local-offline');
  assert.equal(transferredBookmarks.length, 1);
  assert.equal(transferredBookmarks[0].excerpt, '在线书签');

  await repository.saveSearchHistoryTerm('三体');
  await repository.saveSearchHistoryTerm('红树林');
  await repository.saveSearchHistoryTerm('三体');
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadSearchHistory())), ['三体', '红树林']);
  await repository.clearSearchHistory();
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadSearchHistory())), []);

  await repository.saveWebBookmark({ url: 'https://example.com/novels', title: '示例书站', createdAt: 100 });
  assert.equal((await repository.loadWebBookmarks()).length, 1);
  await repository.deleteWebBookmark('https://example.com/novels');
  assert.equal((await repository.loadWebBookmarks()).length, 0);
});

test('schema v7 persists keepAwake/customBrightness and supports full backup export and selective restore', async (t) => {
  const db1 = new DatabaseSync(':memory:');
  const db2 = new DatabaseSync(':memory:');
  t.after(() => { db1.close(); db2.close(); });
  const repo1 = loadRepository(createAdapter(db1));
  const repo2 = loadRepository(createAdapter(db2));

  await repo1.persistReaderPreferences({
    darkMode: false, fontSize: 21, lineSpacing: 1.9, pageTurnMode: 'tap',
    theme: 'sepia', horizontalPadding: 28, paragraphSpacing: 'loose',
    keepAwake: false, customBrightness: 0.65,
  });
  const prefs = await repo1.loadReaderPreferences();
  assert.equal(prefs.keepAwake, false);
  assert.equal(prefs.customBrightness, 0.65);

  await repo1.persistBook({
    id: 'local-src', title: '匹配书', uri: 'file:///src.pdf', format: 'pdf',
    createdAt: 10, chapterCount: 50, fileHash: 'hash-abc',
  });
  await repo1.persistBook({
    id: 'missing-src', title: '缺失本地书', uri: 'file:///missing.txt', format: 'txt',
    createdAt: 20, chapterCount: 30,
  });
  await repo1.persistPdfProgress('local-src', { pageIndex: 18, pageCount: 50 });
  await repo1.persistProgress('missing-src', { chapterIndex: 5, scrollY: 100, textOffset: 0 });
  await repo1.saveBookmark({
    id: 'bm-match', bookId: 'local-src', chapterIndex: 18, chapterTitle: '第19页',
    scrollY: 0, textOffset: 0, excerpt: '重要笔记', createdAt: 99,
  });

  const snapshot = await repo1.exportLibrarySnapshot();
  assert.equal(snapshot.schemaVersion, 1);

  // Device 2 has the PDF imported under a different book ID with the same fileHash
  await repo2.persistBook({
    id: 'local-dst', title: '匹配书', uri: 'file:///dst.pdf', format: 'pdf',
    createdAt: 100, chapterCount: 50, fileHash: 'hash-abc',
  });
  const report = await repo2.applyLibraryBackup(snapshot);
  assert.equal(report.matchedBooks, 1);
  assert.equal(report.restoredProgress, 1);
  assert.equal(report.restoredBookmarks, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(report.missingLocalBooks)), ['缺失本地书']);

  const restoredPdf = await repo2.loadPdfProgress('local-dst');
  assert.equal(restoredPdf.pageIndex, 18);
  const restoredBm = await repo2.loadBookmarks('local-dst');
  assert.equal(restoredBm.length, 1);
  assert.equal(restoredBm[0].excerpt, '重要笔记');
  const restoredPrefs = await repo2.loadReaderPreferences();
  assert.equal(restoredPrefs.theme, 'sepia');
  assert.equal(restoredPrefs.keepAwake, false);
  assert.equal(restoredPrefs.customBrightness, 0.65);
  // Missing local book was NOT created as a broken record
  assert.equal((await repo2.loadBooks()).length, 1);
});
