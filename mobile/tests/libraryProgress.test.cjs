const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadRepository(database) {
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
    if (id === 'expo-sqlite') return { openDatabaseAsync: async () => database };
    if (id === './libraryBackup') return loadTs(path.join(__dirname, '../src/libraryBackup.ts'), (dep) => require(dep));
    return require(id);
  });
}

test('reading progress migration adds a byte offset and round trips it without losing old scroll fields', async () => {
  const migrations = [];
  const statements = [];
  const queries = [];
  const database = {
    async execAsync(sql) { migrations.push(sql); },
    async withTransactionAsync(action) { await action(); },
    async getAllAsync(sql) {
      if (sql.includes('table_info(books)')) return [{ name: 'officialBookId' }, { name: 'sourceTitle' }];
      if (sql.includes('table_info(reader_preferences)')) return [{ name: 'pageTurnMode' }];
      if (sql.includes('table_info(reading_progress)')) return [{ name: 'bookId' }, { name: 'chapterIndex' }, { name: 'scrollY' }];
      return [];
    },
    async getFirstAsync(sql) {
      queries.push(sql);
      if (sql.includes('reading_progress')) return { chapterIndex: 0, scrollY: 740, textOffset: 262144 };
      return null;
    },
    async runAsync(sql, ...values) { statements.push({ sql, values }); },
  };
  const repository = loadRepository(database);

  const progress = await repository.loadProgress('large-book');
  assert.deepEqual({ ...progress }, { chapterIndex: 0, scrollY: 740, textOffset: 262144 });
  assert.ok(migrations.some((sql) => sql.includes('ALTER TABLE reading_progress ADD COLUMN textOffset INTEGER NOT NULL DEFAULT 0')));
  assert.ok(queries.some((sql) => sql.includes('SELECT chapterIndex,scrollY,textOffset FROM reading_progress')));

  await repository.persistProgress('large-book', { chapterIndex: 0, scrollY: 0, textOffset: 524288 });
  const save = statements.find(({ sql }) => sql.includes('INSERT INTO reading_progress'));
  assert.deepEqual(save.values.slice(0, 4), ['large-book', 0, 0, 524288]);
  assert.ok(save.sql.includes('textOffset=excluded.textOffset'));
});

test('legacy source names are backfilled before renaming and blank names are rejected', async () => {
  const migrations = [];
  const statements = [];
  const database = {
    async execAsync(sql) { migrations.push(sql); },
    async withTransactionAsync(action) { await action(); },
    async getAllAsync(sql) {
      if (sql.includes('table_info(books)')) return [{ name: 'officialBookId' }];
      if (sql.includes('table_info(reader_preferences)')) return [{ name: 'pageTurnMode' }];
      if (sql.includes('table_info(reading_progress)')) return [{ name: 'textOffset' }];
      return [];
    },
    async getFirstAsync(sql) { return sql.includes('user_version') ? { user_version: 0 } : null; },
    async runAsync(sql, ...values) { statements.push({ sql, values }); return { changes: 1 }; },
  };
  const repository = loadRepository(database);

  await repository.renameBookInLibrary('book-1', '  新书名  ');
  assert.ok(migrations.some((sql) => sql.includes('ALTER TABLE books ADD COLUMN sourceTitle TEXT')));
  assert.ok(statements.some(({ sql }) => sql === "UPDATE books SET sourceTitle=title WHERE sourceTitle IS NULL OR trim(sourceTitle)=''"));
  const rename = statements.find(({ sql }) => sql === "UPDATE books SET sourceTitle=COALESCE(NULLIF(trim(sourceTitle),''),title),title=? WHERE id=?");
  assert.deepEqual(rename.values, ['新书名', 'book-1']);
  await assert.rejects(repository.renameBookInLibrary('book-1', '   '), /书名不能为空/);
  assert.equal(statements.filter(({ sql }) => sql.includes('SET sourceTitle=COALESCE')).length, 1);
});
