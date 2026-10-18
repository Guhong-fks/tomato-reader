const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { test } = require('node:test');

function loadMetadata() {
  const result = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/txtMetadata.ts'), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports: result.exports, module: result, Uint8Array, Error,
    require: (id) => id === 'expo-file-system' ? { FileMode: { ReadOnly: 'r' } } : require(id) });
  return result.exports;
}

// Wiring guard supplements runtime bounded-I/O tests, without emulating React.
test('App update check uses file metadata, never full bytes or body parsing', () => {
  const source = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
  const check = source.slice(source.indexOf('const checkBookUpdates ='), source.indexOf('const pauseBookUpdate ='));
  assert.doesNotMatch(check, /\.bytes\(|importBookContent|strFromU8/);
  assert.match(check, /scanTxtMetadata\(file,\s*\{\s*collectTitles:\s*downloadedIds\.length === 0\s*\}\)/);
  assert.match(check, /chapterCount: localContent\.chapterCount/);
});

test('reader and download share the bounded chapter scanner', () => {
  for (const name of ['bookReader', 'tomatoDownload']) {
    const source = fs.readFileSync(path.join(__dirname, '../src', name + '.ts'), 'utf8');
    assert.match(source, /import .*createTxtMarkerScanner.* from '.\/txtMetadata'/);
    assert.doesNotMatch(source, /function (?:scanChapterMarkers|createMarkerCounter)\(/);
  }
});

function fileFor(text, { maxChunk = Infinity, truncateAt = Infinity } = {}) {
  const bytes = Buffer.from(text);
  const reads = [];
  let closes = 0;
  return {
    size: bytes.length, reads, get closes() { return closes; },
    bytes() { throw Error('Full bytes forbidden'); }, text() { throw Error('Full text forbidden'); },
    open() {
      return { offset: 0, readBytes(length) {
        reads.push(length);
        const end = Math.min(this.offset + length, this.offset + maxChunk, truncateAt);
        const result = Uint8Array.from(bytes.subarray(this.offset, Math.max(this.offset, end)));
        this.offset += result.length;
        return result;
      }, close() { closes += 1; } };
    },
  };
}

const header = '=== TOMATO_BOOK_EXPORT_V1 ===';
const marker = (title) => `=== TOMATO_CHAPTER: ${title} ===`;

test('large metadata scan reads bounded chunks and optionally retains titles only', () => {
  const { scanTxtMetadata } = loadMetadata();
  const source = `\uFEFF${header}\r\n${marker('第十章😀')}\r\n` + '正文😀'.repeat(300000)
    + `\r\n${marker('第十一章')}\r\n结尾`;
  for (const collectTitles of [false, true]) {
    const file = fileFor(source);
    const result = scanTxtMetadata(file, { collectTitles });
    assert.equal(result.chapterCount, 2);
    assert.deepEqual(Array.from(result.chapters, (chapter) => Object.keys(chapter)), collectTitles ? [['title'], ['title']] : []);
    assert.deepEqual(Array.from(result.chapters, (chapter) => chapter.title), collectTitles ? ['第十章😀', '第十一章'] : []);
    assert.ok(file.reads.every((length) => length <= 256 * 1024));
    assert.ok(file.reads.length > 2);
    assert.equal(file.closes, 1);
  }
});

test('update metadata preserves trimStart header acceptance across bounded probes', () => {
  const { scanTxtMetadata } = loadMetadata();
  const file = fileFor('\uFEFF' + ' \u3000\r\n'.repeat(400) + header + `\r${marker('章')}\r正文`, { maxChunk: 7 });
  assert.equal(scanTxtMetadata(file, { collectTitles: true }).chapterCount, 1);
  assert.equal(file.closes, 1);
});

test('marker scanner preserves byte spans through every UTF-8, CRLF and bare-CR split', () => {
  const { createTxtMarkerScanner } = loadMetadata();
  const source = `\uFEFF${header}\r\n${marker('章😀一')}\r\n\r\n正文😀\r第二行\r\n${marker('章二')}\r尾部`;
  const bytes = Buffer.from(source);
  for (let split = 0; split <= bytes.length; split += 1) {
    const spans = [];
    const scanner = createTxtMarkerScanner((span) => spans.push(span));
    scanner.push(bytes.subarray(0, split)); scanner.push(bytes.subarray(split));
    assert.equal(scanner.finish(), 2, `split ${split}`);
    assert.equal(scanner.finish(), 2, 'finish must not emit the last chapter twice');
    assert.equal(spans.length, 2);
    assert.deepEqual(Array.from(spans, (span) => span.title), ['章😀一', '章二']);
    assert.equal(bytes.subarray(spans[0].bodyStart, spans[0].end).toString(), '\r\n正文😀\r第二行\r\n');
    assert.equal(bytes.subarray(spans[1].bodyStart, spans[1].end).toString(), '尾部');
    assert.ok(spans.every((span) => span.hasBody));
  }
});

test('marker-only counting remains distinct from nonempty-body metadata validation', () => {
  const { createTxtMarkerScanner, scanTxtMetadata } = loadMetadata();
  for (const body of ['', '\r\n \t\u3000\uFEFF\u00a0']) {
    const source = `${header}\n${marker('空章节')}\r\n${body}`;
    const scanner = createTxtMarkerScanner();
    for (const byte of Buffer.from(source)) scanner.push(Uint8Array.of(byte));
    assert.equal(scanner.finish(), 1);
    const file = fileFor(source, { maxChunk: 1 });
    assert.throws(() => scanTxtMetadata(file, { collectTitles: false }), /章节为空/);
    assert.equal(file.closes, 1);
  }
});

test('scanner ignores overlong body/marker candidates, blank titles, and non-line markers', () => {
  const { createTxtMarkerScanner } = loadMetadata();
  const exact = 'x'.repeat(8192 - Buffer.byteLength(marker('')));
  const source = '正文'.repeat(300000) + '\n' + marker(exact) + '\n正文\n'
    + marker(exact + 'x') + '\n' + marker('  ') + '\n前缀' + marker('不分章')
    + '\n' + marker('最后章');
  const spans = [];
  const scanner = createTxtMarkerScanner((span) => spans.push(span));
  const bytes = Buffer.from(source);
  for (let index = 0; index < bytes.length; index += 97) scanner.push(bytes.subarray(index, index + 97));
  assert.equal(scanner.finish(), 2);
  assert.deepEqual(Array.from(spans, (span) => span.title), [exact, '最后章']);
  assert.equal(spans[1].hasBody, false);
});

test('metadata refuses ordinary, markerless, empty and truncated files and closes handles', () => {
  const { scanTxtMetadata } = loadMetadata();
  for (const source of ['', '普通TXT正文', header + '\n正文']) {
    const file = fileFor(source);
    assert.throws(() => scanTxtMetadata(file, { collectTitles: false }), /为空|不是|没有可阅读/);
    assert.equal(file.closes, 1);
  }
  const file = fileFor(`${header}\n${marker('章')}\n正文`, { truncateAt: 30 });
  assert.throws(() => scanTxtMetadata(file, { collectTitles: true }), /读取不完整/);
  assert.equal(file.closes, 1);
});

test('marker byte ceiling retains the historical CR byte accounting', () => {
  const { createTxtMarkerScanner } = loadMetadata();
  const markerBytes = Buffer.byteLength(marker(''));
  for (const [ending, length, expected] of [['\n', 8192, 1], ['\n', 8193, 0], ['\r\n', 8191, 1], ['\r\n', 8192, 0]]) {
    const scanner = createTxtMarkerScanner();
    scanner.push(Buffer.from(marker('x'.repeat(length - markerBytes)) + ending));
    assert.equal(scanner.finish(), expected, `${length} bytes plus ${JSON.stringify(ending)}`);
  }
});

test('legacy title matching stays monotonic, title-only and range-safe', () => {
  const app = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
  const tail = app.slice(app.indexOf('function normalizeBookTitle('));
  const code = ts.transpileModule(tail + '\nexports.match = matchDownloadedTomatoChapters;', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const api = { exports: {} };
  vm.runInNewContext(code, { exports: api.exports });
  const remote = ['前章', '第 １０ 章', '重复标题', '重复标题', '第十一章'].map((title, index) => ({ title, id: `id-${index}` }));
  const matched = api.exports.match([{ title: '第10章' }, { title: '重复标题' }, { title: '重复标题' }], remote);
  assert.deepEqual(Array.from(matched, ({ id, order }) => [id, order]), [['id-1', 1], ['id-2', 2], ['id-3', 3]]);
  assert.equal(api.exports.match([{ title: '第十一章' }, { title: '第10章' }], remote), null);
});

test('actual App update coordinator validates large files and forwards file count for saved IDs and legacy titles', async () => {
  const { scanTxtMetadata } = loadMetadata();
  const app = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
  const action = app.slice(app.indexOf('const checkBookUpdates ='), app.indexOf('const pauseBookUpdate ='));
  const helpers = app.slice(app.indexOf('function normalizeBookTitle('));
  const code = ts.transpileModule(action + '\n' + helpers + '\nexports.check = checkBookUpdates;', {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  for (const legacy of [false, true]) {
    const file = fileFor(`${header}\n${marker('第十章')}\n` + '正文😀'.repeat(100000)
      + `\n${marker('第十一章')}\n末章`);
    file.exists = true;
    const calls = [], alerts = [], scanOptions = [], mappings = [];
    const api = { exports: {} };
    const directory = ['前章', '第十章', '第十一章', '新章'].map((title, index) => ({ title, id: `id-${index}` }));
    const noop = () => {};
    vm.runInNewContext(code, { exports: api.exports, AbortController,
      updatingBookId: '', deletingBookId: '', downloadTasks: [], updatePauseRequested: { current: false },
      setUpdatePausePending: noop, setUpdatingBookId: noop, setBookUpdateProgress: noop,
      Alert: { alert: (...args) => alerts.push(args) }, File: function () { return file; },
      getBookChapters: async () => directory,
      loadTomatoChapterIds: async () => legacy ? [] : ['id-1', 'id-2'],
      scanTxtMetadata: (file, options) => { scanOptions.push(options.collectTitles); return scanTxtMetadata(file, options); },
      saveTomatoBookSource: async (_id, _source, chapters) => mappings.push(chapters),
      chaptersAfterSaved: (chapters, ids) => chapters.slice(chapters.findIndex(({ id }) => id === ids.at(-1)) + 1),
      appendTomatoChapters: async (book, chapters) => { calls.push({ book, chapters }); return { count: chapters.length, paused: false }; },
      refresh: async () => {}, message: (error) => error.message,
    });
    await api.exports.check({ id: 'local', format: 'txt', officialBookId: 'native~source', title: '已改名', sourceTitle: '原名', uri: 'local://book', chapterCount: 999 });
    assert.equal(calls.length, 1, JSON.stringify(alerts));
    assert.equal(calls[0].book.chapterCount, 2, 'must use validated file count, not SQLite count');
    assert.deepEqual(calls[0].chapters.map(({ id }) => id), ['id-3']);
    assert.deepEqual(scanOptions, [legacy]);
    assert.equal(mappings.length, legacy ? 1 : 0);
    if (legacy) assert.deepEqual(Array.from(mappings[0], ({ id, order }) => [id, order]), [['id-1', 1], ['id-2', 2]]);
    assert.ok(file.reads.every((length) => length <= 256 * 1024));
  }
});

module.exports = { loadMetadata };
