const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

test('a parser revision refetches old records and only caches a successful replacement', async () => {
  const h = cacheHarness({ overwrite: true });
  const cache = h.load();
  await cache.cachedReaderChapter('123', '456', '第一章', undefined,
    async () => ({ title: '旧标题', text: '旧正文' }));
  const before = [...h.files.values()];
  await assert.rejects(cache.cachedReaderChapter('123', '456', '第一章', undefined,
    async () => { throw new Error('wrong chapter'); }, 'checked-v1'), /wrong chapter/);
  assert.deepEqual([...h.files.values()], before);
  const corrected = await cache.cachedReaderChapter('123', '456', '第一章', undefined,
    async () => ({ title: '第一章', text: '正确正文' }), 'checked-v1');
  assert.equal(corrected.text, '正确正文');
  const restarted = await h.load().cachedReaderChapter('123', '456', '第一章', undefined,
    async () => { throw new Error('must use cache'); }, 'checked-v1');
  assert.equal(restarted.text, '正确正文');
});

function loadTypeScript(filePath, resolve = (id) => require(id)) {
  const code = ts.transpileModule(fs.readFileSync(filePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, require: resolve, Error, TypeError });
  return result.exports;
}

function cacheHarness(options = {}) {
  const files = new Map();
  const fail = { write: false, move: false };
  class File {
    constructor(...parts) { this.uri = parts.map((part) => part.uri ?? part).join('/'); }
    get name() { return this.uri.slice(this.uri.lastIndexOf('/') + 1); }
    get exists() { return files.has(this.uri); }
    create() { files.set(this.uri, ''); }
    write(value) { if (fail.write) throw Error('disk write denied'); files.set(this.uri, value); }
    async text() { if (options.failRead) throw Error('disk read denied'); return files.get(this.uri); }
    delete() { files.delete(this.uri); }
    moveSync(destination) {
      if (fail.move) throw Error('rename denied');
      if (files.has(destination.uri) && !options.overwrite) throw Error('destination exists');
      files.set(destination.uri, files.get(this.uri)); files.delete(this.uri); this.uri = destination.uri;
    }
  }
  class Directory { constructor(...parts) { this.uri = parts.map((part) => part.uri ?? part).join('/'); } create() {} }
  const load = () => {
    const filePath = path.join(__dirname, '../src/chapterCache.ts');
    return loadTypeScript(filePath, (id) => {
      if (id === 'expo-file-system') return { File, Directory, Paths: { document: 'documents' } };
      if (id === './sourceIdentity') return loadTypeScript(path.join(__dirname, '../src/sourceIdentity.ts'));
      return require(id);
    });
  };
  return { files, fail, load, loadSourceIdentity: () => loadTypeScript(path.join(__dirname, '../src/sourceIdentity.ts')) };
}

test('cache identity includes the book and canonical source IDs; survives module restart', async () => {
  const h = cacheHarness();
  const { sourceRef } = h.loadSourceIdentity();
  const bookA = sourceRef('tianyabooks', 'a'.repeat(180));
  const bookB = sourceRef('tianyabooks', 'b'.repeat(180));
  const chapterId = sourceRef('publicsource', 'same-chapter');
  let calls = 0;
  const fetch = async () => { calls += 1; return { title: `title ${calls}`, text: `正文 ${calls}` }; };
  const cache = h.load();
  assert.equal(JSON.stringify(await cache.cachedReaderChapter(bookA, chapterId, 'fallback', undefined, fetch)), JSON.stringify({ title: 'title 1', text: '正文 1' }));
  assert.equal(JSON.stringify(await cache.cachedReaderChapter(bookB, chapterId, 'fallback', undefined, fetch)), JSON.stringify({ title: 'title 2', text: '正文 2' }));
  assert.equal(JSON.stringify(await h.load().cachedReaderChapter(bookA, chapterId, 'fallback', undefined, fetch)), JSON.stringify({ title: 'title 1', text: '正文 1' }));
  assert.equal(calls, 2);
  const cacheFiles = [...h.files.keys()].filter((name) => name.endsWith('.json'));
  assert.equal(cacheFiles.length, 2);
  assert.ok(cacheFiles.every((name) => /^documents\/chapter-cache\/[a-f0-9-]+\.json$/.test(name)));
  assert.ok(cacheFiles.every((name) => !name.includes(bookA) && !name.includes(chapterId)));
  for (const name of cacheFiles) {
    const record = JSON.parse(h.files.get(name));
    assert.equal(record.version, 1);
    assert.ok(record.bookId === bookA || record.bookId === bookB);
    assert.equal(record.chapterId, chapterId);
  }
});

