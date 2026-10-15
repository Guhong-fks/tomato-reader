const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadProgressSaver() {
  const sourcePath = path.join(__dirname, '../src/readerProgress.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, {
    exports: result.exports,
    module: result,
    require,
    setTimeout,
    clearTimeout,
    Promise,
  });
  return result.exports;
}

test('flushing on reader exit persists the newest pending position immediately', async () => {
  const writes = [];
  let savedNotifications = 0;
  const { createDebouncedProgressSaver } = loadProgressSaver();
  const saver = createDebouncedProgressSaver(async (progress) => { writes.push(progress); }, () => {}, 5, () => { savedNotifications += 1; });
  const earlier = { chapterIndex: 2, scrollY: 180, textOffset: 0 };
  const latest = { chapterIndex: 2, scrollY: 420, textOffset: 0 };

  saver.schedule(earlier);
  saver.schedule(latest);
  await saver.flush();
  await new Promise((resolve) => setTimeout(resolve, 20));

  assert.deepEqual(writes.map((progress) => ({ ...progress })), [latest]);
  assert.equal(savedNotifications, 1);
});

test('a failed progress write remains pending so closing can retry it', async () => {
  let attempts = 0;
  const writes = [];
  const { createDebouncedProgressSaver } = loadProgressSaver();
  const saver = createDebouncedProgressSaver(async (progress) => {
    attempts += 1;
    writes.push(progress);
    if (attempts === 1) throw new Error('storage unavailable');
  }, () => {}, 5);
  const progress = { chapterIndex: 4, scrollY: 760, textOffset: 0 };

  saver.schedule(progress);
  await assert.rejects(saver.flush(), /storage unavailable/);
  await saver.flush();

  assert.deepEqual(writes.map((item) => ({ ...item })), [progress, progress]);
});

test('flushing during an active write also persists any newer position before returning', async () => {
  const first = { chapterIndex: 1, scrollY: 100, textOffset: 0 };
  const latest = { chapterIndex: 1, scrollY: 260, textOffset: 0 };
  const writes = [];
  let releaseFirst;
  const firstWrite = new Promise((resolve) => { releaseFirst = resolve; });
  const { createDebouncedProgressSaver } = loadProgressSaver();
  const saver = createDebouncedProgressSaver(async (progress) => {
    writes.push(progress);
    if (progress.scrollY === first.scrollY) await firstWrite;
  }, () => {}, 5);

  saver.schedule(first);
  const activeFlush = saver.flush();
  await Promise.resolve();
  saver.schedule(latest);
  const closeFlush = saver.flush();
  releaseFirst();
  await Promise.all([activeFlush, closeFlush]);

  assert.deepEqual(writes.map((progress) => ({ ...progress })), [first, latest]);
});
