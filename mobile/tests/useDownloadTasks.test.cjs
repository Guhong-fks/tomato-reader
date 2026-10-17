const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function createHarness(restoredTasks = []) {
  const slots = [];
  const persisted = [];
  const downloads = [];
  const openedBooks = [];
  let cursor = 0;
  let nextId = 0;
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => {
        slots[index] = typeof next === 'function' ? next(slots[index]) : next;
      }];
    },
    useRef(current) {
      const index = cursor++;
      return slots[index] ??= { current };
    },
    useCallback(callback) { cursor++; return callback; },
    useEffect() { cursor++; },
  };
  const dependencies = {
    react,
    './id': { createLocalId: () => `new-task-${++nextId}` },
    './libraryRepository': {
      loadDownloadTasks: async () => restoredTasks,
      persistDownloadTask: async (task) => { persisted.push({ ...task }); },
      clearDownloadTask: async () => {},
    },
    './downloadTaskQueue': {
      MAX_CONCURRENT_DOWNLOAD_TASKS: 2,
      selectRunnableDownloadTasks: () => [],
    },
    './tomatoDownload': {
      discardTomatoDownloadFiles: async () => {},
      downloadTomatoBook: () => new Promise((resolve) => downloads.push({ finish: (book) => resolve({ book }) })),
    },
  };
  const loaded = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/useDownloadTasks.ts'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports: loaded.exports,
    module: loaded,
    AbortController,
    require: (id) => dependencies[id] ?? {},
  });

  const options = {
    loading: false,
    refresh: async () => {},
    openBook: async (book) => { openedBooks.push(book); },
    isNetworkImportOpen: false,
    setError: () => {},
    setNetworkImportError: () => {},
  };
  return {
    persisted,
    downloads,
    openedBooks,
    render() {
      cursor = 0;
      return loaded.exports.useDownloadTasks(options);
    },
  };
}

function input(title) {
  return {
    title,
    officialBookId: `alpha~${title}`,
    chapters: [{ id: `alpha~chapter-${title}`, title: '第一章' }],
    firstChapterNumber: 1,
  };
}

function restoredTask(outputBookId, status = 'running') {
  return {
    version: 1,
    outputBookId,
    title: outputBookId,
    officialBookId: `alpha~${outputBookId}`,
    chapters: [{ id: `alpha~chapter-${outputBookId}`, title: '第一章' }],
    firstChapterNumber: 1,
    status,
    lastError: '',
  };
}

async function flushTurns(count = 5) {
  for (let index = 0; index < count; index++) await new Promise(setImmediate);
}

test('rapid enqueues reserve slots against restored and not-yet-persisted tasks', async () => {
  const harness = createHarness([restoredTask('restored')]);
  const hook = harness.render();
  await hook.restoreTasks([]);

  const first = hook.enqueueDownloadTask(input('first'));
  const second = hook.enqueueDownloadTask(input('second'));
  await Promise.all([first, second]);

  assert.deepEqual(harness.persisted.slice(0, 2).map((task) => task.status), ['running', 'queued']);
  await flushTurns();
  assert.equal(harness.downloads.length, 1);
});

test('a stale enqueue callback does not auto-open ahead of an unpumped restored task', async () => {
  const harness = createHarness([restoredTask('restored')]);
  const hook = harness.render();
  await hook.restoreTasks([]);

  await hook.enqueueDownloadTask(input('new'));
  await flushTurns();
  assert.equal(harness.downloads.length, 1);

  harness.downloads[0].finish({ id: 'new-book', title: 'new' });
  await flushTurns();
  assert.deepEqual(harness.openedBooks, []);
});