test('corrupt entries are removed and fetched again; storage read failures stay explicit', async () => {
  const h = cacheHarness();
  const cache = h.load();
  const bookId = '12345', chapterId = '67890';
  const expected = { title: '第一章', text: '完整正文' };
  await cache.cachedReaderChapter(bookId, chapterId, 'fallback', undefined, async () => expected);
  const cachePath = [...h.files.keys()].find((name) => name.endsWith('.json'));
  h.files.set(cachePath, '{broken');
  let calls = 0;
  assert.equal(JSON.stringify(await h.load().cachedReaderChapter(bookId, chapterId, 'fallback', undefined, async () => { calls += 1; return expected; })), JSON.stringify(expected));
  assert.equal(calls, 1);
  const readFailure = cacheHarness({ failRead: true });
  await readFailure.load().cachedReaderChapter(bookId, chapterId, 'fallback', undefined, async () => expected);
  await assert.rejects(readFailure.load().cachedReaderChapter(bookId, chapterId, 'fallback', undefined, async () => expected), /章节缓存读取失败.*disk read denied/);
});

test('cancel checks run before cache hits and after fetch; canceled or invalid text is never saved', async () => {
  const h = cacheHarness();
  let calls = 0;
  const cache = h.load();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(cache.cachedReaderChapter('1', '2', '标题', controller.signal, async () => { calls += 1; return { title: '章', text: '正文' }; }), /取消/);
  assert.equal(calls, 0);

  await assert.rejects(cache.cachedReaderChapter('1', '2', '标题', undefined, async () => ({ title: '章', text: '坏\ufffd正文' })), /无效字符/);
  await assert.rejects(cache.cachedReaderChapter('1', '3', '标题', undefined, async () => ({ title: '章', text: 'PUA\ue123正文' })), /无效字符/);
  await assert.rejects(cache.cachedReaderChapter('1', '6', '备用标题', undefined, async () => ({ title: '坏\ufffd标题', text: '正文' })), /章节标题包含无效字符/);
  await assert.rejects(cache.cachedReaderChapter('1', '7', '备用标题', undefined, async () => ({ title: '坏\ue123标题', text: '正文' })), /章节标题包含无效字符/);
  assert.equal(JSON.stringify(await cache.cachedReaderChapter('1', '8', '备用标题', undefined, async () => ({ title: '', text: '正文' }))), JSON.stringify({ title: '备用标题', text: '正文' }));
  await cache.cachedReaderChapter('1', '5', '标题', undefined, async () => ({ title: '章', text: '正文' }));
  await assert.rejects(cache.cachedReaderChapter('1', '5', '标题', controller.signal, async () => { calls += 1; return { title: '不应获取', text: '正文' }; }), /取消/);
  const duringFetch = new AbortController();
  await assert.rejects(cache.cachedReaderChapter('1', '4', '标题', duringFetch.signal, async () => {
    duringFetch.abort(); return { title: '章', text: '正文' };
  }), /取消/);
  assert.equal([...h.files.keys()].filter((name) => name.endsWith('.json')).length, 2);
});

test('network failures leave no cache JSON behind', async () => {
  const h = cacheHarness();
  const networkError = Error('network unavailable');
  await assert.rejects(h.load().cachedReaderChapter('901', '902', 'fallback', undefined, async () => { throw networkError; }),
    (error) => error === networkError);
  assert.equal([...h.files.keys()].filter((name) => name.endsWith('.json')).length, 0);
  assert.equal([...h.files.keys()].some((name) => name.endsWith('.tmp')), false);
});

test('write and atomic move errors preserve other valid records and report storage failures', async () => {
  const h = cacheHarness({ overwrite: true });
  const cache = h.load();
  const good = { title: '已缓存', text: '完整正文' };
  await cache.cachedReaderChapter('11', '22', 'fallback', undefined, async () => good);
  const existing = [...h.files.entries()].find(([name]) => name.endsWith('.json'));
  h.fail.write = true;
  await assert.rejects(cache.cachedReaderChapter('11', '23', 'fallback', undefined, async () => good), /章节缓存保存失败.*disk write denied/);
  h.fail.write = false;
  h.fail.move = true;
  await assert.rejects(cache.cachedReaderChapter('11', '24', 'fallback', undefined, async () => good), /章节缓存保存失败.*rename denied/);
  assert.equal(h.files.get(existing[0]), existing[1]);
  assert.equal(JSON.stringify(await h.load().cachedReaderChapter('11', '22', 'fallback', undefined, async () => { throw Error('cache miss'); })), JSON.stringify(good));
});

test('rejects unsafe IDs rather than placing remote identifiers in file paths', async () => {
  const cache = cacheHarness().load();
  await assert.rejects(cache.cachedReaderChapter('../book', '2', 'title', undefined, async () => ({ title: 'x', text: 'y' })), /ID 无效/);
  await assert.rejects(cache.cachedReaderChapter('site~YR', '2', 'title', undefined, async () => ({ title: 'x', text: 'y' })), /ID 无效/);
});
