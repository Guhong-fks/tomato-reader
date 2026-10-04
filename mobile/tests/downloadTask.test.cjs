const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadRepository(database) {
  const sourcePath = path.join(__dirname, '../src/libraryRepository.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, {
    exports: result.exports,
    module: result,
    require(id) {
      if (id === 'expo-sqlite') return { openDatabaseAsync: async () => database };
      return require(id);
    },
    Date,
    Error,
    Number,
    JSON,
  });
  return result.exports;
}

test('download task is persisted in SQLite and survives repository reload', async () => {
  let row = null;
  const migrations = [];
  const database = {
    async execAsync(sql) { migrations.push(sql); },
    async getAllAsync(sql) {
      if (sql.includes('table_info(books)')) return [{ name: 'officialBookId' }, { name: 'sourceTitle' }];
      if (sql.includes('table_info(reader_preferences)')) return [{ name: 'pageTurnMode' }];
      if (sql.includes('table_info(reading_progress)')) return [{ name: 'textOffset' }];
      return [];
    },
    async getFirstAsync(sql) { return sql.includes('download_tasks') ? row : null; },
    async runAsync(sql, ...values) {
      if (sql.includes('INSERT INTO download_tasks')) row = { taskJson: values[0] };
      if (sql.includes('DELETE FROM download_tasks')) row = null;
    },
  };
  const repository = loadRepository(database);
  const task = {
    version: 1,
    outputBookId: 'stable-task-id',
    title: '測試長篇',
    officialBookId: 'tomato~12345',
    chapters: [{ id: 'tomato~chapter-1', title: '第一章' }, { id: 'tomato~chapter-2', title: '第二章' }],
    firstChapterNumber: 1,
    status: 'running',
    lastError: '',
  };

  await repository.persistDownloadTask(task);
  const restored = await repository.loadDownloadTask();
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), task);
  assert.ok(migrations.some((sql) => sql.includes('CREATE TABLE IF NOT EXISTS download_tasks')));
  await repository.clearDownloadTask();
  assert.equal(await repository.loadDownloadTask(), null);
});

test('legacy service task restores with its book and chapters safely paused', async () => {
  const legacy = {
    version: 1, outputBookId: 'old-output', title: '旧服务任务', officialBookId: 'tomato~987',
    chapters: [{ id: 'chapter-9', title: '第九章', accessible: false }], firstChapterNumber: 9,
    downloaderMode: 'service', serviceUrl: 'http://old-host:5000', status: 'running', lastError: '',
  };
  const database = {
    async execAsync() {},
    async getAllAsync(sql) {
      if (sql.includes('table_info(books)')) return [{ name: 'officialBookId' }, { name: 'sourceTitle' }];
      if (sql.includes('table_info(reader_preferences)')) return [{ name: 'pageTurnMode' }];
      if (sql.includes('table_info(reading_progress)')) return [{ name: 'textOffset' }];
      return [];
    },
    async getFirstAsync(sql) { return sql.includes('download_tasks') ? { taskJson: JSON.stringify(legacy) } : null; },
    async runAsync() {},
  };
  const restored = await loadRepository(database).loadDownloadTask();
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
    version: 1, outputBookId: 'old-output', title: '旧服务任务', officialBookId: 'tomato~987',
    chapters: [{ id: 'chapter-9', title: '第九章', accessible: false }], firstChapterNumber: 9,
    status: 'paused', lastError: '电脑下载服务已停用，此任务已暂停。',
  });
});

test('legacy native task restores with its original status and without legacy settings fields', async () => {
  const legacy = {
    version: 1, outputBookId: 'native-output', title: '手机任务', officialBookId: '123',
    chapters: [{ id: 'chapter-1', title: '第一章' }], firstChapterNumber: 1,
    downloaderMode: 'native', serviceUrl: '', status: 'running', lastError: '原有错误',
  };
  const database = {
    async execAsync() {},
    async getAllAsync(sql) {
      if (sql.includes('table_info(books)')) return [{ name: 'officialBookId' }, { name: 'sourceTitle' }];
      if (sql.includes('table_info(reader_preferences)')) return [{ name: 'pageTurnMode' }];
      if (sql.includes('table_info(reading_progress)')) return [{ name: 'textOffset' }];
      return [];
    },
    async getFirstAsync(sql) { return sql.includes('download_tasks') ? { taskJson: JSON.stringify(legacy) } : null; },
    async runAsync() {},
  };
  const restored = await loadRepository(database).loadDownloadTask();
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), {
    version: 1, outputBookId: 'native-output', title: '手机任务', officialBookId: '123',
    chapters: [{ id: 'chapter-1', title: '第一章' }], firstChapterNumber: 1,
    status: 'running', lastError: '原有错误',
  });
});

test('malformed durable task is rejected so startup can clear it safely', async () => {
  const database = {
    async execAsync() {},
    async getAllAsync(sql) {
      if (sql.includes('table_info(books)')) return [{ name: 'officialBookId' }, { name: 'sourceTitle' }];
      if (sql.includes('table_info(reader_preferences)')) return [{ name: 'pageTurnMode' }];
      if (sql.includes('table_info(reading_progress)')) return [{ name: 'textOffset' }];
      return [];
    },
    async getFirstAsync(sql) { return sql.includes('download_tasks') ? { taskJson: '{"version":99}' } : null; },
    async runAsync() {},
  };
  assert.equal(await loadRepository(database).loadDownloadTask(), null);
});
