const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');

function repository(db) {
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
  const loadTs = (filePath, req) => {
    const loaded = { exports: {} };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(filePath, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText, { exports: loaded.exports, module: loaded, Date, Error, Math, Map, Number, JSON, Set, String, require: req });
    return loaded.exports;
  };
  return loadTs(path.join(__dirname, '../src/libraryRepository.ts'), (id) => {
    if (id === './libraryBackup') return loadTs(path.join(__dirname, '../src/libraryBackup.ts'), (dep) => require(dep));
    assert.equal(id, 'expo-sqlite');
    return { openDatabaseAsync: async () => adapter };
  });
}

const online = { id: 'web~Ym9vaw', officialBookId: 'web~Ym9vaw', title: '在线测试书', sourceTitle: '在线测试书',
  uri: 'https://example.org/book/', format: 'txt', readingMode: 'online', createdAt: 100, chapterCount: 3 };

// Keep App + real SQLite integration in node:test; focused screen interaction tests live in tests/ui/.
function appHarness(api, downloadTomatoBook = async () => { throw new Error('unexpected download'); }) {
  const slots = [], effects = [], alerts = [], fileAccesses = [], timers = [];
  let cursor = 0;
  const react = {
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }]; },
    useRef(current) { const index = cursor++; return slots[index] ??= { current }; },
    useCallback: (fn) => fn,
    useMemo(fn, deps) { const index = cursor++, old = slots[index];
      if (!old || deps.some((value, i) => value !== old.deps[i])) slots[index] = { deps, value: fn() };
      return slots[index].value; },
    useEffect(fn, deps) { const index = cursor++, old = slots[index];
      if (!old || deps?.some((value, i) => value !== old[i])) { slots[index] = deps; effects.push(fn); } },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  };
  const network = {
    getBookCatalog: async () => ({ title: online.title, chapters: [1, 2, 3].map((n) => ({ id: `c${n}`, title: `第${n}章` })) }),
    getReaderChapter: async (_book, _id, title) => ({ title, text: '在线章节的完整正文。' }),
  };
  const overrides = {
    react: { ...react, default: react, __esModule: true },
    'react-native': { ...Object.fromEntries(['ActivityIndicator', 'FlatList', 'Image', 'Modal', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'].map((key) => [key, key])),
      Alert: { alert: (...args) => alerts.push(args) }, Keyboard: { dismiss() {} } },
    'react-native-safe-area-context': { SafeAreaProvider: 'SafeAreaProvider' },
    'expo-file-system': { File: class { constructor(uri) { fileAccesses.push(uri); throw new Error('online must not touch files'); } } },
    './src/libraryRepository': api,
    './src/tomatoApi': network,
    './src/ReaderScreen': { default: 'ReaderScreen', __esModule: true },
    './src/PdfReaderScreen': { default: 'PdfReaderScreen', __esModule: true },
    './src/pdfImport': { cleanupPdfImportStaging() {}, importPdfToLibrary: async () => { throw new Error('unused'); } },
    './src/pdfPageCache': { deletePdfPageCache() {} },
    './src/WebNovelBrowser': { default: 'WebNovelBrowser', WebPageWorker: 'WebPageWorker', __esModule: true },
    './src/webNovelSources': { inspectWebResource: async () => ({ book: { ...online, sourceId: 'web', resourceUrl: online.uri },
      catalog: await network.getBookCatalog(), chapterIndex: 1, initialChapter: { title: '第2章', text: '当前网页正文。' } }) },
    './useWebInspection': { useWebInspection: () => ({ showWebBrowser: false, browserQuery: '', webPreview: '', webVerified: false,
      openWebBrowser() {}, closeWebBrowser() {}, resetWebVerification() {}, verifyWebPreview() {} }) },
    './src/appStyles': { styles: {} },
    './src/tomatoDownload': { recoverTomatoUpdates: async () => {}, downloadTomatoBook,
      discardTomatoDownloadFiles: async () => {} },
    './src/bookSearchGroups': { groupSearchBooks: () => [] },
    './src/readerBenchmark': { readerBenchmark() {} },
  };
  const load = (file) => {
    const loaded = { exports: {} };
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React,
    } }).outputText, { exports: loaded.exports, module: loaded, AbortController, Date, Error, setTimeout: (fn) => { timers.push(fn); return timers.length; },
      require: (id) => {
        if (id === './libraryRepository') return api;
        if (id === './tomatoApi') return network;
        if (id === 'react') return { ...react, default: react, __esModule: true };
        if (id === './src/onlineReader') return load(path.join(__dirname, '../src/onlineReader.ts'));
        if (id === './src/downloadTaskQueue') return load(path.join(__dirname, '../src/downloadTaskQueue.ts'));
        if (id === './src/useDownloadTasks') return load(path.join(__dirname, '../src/useDownloadTasks.ts'));
        if (id === './src/NetworkImportScreen') return load(path.join(__dirname, '../src/NetworkImportScreen.tsx'));
        if (id === './NetworkSearchResults') return load(path.join(__dirname, '../src/NetworkSearchResults.tsx'));
        if (id === './ChapterRangeSelector') return load(path.join(__dirname, '../src/ChapterRangeSelector.tsx'));
        if (id === './RemoteSourceDetails') return load(path.join(__dirname, '../src/RemoteSourceDetails.tsx'));
        if (id === './SourceSwitchModal') return { default: () => null, __esModule: true };
        if (id === './src/localImport') return load(path.join(__dirname, '../src/localImport.ts'));
        if (id === './src/libraryBackup') return load(path.join(__dirname, '../src/libraryBackup.ts'));
        if (id === './src/ShelfScreen') return load(path.join(__dirname, '../src/ShelfScreen.tsx'));
        if (id === './downloadTaskQueue') return load(path.join(__dirname, '../src/downloadTaskQueue.ts'));
        if (id === '../modules/download-foreground-service') return {
          isDownloadForegroundServiceAvailable: () => false,
          requestDownloadNotificationPermission: async () => false,
          updateDownloadForegroundNotification: async () => false,
          stopDownloadForegroundNotification: async () => {},
        };
        if (id === './tomatoDownload') return overrides['./src/tomatoDownload'];
        if (id === './id') return { createLocalId: () => 'test-download-id' };
        if (id === './onlineReader') return load(path.join(__dirname, '../src/onlineReader.ts'));
        if (id === './WebNovelBrowser') return overrides['./src/WebNovelBrowser'];
        if (id === './networkImportInput') return load(path.join(__dirname, '../src/networkImportInput.ts'));
        if (id === './sourceIdentity') return load(path.join(__dirname, '../src/sourceIdentity.ts'));
        if (id === './bookSearchGroups') return overrides['./src/bookSearchGroups'];
        if (id === './webNovelSources') return overrides['./src/webNovelSources'];
        if (id === './appStyles') return overrides['./src/appStyles'];
        return overrides[id] ?? {};
      } });
    return loaded.exports;
  };
  const app = load(path.join(__dirname, '../App.tsx')).default;
  const renderComponents = (node) => {
    if (!node || typeof node !== 'object') return node;
    if (typeof node.type === 'function') return renderComponents(node.type(node.props));
    node.children = (node.children ?? []).map(renderComponents);
    return node;
  };
  return { alerts, fileAccesses, runTimers() { timers.splice(0).forEach((fn) => fn()); },
    render() { cursor = 0; return renderComponents(app()); },
    async mount() { this.render(); effects.splice(0).forEach((effect) => effect()); await new Promise(setImmediate); return this.render(); },
    async flushEffects() {
      for (let i = 0; i < 8; i += 1) {
        this.render();
        const pending = effects.splice(0);
        if (!pending.length) return;
        pending.forEach((effect) => effect());
        await new Promise(setImmediate);
      }
    },
  };
}

