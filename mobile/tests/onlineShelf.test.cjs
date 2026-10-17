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
  const loaded = { exports: {} };
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/libraryRepository.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { exports: loaded.exports, module: loaded, Date, Error,
    require: (id) => { assert.equal(id, 'expo-sqlite'); return { openDatabaseAsync: async () => adapter }; } });
  return loaded.exports;
}

const online = { id: 'web~Ym9vaw', officialBookId: 'web~Ym9vaw', title: '在线测试书', sourceTitle: '在线测试书',
  uri: 'https://example.org/book/', format: 'txt', readingMode: 'online', createdAt: 100, chapterCount: 3 };

function appHarness(api, downloadTomatoBook = async () => { throw new Error('unexpected download'); }) {
  const slots = [], effects = [], alerts = [], fileAccesses = [], timers = [];
  let cursor = 0;
  const react = {
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }]; },
    useRef(current) { const index = cursor++; return slots[index] ??= { current }; },
    useCallback: (fn) => fn,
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
    'react-native': { ...Object.fromEntries(['ActivityIndicator', 'FlatList', 'Modal', 'Pressable', 'ScrollView', 'Text', 'TextInput', 'View'].map((key) => [key, key])),
      Alert: { alert: (...args) => alerts.push(args) }, Keyboard: { dismiss() {} } },
    'react-native-safe-area-context': { SafeAreaProvider: 'SafeAreaProvider' },
    'expo-file-system': { File: class { constructor(uri) { fileAccesses.push(uri); throw new Error('online must not touch files'); } } },
    './src/libraryRepository': api,
    './src/tomatoApi': network,
    './src/ReaderScreen': { default: 'ReaderScreen', __esModule: true },
    './src/WebNovelBrowser': { default: 'WebNovelBrowser', WebPageWorker: 'WebPageWorker', __esModule: true },
    './src/webNovelSources': { inspectWebResource: async () => ({ book: { ...online, sourceId: 'web', resourceUrl: online.uri },
      catalog: await network.getBookCatalog(), chapterIndex: 1, initialChapter: { title: '第2章', text: '当前网页正文。' } }) },
    './src/appStyles': { styles: {} },
    './src/tomatoDownload': { recoverTomatoUpdates: async () => {}, downloadTomatoBook },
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
        if (id === './src/onlineReader') return load(path.join(__dirname, '../src/onlineReader.ts'));
        if (id === './src/downloadTaskQueue') return load(path.join(__dirname, '../src/downloadTaskQueue.ts'));
        return overrides[id] ?? {};
      } });
    return loaded.exports;
  };
  const app = load(path.join(__dirname, '../App.tsx')).default;
  return { alerts, fileAccesses, runTimers() { timers.splice(0).forEach((fn) => fn()); },
    render() { cursor = 0; return app(); },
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

function readerHarness(api, onAddToShelf) {
  const slots = [], errors = [], cache = new Map(); let cursor = 0;
  const react = {
    useState(initial) { const index = cursor++; if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }]; },
    useRef(current) { const index = cursor++; return slots[index] ??= { current }; },
    useCallback: (fn) => fn, useEffect() {},
    useMemo(fn, deps) { const index = cursor++, old = slots[index];
      if (!old || deps.some((dep, i) => dep !== old.deps[i])) slots[index] = { deps, value: fn() };
      return slots[index].value; },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  };
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const loaded = { exports: {} }; cache.set(name, loaded);
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', name), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    }).outputText, { exports: loaded.exports, module: loaded, Date, Error, setTimeout, clearTimeout,
      require: (id) => {
        if (id === 'react') return { ...react, default: react, __esModule: true };
        if (id === 'react-native') return { ...Object.fromEntries(['ActivityIndicator', 'FlatList', 'Modal', 'Pressable', 'Text', 'View'].map((key) => [key, key])),
          Platform: { OS: 'android' }, StatusBar: {}, Animated: { Value: class {}, View: 'Animated.View' } };
        if (id === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) };
        if (id === './libraryRepository') return api;
        if (id === './appStyles') return { styles: {} };
        if (id === './readerBenchmark') return { readerBenchmark() {} };
        return load(id.replace('./', '') + '.ts');
      } });
    return loaded.exports;
  };
  const Reader = load('ReaderScreen.tsx').default;
  const props = { book: online, reader: { chapters: [{ title: '第一章' }, { title: '第二章' }] },
    initialProgress: { chapterIndex: 1, scrollY: 640, textOffset: 0 }, initialChapter: { title: '第二章', text: '正文。' },
    initialPreferences: { darkMode: false, fontSize: 18, lineSpacing: 1.9, pageTurnMode: 'scroll' }, error: '',
    onClose() {}, onPreferencesChange() {}, onError: (error) => errors.push(error), isOnShelf: false, onAddToShelf };
  return { props, errors, render() { cursor = 0; return Reader(props); } };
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

