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

test('browser chapter entry opens the validated current chapter without resuming another chapter', () => {
  const networkImport = fs.readFileSync(path.join(__dirname, '../src/NetworkImportScreen.tsx'), 'utf8');
  const flow = networkImport.slice(networkImport.indexOf('const chooseWebResource ='), networkImport.indexOf('const startOnlineReading ='));
  assert.match(flow, /inspectWebResource\(page, signal\)/);
  assert.match(flow, /chapterIndex: entry\.chapterIndex, scrollY: 0/);
  assert.match(flow, /initialChapter: entry\.initialChapter/);
  assert.doesNotMatch(flow, /loadProgress\(/);
});

test('online reader maps a checked remote catalog into the shared reader session', async () => {
  const calls = [];
  const loaded = { exports: {} };
  vm.runInNewContext(code, {
    exports: loaded.exports,
    module: loaded,
    Error,
    require: (id) => {
      if (id === './libraryRepository') return {};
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

test('a shelved online book restores its saved chapter and scroll without a local file reader', async () => {
  const loaded = { exports: {} }, calls = [];
  const signal = new AbortController().signal;
  vm.runInNewContext(code, { exports: loaded.exports, module: loaded, Error, Date,
    require: (id) => id === './libraryRepository' ? { loadProgress: async (id) => {
      calls.push(['progress', id]); return { chapterIndex: 1, scrollY: 640, textOffset: 0 };
    } } : {
      getBookCatalog: async (id, received) => {
        assert.equal(received, signal); calls.push(['catalog', id]);
        return { title: '来源原标题', chapters: [{ id: 'c1', title: '第一章' }, { id: 'c2', title: '第二章' }] };
      },
      getReaderChapter: async (id, chapter, title, received) => {
        assert.equal(received, signal); calls.push(['chapter', id, chapter]); return { title, text: '已保存进度所在章节正文' };
      },
    } });
  assert.equal(typeof loaded.exports.openOnlineShelfBook, 'function');
  const book = { id: 'web~book', officialBookId: 'web~book', readingMode: 'online', title: '自定义书名' };
  const opened = await loaded.exports.openOnlineShelfBook(book, signal);
  assert.deepEqual({ ...opened.initialProgress }, { chapterIndex: 1, scrollY: 640, textOffset: 0 });
  assert.equal(opened.initialChapter.title, '第二章');
  assert.equal(opened.reader.title, '自定义书名');
  assert.deepEqual(calls, [['catalog', book.id], ['progress', book.id], ['chapter', book.id, 'c2']]);
});