function nodes(tree) {
  const found = [];
  const walk = (node) => { if (!node || typeof node !== 'object') return; found.push(node); (node.children ?? []).flat(Infinity).forEach(walk); };
  walk(tree); return found;
}


test('online shelf and reading progress survive a real SQLite close and reopen', async (t) => {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'online-shelf-'));
  const file = path.join(dir, 'library.db');
  let db = new DatabaseSync(file);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const api = repository(db);
  assert.equal(typeof api.persistOnlineBook, 'function');
  await api.persistOnlineBook(online);
  await api.persistProgress(online.id, { chapterIndex: 2, scrollY: 753, textOffset: 0 });
  db.close(); db = new DatabaseSync(file);
  const reopened = repository(db);
  const books = await reopened.loadBooks();
  assert.equal(books.length, 1);
  assert.equal(books[0].readingMode, 'online');
  assert.equal(books[0].officialBookId, online.id);
  assert.equal(books[0].uri, online.uri);
  assert.deepEqual({ ...await reopened.loadProgress(online.id) }, { chapterIndex: 2, scrollY: 753, textOffset: 0 });
});

test('shelf click opens the online reader at saved progress and returns to the shelf, not network import', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const api = repository(db);
  await api.persistOnlineBook(online);
  await api.persistProgress(online.id, { chapterIndex: 1, scrollY: 640, textOffset: 0 });
  const app = appHarness(api);
  const shelf = await app.mount();
  const list = nodes(shelf).find((node) => node.type === 'FlatList' && node.props.numColumns === 3);
  const card = list.props.renderItem({ item: list.props.data.find((item) => item.type === 'book') });
  nodes(card).find((node) => node.props.accessibilityLabel?.startsWith('打开《')).props.onPress();
  await new Promise(setImmediate);
  const reader = nodes(app.render()).find((node) => node.type === 'ReaderScreen');
  assert.ok(reader, 'shelf click must open the native online reader, not the local file reader');
  assert.deepEqual({ ...reader.props.initialProgress }, { chapterIndex: 1, scrollY: 640, textOffset: 0 });
  assert.equal(reader.props.initialChapter.title, '第2章');
  assert.equal(app.fileAccesses.length, 0);
  reader.props.onClose();
  const closed = nodes(app.render());
  assert.equal(closed.find((node) => node.type === 'Modal' && node.props.onRequestClose?.name === 'closeNetworkImport')?.props.visible, false);
  assert.equal((await api.loadBooks()).length, 1);
  assert.equal(app.alerts.length, 0);
});

