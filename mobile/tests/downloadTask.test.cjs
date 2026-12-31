const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const ts = require('typescript');

function loadRepository(db) {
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
    const code = ts.transpileModule(fs.readFileSync(filePath, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const result = { exports: {} };
    vm.runInNewContext(code, {
      exports: result.exports,
      module: result,
      require: req,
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

async function withLegacyTask(task, run) {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE download_tasks (id INTEGER PRIMARY KEY CHECK(id=1), taskJson TEXT NOT NULL, updatedAt INTEGER NOT NULL)');
  db.prepare('INSERT INTO download_tasks (id,taskJson,updatedAt) VALUES (1,?,?)').run(JSON.stringify(task), Date.now());
  try { await run(loadRepository(db), db); } finally { db.close(); }
}

test('legacy service task restores with its book and chapters safely paused', async () => {
  const legacy = {
    version: 1, outputBookId: 'old-output', title: '旧服务任务', officialBookId: 'tomato~987',
    chapters: [{ id: 'chapter-9', title: '第九章', accessible: false }], firstChapterNumber: 9,
    downloaderMode: 'service', serviceUrl: 'http://old-host:5000', status: 'running', lastError: '',
  };
  await withLegacyTask(legacy, async (repository) => {
    const [restored] = await repository.loadDownloadTasks();
    assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
      version: 1, outputBookId: 'old-output', title: '旧服务任务', officialBookId: 'tomato~987',
      chapters: [{ id: 'chapter-9', title: '第九章', accessible: false }], firstChapterNumber: 9,
      status: 'paused', lastError: '电脑下载服务已停用，此任务已暂停。',
    });
  });
});

test('legacy native task restores its original status and drops retired settings fields', async () => {
  const legacy = {
    version: 1, outputBookId: 'native-output', title: '手机任务', officialBookId: '123',
    chapters: [{ id: 'chapter-1', title: '第一章' }], firstChapterNumber: 1,
    downloaderMode: 'native', serviceUrl: '', status: 'running', lastError: '原有错误',
  };
  await withLegacyTask(legacy, async (repository) => {
    const [restored] = await repository.loadDownloadTasks();
    assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
      version: 1, outputBookId: 'native-output', title: '手机任务', officialBookId: '123',
      chapters: [{ id: 'chapter-1', title: '第一章' }], firstChapterNumber: 1,
      status: 'running', lastError: '原有错误',
    });
  });
});

test('malformed durable tasks are rejected and removed without affecting other tasks', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE download_tasks (id INTEGER PRIMARY KEY CHECK(id=1), taskJson TEXT NOT NULL, updatedAt INTEGER NOT NULL)');
  db.prepare('INSERT INTO download_tasks (id,taskJson,updatedAt) VALUES (1,?,?)').run('{"version":99}', Date.now());
  const repository = loadRepository(db);
  assert.deepEqual(JSON.parse(JSON.stringify(await repository.loadDownloadTasks())), []);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM download_tasks').get().count, 0);
  db.close();
});
