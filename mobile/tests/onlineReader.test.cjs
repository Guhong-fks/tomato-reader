const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/onlineReader.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;

test('online reader maps a checked remote catalog into the shared reader session', async () => {
  const calls = [];
  const loaded = { exports: {} };
  vm.runInNewContext(code, {
    exports: loaded.exports,
    module: loaded,
    Error,
    require: (id) => {
      assert.equal(id, './tomatoApi');
      return { getReaderChapter: async (...args) => {
        calls.push(args);
        return { title: args[2], text: '线上章节正文。' };
      } };
    },
  });
  const controller = new AbortController();
  const chapters = [{ id: 'web~chapter-1', title: '第一章' }, { id: 'web~chapter-2', title: '第二章' }];
  const reader = loaded.exports.createOnlineReaderSession(
    { id: 'web~book', title: '测试书' }, chapters, controller.signal,
  );
  assert.deepEqual(JSON.parse(JSON.stringify(reader.chapters)), [{ title: '第一章' }, { title: '第二章' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(await reader.loadChapter(1))), { title: '第二章', text: '线上章节正文。' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'web~book');
  assert.equal(calls[0][1], 'web~chapter-2');
  assert.equal(calls[0][3], controller.signal);
  await assert.rejects(reader.loadChapter(2), /章节索引无效/);
});