test('an online chapter can opt into the shelf from the reader without creating a download', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const api = repository(db), app = appHarness(api);
  const tree = await app.mount();
  await nodes(tree).find((node) => node.type === 'WebNovelBrowser').props.onInspect({ url: 'https://example.org/book/2.html', html: '' }, new AbortController().signal);
  let reader = nodes(app.render()).find((node) => node.type === 'ReaderScreen');
  assert.equal(typeof reader.props.onAddToShelf, 'function');
  assert.equal(reader.props.isOnShelf, false);
  await reader.props.onAddToShelf();
  reader = nodes(app.render()).find((node) => node.type === 'ReaderScreen');
  assert.equal(reader.props.isOnShelf, true);
  const books = await api.loadBooks();
  assert.equal(books.length, 1);
  assert.equal(books[0].id, online.id);
  assert.equal(books[0].readingMode, 'online');
  assert.equal(await api.loadDownloadTask(), null);
  assert.equal(app.fileAccesses.length, 0);
});

test('restored downloads run two at once and fill a released slot from the queue', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const api = repository(db);
  for (const [id, status] of [['task-a', 'running'], ['task-b', 'running'], ['task-c', 'queued']]) {
    await api.persistDownloadTask({
      version: 1, outputBookId: id, title: id, officialBookId: `alpha~${id}`,
      chapters: [{ id: `alpha~chapter-${id}`, title: '第一章' }], firstChapterNumber: 1,
      status, lastError: '',
    });
  }

  const started = [];
  const resolveTask = new Map();
  const app = appHarness(api, ({ localBookId }) => new Promise((resolve) => {
    started.push(localBookId);
    resolveTask.set(localBookId, (book) => resolve({ book }));
  }));
  await app.mount();
  await app.flushEffects();
  assert.equal(started.length, 2);
  assert.equal(started.includes('task-c'), false);

  resolveTask.get(started[0])({
    id: started[0], title: started[0], uri: `file:///${started[0]}.txt`,
    format: 'txt', createdAt: 1, chapterCount: 1,
  });
  for (let i = 0; i < 12 && !started.includes('task-c'); i += 1) {
    await new Promise(setImmediate);
    await app.flushEffects();
  }
  assert.equal(started.includes('task-c'), true);
  assert.equal(started.length, 3);
});

test('removing an online shelf entry never treats its URL as a local file', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const api = repository(db); await api.persistOnlineBook(online);
  await api.persistProgress(online.id, { chapterIndex: 1, scrollY: 640 });
  const app = appHarness(api), shelf = await app.mount();
  const list = nodes(shelf).find((node) => node.type === 'FlatList' && node.props.numColumns === 3);
  const card = list.props.renderItem({ item: list.props.data.find((item) => item.type === 'book') });
  nodes(card).find((node) => node.props.onLongPress).props.onLongPress();
  const manager = nodes(app.render());
  const remove = manager.find((node) => node.type === 'Pressable' && nodes(node).some((child) => child.type === 'Text' && child.children.includes('删除书籍')));
  remove.props.onPress(); app.runTimers();
  const confirmation = app.alerts.find((alert) => alert[0] === '删除这本书？');
  assert.doesNotMatch(confirmation[1], /本地保存文件也会删除/);
  confirmation[2].find((button) => button.text === '删除').onPress();
  await new Promise(setImmediate);
  assert.equal(app.fileAccesses.length, 0);
  assert.equal((await api.loadBooks()).length, 0);
  assert.equal((await api.loadProgress(online.id)).scrollY, 0);
});

test('legacy shelves migrate as local and repeated online additions preserve renamed titles and progress', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE books (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, uri TEXT NOT NULL,
    format TEXT NOT NULL, createdAt INTEGER NOT NULL, chapterCount INTEGER NOT NULL);
    INSERT INTO books VALUES ('local-book','本地书','file:///books/local.txt','txt',50,2);`);
  const api = repository(db);
  assert.equal((await api.loadBooks())[0].readingMode, 'local');
  await api.persistOnlineBook(online);
  await api.renameBookInLibrary(online.id, '自定义显示名称');
  await api.persistProgress(online.id, { chapterIndex: 2, scrollY: 1234 });
  await api.persistOnlineBook({ ...online, title: '不应覆盖新名称', createdAt: 999 });
  const books = await api.loadBooks();
  assert.equal(books.length, 2);
  const saved = books.find((book) => book.id === online.id);
  assert.equal(saved.title, '自定义显示名称');
  assert.equal(saved.createdAt, online.createdAt);
  assert.equal((await api.loadProgress(online.id)).scrollY, 1234);
  assert.equal(books.find((book) => book.id === 'local-book').uri, 'file:///books/local.txt');
});
