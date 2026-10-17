const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const sourcePath = path.join(__dirname, '../src/downloadTaskQueue.ts');
const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
vm.runInNewContext(code, { exports: loaded.exports, module: loaded, Set, Math });
const { MAX_CONCURRENT_DOWNLOAD_TASKS, selectRunnableDownloadTasks } = loaded.exports;

const makeTask = (outputBookId, status) => ({ outputBookId, status });

test('scheduler starts at most two tasks, prioritizes recovered running tasks, and fills freed slots', () => {
  const tasks = [
    makeTask('queued-1', 'queued'),
    makeTask('running-1', 'running'),
    makeTask('paused', 'paused'),
    makeTask('running-2', 'running'),
    makeTask('queued-2', 'queued'),
  ];
  assert.equal(MAX_CONCURRENT_DOWNLOAD_TASKS, 2);
  assert.deepEqual(
    JSON.parse(JSON.stringify(selectRunnableDownloadTasks(tasks, new Set()))).map((item) => item.outputBookId),
    ['running-1', 'running-2'],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(selectRunnableDownloadTasks(tasks, new Set(['running-1'])))).map((item) => item.outputBookId),
    ['running-2'],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(selectRunnableDownloadTasks(tasks, new Set(['running-1', 'running-2'])))).map((item) => item.outputBookId),
    [],
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(selectRunnableDownloadTasks([
      makeTask('running-1', 'running'), makeTask('queued-1', 'queued'), makeTask('queued-2', 'queued'),
    ], new Set(['running-1'])))).map((item) => item.outputBookId),
    ['queued-1'],
  );
});
