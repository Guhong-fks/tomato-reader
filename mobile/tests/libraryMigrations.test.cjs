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
  const sourcePath = path.join(__dirname, '../src/libraryRepository.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, {
    exports: result.exports,
    module: result,
    require(id) {
      if (id === 'expo-sqlite') return { openDatabaseAsync: async () => adapter };
      return require(id);
    },
    Date,
    Error,
    Number,
    JSON,
    Set,
    String,
  });
  return result.exports;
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
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4);
  assert.deepEqual(JSON.parse(JSON.stringify(books[0])), {
    id: 'old-book', title: '旧书', sourceTitle: '旧书', uri: 'file:///old.txt', format: 'txt',
    createdAt: 42, chapterCount: 1, officialBookId: 'alpha~book', readingMode: 'local', fileHash: null,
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
