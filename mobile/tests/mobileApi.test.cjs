const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadApi(native, cacheReader = async (_book, _chapter, _title, _signal, fetchChapter) => fetchChapter()) {
  const cache = new Map();
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const result = { exports: {} };
    cache.set(name, result);
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', `${name}.ts`), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, {
      exports: result.exports,
      module: result,
      require: (id) => id === './nativeSources' ? native
        : id === './chapterCache' ? { cachedReaderChapter: cacheReader }
          : id.startsWith('./') ? load(id.slice(2)) : require(id),
      URL,
      AbortController,
      Map,
      Set,
      Error,
    });
    return result.exports;
  };
  return load('tomatoApi');
}

const sources = [
  { id: 'biquge5', name: '笔趣阁', searchable: true },
];

test('web completeness checks invalidate old partial chapter caches without changing native caches', async () => {
  const revisions = [];
  const api = loadApi({}, async (...args) => { revisions.push(args[5]); return { title: '标题', text: '正文' }; });
  await api.getReaderChapter('web~Ym9vaw', 'web~Y2hhcHRlcg', '标题');
  await api.getReaderChapter('alpha~MTAw', 'alpha~MTE', '标题');
  assert.equal(revisions[0], 'web-complete-body-v2');
  assert.equal(revisions[1], undefined);
});

test('mobile API exposes only native sources and resolves native book links', async () => {
  const api = loadApi({ nativeSourceList: sources, nativeResolveBook: (url) => ({ id: '42', title: url, author: '', description: '', coverUrl: '' }) });
  const listed = await api.getDownloadSources();
  assert.deepEqual(JSON.parse(JSON.stringify(listed)), sources);
  listed.pop();
  assert.equal((await api.getDownloadSources()).length, 1);
  assert.equal((await api.resolveBookLink('https://example.test/book/42')).id, '42');
});

test('mobile search keeps relevant ordering, source identity and warning callback while forwarding cancellation', async () => {
  let warning = '';
  let progress;
  const signal = new AbortController().signal;
  const api = loadApi({ nativeSourceList: sources, nativeSearchBooks: async (_keyword, source, onWarnings, receivedSignal, onUpdate) => {
    assert.equal(source, 'all');
    assert.equal(receivedSignal, signal);
    onWarnings('一个来源暂不可用');
    const books = [
      { id: 'biquge5~MTAw', title: '测试小说外传', author: '', description: '', coverUrl: '', sourceId: 'biquge5' },
      { id: '50', title: '完全不同', author: '', description: '', coverUrl: '' },
      { id: 'ixdzs8~MTAx', title: '测试小说', author: '作者', description: '', coverUrl: '', sourceId: 'ixdzs8' },
    ];
    onUpdate(books, [{ id: 'biquge5', name: '笔趣阁', state: 'success', count: 2 }]);
    return books;
  } });
  const books = await api.searchBooks('测试小说', 'all', (message) => { warning = message; }, signal,
    (items, statuses) => { progress = { ids: items.map(({ id }) => id), statuses }; });
  assert.deepEqual(books.map(({ id }) => id), ['ixdzs8~MTAx', 'biquge5~MTAw']);
  assert.deepEqual(progress.ids, ['ixdzs8~MTAx', 'biquge5~MTAw']);
  assert.equal(progress.statuses[0].state, 'success');
  assert.equal(books[0].sourceId, 'ixdzs8');
  assert.equal(warning, '一个来源暂不可用');
});

test('mobile API validates composite IDs and delegates catalog and chapter reads natively', async () => {
  const calls = [];
  const catalogCalls = [];
  const api = loadApi({
    nativeSourceList: sources,
    nativeBookCatalog: async (...args) => {
      catalogCalls.push(args);
      const [bookId] = args;
      return { title: '测试书', chapters: [{ id: `${bookId.split('~')[0]}~MTE`, title: '第一章' }] };
    },
    nativeReaderChapter: async (...args) => { calls.push(args); return { title: args[2], text: '正文' }; },
  });
  assert.equal(api.bookIdFromInput, undefined);
  assert.equal(api.validRemoteId('123456789012345678901234567890'), true);
  assert.equal(api.validRemoteId('alpha~MTAw'), true);
  assert.equal(api.validRemoteId('bad id'), false);
  await assert.rejects(api.getBookCatalog('bad id'), /小说 ID 无效/);
  const signal = new AbortController().signal;
  const catalog = await api.getBookCatalog('alpha~MTAw', signal);
  assert.equal(catalog.chapters[0].id, 'alpha~MTE');
  assert.equal(catalogCalls[0][1], signal);
  await api.getBookChapters('alpha~MTAw', signal);
  assert.equal(catalogCalls[1][1], signal);
  const chapter = await api.getReaderChapter('alpha~MTAw', 'alpha~MTE', '第一章', signal);
  assert.equal(chapter.text, '正文');
  assert.equal(calls[0][3], signal);
});
