const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const fflate = require('fflate');

function loadReader() {
  const sourcePath = path.join(__dirname, '../src/bookReader.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  let data = Buffer.alloc(0);
  let reads = [];
  const handle = {
    offset: 0,
    readBytes(length) {
      reads.push(length);
      const bytes = data.subarray(this.offset, this.offset + length);
      this.offset += bytes.length;
      return Uint8Array.from(bytes);
    },
    close() {},
  };
  class File {
    constructor(uri) { this.uri = uri; }
    get exists() { return true; }
    get size() { return data.length; }
    get lastModified() { return 1; }
    open() { return handle; }
    async text() { throw new Error('No cache'); }
  }
  class Directory { constructor() { throw new Error('Cache disabled in test'); } }
  const FileMode = { ReadOnly: 'r' };
  vm.runInNewContext(code, {
    exports: result.exports,
    module: result,
    require(id) {
      if (id === 'fflate') return fflate;
      if (id === 'expo-file-system') return { File, Directory, FileMode, Paths: { cache: 'cache' } };
      if (id === './txtMetadata') {
        const source = fs.readFileSync(path.join(__dirname, '../src/txtMetadata.ts'), 'utf8');
        const metadata = { exports: {} };
        const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
        vm.runInNewContext(code, { exports: metadata.exports, module: metadata, Uint8Array,
          require: (name) => name === 'expo-file-system' ? { FileMode } : require(name) });
        return metadata.exports;
      }
      if (id === './epub') return {};
      if (id === './libraryRepository') return {};
      return require(id);
    },
    Uint8Array,
    Uint32Array,
    Error,
    Math,
  });
  return {
    api: result.exports,
    setBytes(bytes) { data = Buffer.from(bytes); reads = []; },
    get reads() { return reads; },
  };
}

const book = { id: 'reader-test', title: 'Large.txt', uri: 'book://large', format: 'txt' };

test('ordinary large TXT opens lightly and streams bounded UTF-8-safe windows', async () => {
  const harness = loadReader();
  const source = ('普通文本😀内容，保留边界。\r\n第二行也有中文。\r\n').repeat(18000);
  const expected = source.replace(/\r\n?/g, '\n').trim();
  harness.setBytes(Buffer.from(source, 'utf8'));

  const reader = await harness.api.openBookReader(book);
  assert.equal(reader.chapters.length, 1);
  assert.equal(reader.chapters[0].title, 'Large');
  assert.ok(harness.reads.reduce((sum, count) => sum + count, 0) <= 256,
    'opening an unmarked TXT should inspect only its short header');

  const first = await reader.loadChapter(0);
  assert.ok(first.text.length > 0);
  assert.equal(first.textDone, false);
  assert.ok(first.nextTextOffset > 0 && first.nextTextOffset < Buffer.byteLength(source));
  assert.ok(harness.reads.every((count) => count <= 128 * 1024 + 16 * 1024),
    'a single read must be limited to one stream window plus lookahead');
  const resumed = await reader.loadChapter(0, first.nextTextOffset);
  assert.equal(resumed.startTextOffset, first.nextTextOffset);
  assert.equal(resumed.textDone, false);

  let text = first.text;
  let offset = first.nextTextOffset;
  let windows = 1;
  while (!first.textDone && offset < Buffer.byteLength(source)) {
    const window = await reader.loadNextTextWindow(0, offset);
    assert.ok(window.nextOffset > offset);
    assert.ok(Buffer.byteLength(window.text, 'utf8') <= 128 * 1024 + 16 * 1024);
    text += window.text;
    offset = window.nextOffset;
    windows += 1;
    if (window.done) break;
  }
  assert.ok(windows > 1);
  assert.equal(offset, Buffer.byteLength(source));
  assert.equal(text, expected);
});

test('exported marker TXT retains chapters and exact normalized chapter text', async () => {
  const harness = loadReader();
  const source = '=== TOMATO_BOOK_EXPORT_V1 ===\r\n\r\n'
    + '=== TOMATO_CHAPTER: 第一章 ===\r\n\r\n第一章正文😀\r\n第二行\r\n\r\n'
    + '=== TOMATO_CHAPTER: 第二章 ===\r\n\r\n第二章正文\r\n';
  harness.setBytes(Buffer.from(source, 'utf8'));

  const reader = await harness.api.openBookReader(book);
  assert.deepEqual(Array.from(reader.chapters, ({ title }) => title), ['第一章', '第二章']);
  assert.equal((await reader.loadChapter(0)).text, '第一章正文😀\n第二行');
  assert.equal((await reader.loadChapter(1)).text, '第二章正文');
});


test('export index shares bounded CR/UTF-8 markers without broadening its strict header rule', async () => {
  const harness = loadReader();
  const source = '\uFEFF=== TOMATO_BOOK_EXPORT_V1 ===\r'
    + '=== TOMATO_CHAPTER: 第一章😀 ===\r正文'
    + '很长的正文😀'.repeat(100000)
    + '\r=== TOMATO_CHAPTER: 第二章 ===\r末章';
  harness.setBytes(Buffer.from(source));
  const reader = await harness.api.openBookReader(book);
  assert.deepEqual(Array.from(reader.chapters, ({ title }) => title), ['第一章😀', '第二章']);
  assert.ok(harness.reads.every((length) => length <= 256 * 1024));
  assert.equal((await reader.loadChapter(1)).text, '末章');
  harness.setBytes(Buffer.from(' \n' + source));
  const ordinary = await harness.api.openBookReader(book);
  assert.equal(ordinary.chapters.length, 1);
  assert.ok(ordinary.loadNextTextWindow, 'reader header remains strict even when update accepts trimStart');
});

test('empty export chapters are rejected rather than shifting saved chapter indexes', async () => {
  for (const body of ['', ' \t\u3000\uFEFF\r\n']) {
    const harness = loadReader();
    harness.setBytes(Buffer.from('=== TOMATO_BOOK_EXPORT_V1 ===\n'
      + '=== TOMATO_CHAPTER: 空章 ===\n' + body
      + '\n=== TOMATO_CHAPTER: 后章 ===\n正文'));
    await assert.rejects(harness.api.openBookReader(book), /章节为空/);
  }
});