test('shelf renders independent controls for multiple persisted download tasks', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const api = repository(db);
  for (const [id, title] of [['task-a', '第一本待下载'], ['task-b', '第二本待下载'], ['task-c', '第三本待下载']]) {
    await api.persistDownloadTask({
      version: 1, outputBookId: id, title, officialBookId: `alpha~${id}`,
      chapters: [{ id: `alpha~chapter-${id}`, title: '第一章' }], firstChapterNumber: 1,
      status: 'paused', lastError: '',
    });
  }

  const app = appHarness(api);
  const tree = await app.mount();
  const controls = nodes(tree).filter((node) => node.type === 'Pressable')
    .map((node) => node.props.accessibilityLabel).filter(Boolean);
  for (const title of ['第一本待下载', '第二本待下载', '第三本待下载']) {
    assert.ok(controls.includes(`继续《${title}》下载`));
    assert.ok(controls.includes(`移除《${title}》下载任务`));
  }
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

test('reader menu saves the latest visible position before confirming add to shelf', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const api = repository(db); let added = false;
  const reader = readerHarness(api, async () => {
    const saved = await api.loadProgress(online.id);
    assert.equal(saved.chapterIndex, 1); assert.equal(saved.scrollY, 875);
    await api.persistOnlineBook(online); added = true;
  });
  let list = nodes(reader.render()).find((node) => node.type === 'FlatList');
  list.props.ref.current = { scrollToOffset() {} };
  list.props.onLayout({ nativeEvent: { layout: { width: 360, height: 800 } } });
  list.props.onContentSizeChange(360, 3000);
  list.props.onScroll({ nativeEvent: { contentOffset: { y: 640 } } });
  const touch = { nativeEvent: { pageX: 180, pageY: 200 } };
  list.props.onTouchStart(touch); list.props.onTouchEnd(touch);
  const menu = nodes(reader.render());
  const add = menu.find((node) => node.props.accessibilityLabel === '加入书架');
  assert.ok(add, 'online reading menu must expose an add-to-shelf button');
  list = menu.find((node) => node.type === 'FlatList');
  list.props.onScroll({ nativeEvent: { contentOffset: { y: 875 } } });
  add.props.onPress(); await new Promise(setImmediate);
  assert.equal(added, true);
  assert.equal(reader.errors.length, 0);
});

test('online shelf cards are labeled online and removal never treats their URL as a local file', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const api = repository(db); await api.persistOnlineBook(online);
  await api.persistProgress(online.id, { chapterIndex: 1, scrollY: 640 });
  const app = appHarness(api), shelf = await app.mount();
  const list = nodes(shelf).find((node) => node.type === 'FlatList' && node.props.numColumns === 3);
  const card = list.props.renderItem({ item: list.props.data.find((item) => item.type === 'book') });
  assert.ok(nodes(card).some((node) => node.type === 'Text' && node.children.includes('在线')));
  assert.ok(!nodes(card).some((node) => node.props.accessibilityLabel?.startsWith('检查《')));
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

test('reader does not claim shelf success after a progress write fails and allows retry', async (t) => {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  const api = repository(db); let fail = true, additions = 0;
  const reader = readerHarness({ ...api, persistProgress: async (...args) => {
    if (fail) throw new Error('storage unavailable'); return api.persistProgress(...args);
  } }, async () => { additions++; await api.persistOnlineBook(online); });
  const list = nodes(reader.render()).find((node) => node.type === 'FlatList');
  list.props.onLayout({ nativeEvent: { layout: { width: 360, height: 800 } } });
  const touch = { nativeEvent: { pageX: 180, pageY: 200 } };
  list.props.onTouchStart(touch); list.props.onTouchEnd(touch);
  let add = nodes(reader.render()).find((node) => node.props.accessibilityLabel === '加入书架');
  add.props.onPress(); await new Promise(setImmediate);
  assert.equal(additions, 0);
  assert.match(reader.errors.at(-1), /加入书架失败/);
  assert.equal((await api.loadBooks()).length, 0);
  fail = false;
  add = nodes(reader.render()).find((node) => node.props.accessibilityLabel === '加入书架');
  add.props.onPress(); add.props.onPress(); await new Promise(setImmediate);
  assert.equal(additions, 1, 'duplicate taps must not launch two shelf writes');
  assert.equal((await api.loadBooks()).length, 1);
  reader.props.isOnShelf = true;
  assert.equal(nodes(reader.render()).find((node) => node.props.accessibilityLabel === '已在书架').props.disabled, true);
});
