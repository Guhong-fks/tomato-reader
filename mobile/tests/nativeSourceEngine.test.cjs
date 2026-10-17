const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadEngine(request = async () => 'response') {
  const cache = new Map();
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const module = { exports: {} };
    cache.set(name, module);
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', `${name}.ts`), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, {
      module, exports: module.exports, URL, Error, TypeError, Map, Set, RegExp,
      require: (id) => id === './nativeHttp' ? { nativeRequestText: request } : load(id.slice(2)),
    });
    return module.exports;
  };
  return load('nativeSourceEngine');
}

const rule = {
  id: 'example',
  name: '示例书源',
  origin: 'https://books.example',
  hosts: ['books.example', 'www.books.example'],
  bookIdPattern: /^[0-9]+$/,
  bookPathPattern: /^\/book\/([0-9]+)\/$/,
  bookPath: (raw) => `/book/${raw}/`,
  invalidBookIdMessage: '示例书源书籍 ID 无效',
};

test('site engine applies one host policy and builds validated canonical book URLs', () => {
  const { createSiteEngine } = loadEngine();
  const site = createSiteEngine(rule);
  assert.equal(site.bookIdFromUrl('https://www.books.example/book/12/'), '12');
  assert.equal(site.bookUrl('12'), 'https://books.example/book/12/');
  for (const url of [
    'https://evil.example/book/12/',
    'https://books.example.evil.example/book/12/',
    'https://user@books.example/book/12/',
    'https://books.example:444/book/12/',
    'https://books.example/book/12/?x=1',
    'https://books.example/book/12/#chapter',
  ]) assert.equal(site.bookIdFromUrl(url), undefined);
  assert.throws(() => site.bookUrl('../12'), /ID 无效/);
});

test('site request checks cancellation before and after the shared network call', async () => {
  let calls = 0;
  const { createSiteEngine } = loadEngine(async () => { calls += 1; return 'html'; });
  const site = createSiteEngine(rule);
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  await assert.rejects(site.requestText('https://books.example/', alreadyAborted.signal), /请求已取消/);
  assert.equal(calls, 0);

  const duringRequest = new AbortController();
  const cancelled = loadEngine(async () => { duringRequest.abort(); return 'html'; }).createSiteEngine(rule);
  await assert.rejects(cancelled.requestText('https://books.example/', duringRequest.signal), /请求已取消/);
});

test('source engine dispatches registered operations and rejects unknown or missing capabilities', async () => {
  const { createNativeSourceEngine } = loadEngine();
  const engine = createNativeSourceEngine([
    {
      ...rule,
      search: async (keyword) => [{ title: keyword }],
      catalog: async (raw) => ({ title: raw }),
    },
  ]);
  assert.deepEqual(engine.sourceList.map(({ id, name }) => ({ id, name })), [{ id: 'example', name: '示例书源' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(engine.resolveBook('https://www.books.example/book/12/'))), {
    site: 'example', raw: '12', resourceUrl: 'https://books.example/book/12/',
  });
  assert.deepEqual(JSON.parse(JSON.stringify(await engine.search('example', 'keyword'))), [{ title: 'keyword' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(await engine.catalog('example', '12'))), { title: '12' });
  await assert.rejects(engine.chapter('example', '12', '1', 'title'), /不支持/);
  await assert.rejects(engine.search('unknown', 'keyword'), /不支持/);
});
