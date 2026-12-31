const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadBookReader() {
  const sourcePath = path.join(__dirname, '../src/bookReader.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, {
    exports: result.exports,
    module: result,
    require(id) {
      if (id === 'expo-file-system') return { Directory: class {}, File: class {}, FileMode: {}, Paths: {} };
      if (id === 'fflate') return { strFromU8: () => '' };
      if (id === './txtMetadata') return { createTxtMarkerScanner: () => ({}), TXT_EXPORT_HEADER: '', TXT_SCAN_CHUNK_BYTES: 1024 };
      if (id === './bookFileLock') return { withBookFileRead: async (_id, fn) => fn(), withBookFileCommit: async (_id, fn) => fn() };
      if (id === './epub') return {};
      return require(id);
    },
    Error, Math, Number, String, Promise, setTimeout,
  });
  return result.exports;
}

test('searchBookChapters scans regular and streaming chapters, respects maxHits and AbortSignal', async () => {
  const { searchBookChapters } = loadBookReader();
  const session = {
    title: '长篇测试',
    chapters: [{ title: '第一章' }, { title: '第二章' }],
    async loadChapter(index) {
      if (index === 0) {
        return {
          title: '第一章',
          text: '少年在山谷中发现了神秘剑谱。',
          startTextOffset: 0,
          nextTextOffset: 100,
          textDone: false,
        };
      }
      return {
        title: '第二章',
        text: '神秘力量再次苏醒，照亮夜空。',
        startTextOffset: 0,
        textDone: true,
      };
    },
    async loadNextTextWindow(_index, offset) {
      return {
        text: '第二段里也提到了神秘二字。',
        startOffset: offset,
        textOffset: offset,
        crlfOffsets: [],
        nextOffset: offset + 50,
        done: true,
      };
    },
  };

  const progressCalls = [];
  const hits = await searchBookChapters(session, '神秘', {
    onProgress: (checked, total) => progressCalls.push([checked, total]),
  });
  assert.equal(hits.length, 3);
  assert.equal(hits[0].chapterIndex, 0);
  assert.equal(hits[1].textOffset, 100);
  assert.equal(hits[2].chapterIndex, 1);
  assert.deepEqual(progressCalls, [[1, 2], [2, 2]]);

  const capped = await searchBookChapters(session, '神秘', { maxHits: 2 });
  assert.equal(capped.length, 2);

  const controller = new AbortController();
  controller.abort();
  const cancelled = await searchBookChapters(session, '神秘', { signal: controller.signal });
  assert.equal(cancelled.length, 0);
});
