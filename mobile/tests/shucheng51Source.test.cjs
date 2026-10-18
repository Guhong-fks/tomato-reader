const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function modules(overrides = {}, globals = {}) {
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
      require: (id) => {
        if (Object.prototype.hasOwnProperty.call(overrides, id)) return overrides[id];
        return id.startsWith('./') ? load(id.slice(2)) : require(id);
      },
      URL,
      AbortController,
      setTimeout,
      clearTimeout,
      Uint8Array,
      Map,
      Set,
      Date,
      Math,
      JSON,
      TypeError,
      Error,
      ...globals,
    });
    return result.exports;
  };
  return load;
}

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'shucheng51', name), 'utf8');
const searchHtml = fixture('search.html');
const bookHtml = fixture('book.html');
const chapterHtml = fixture('chapter.html');

const ref = (raw) => `shucheng51~${Buffer.from(raw).toString('base64url')}`;
const BOOK = ref('kehuan_taitanwurensheng');
const FIRST_CHAPTER = ref('kehuan_taitanwurensheng_342812');
const LAST_CHAPTER = ref('kehuan_taitanwurensheng_342991');

function sourceApi(nativeRequestText, overrides = {}) {
  const load = modules({ './nativeHttp': { nativeRequestText }, ...overrides });
  return { api: load('nativeSources'), source: load('shucheng51Source') };
}

test('51shucheng search parses real page and keeps source-bound identities', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://www.51shucheng.net/search?q=%E6%B3%B0%E5%9D%A6') return searchHtml;
    throw Error(`unexpected request: ${url}`);
  });
  const results = await api.nativeSearchBooks('泰坦', 'shucheng51');
  assert.equal(results.length, 1);
  assert.equal(results[0].title, '泰坦无人声');
  assert.equal(results[0].sourceId, 'shucheng51');
  assert.equal(results[0].sourceName, '无忧书城（51书城）');
  assert.equal(results[0].id, BOOK);
  assert.ok(results[0].description.includes('硬科幻'));
  assert.equal(requests.length, 1);
});

test('51shucheng catalog parses real TOC with membership-checked chapter identities', async () => {
  const { api } = sourceApi(async (url) => {
    if (url === 'https://www.51shucheng.net/kehuan/taitanwurensheng') return bookHtml;
    throw Error(`unexpected request: ${url}`);
  });
  const catalog = await api.nativeBookCatalog(BOOK);
  assert.equal(catalog.title, '泰坦无人声');
  assert.equal(catalog.author, '天瑞说符');
  assert.equal(catalog.sourceId, 'shucheng51');
  assert.equal(catalog.chapters.length, 180);
  assert.equal(catalog.chapters[0].id, FIRST_CHAPTER);
  assert.equal(catalog.chapters[0].title, '第1章 卡西尼站');
  assert.equal(catalog.chapters[179].id, LAST_CHAPTER);
});

test('51shucheng first chapter is parsed from the real page and rejects foreign titles', async () => {
  const { api, source } = sourceApi(async (url) => {
    if (url === 'https://www.51shucheng.net/kehuan/taitanwurensheng') return bookHtml;
    if (url === 'https://www.51shucheng.net/kehuan/taitanwurensheng/342812.html') return chapterHtml;
    throw Error(`unexpected request: ${url}`);
  });
  const chapter = await api.nativeReaderChapter(BOOK, FIRST_CHAPTER, '第1章 卡西尼站');
  assert.equal(chapter.title, '第1章 卡西尼站');
  assert.ok(chapter.text.length > 500);
  assert.ok(chapter.text.startsWith('2101年1月29日。'));
  assert.ok(!chapter.text.includes('adsbygoogle'));
  assert.throws(() => source.parseShucheng51Chapter(chapterHtml, 'kehuan_taitanwurensheng', '342812', '别的标题'),
    /正文标题与目录不一致/);
});

test('51shucheng URL resolution accepts book links and falls back to the generic web source otherwise', async () => {
  const { api } = sourceApi(async () => { throw Error('no network expected'); });
  assert.equal(api.nativeResolveBook('https://www.51shucheng.net/kehuan/taitanwurensheng').id, BOOK);
  assert.equal(api.nativeResolveBook('https://www.51shucheng.net/lishi/qinershibixusi').id,
    ref('lishi_qinershibixusi'));
  // Chapter pages, zh-tw mirrors and foreign hosts keep the legacy generic web fallback.
  assert.equal(api.nativeResolveBook('https://www.51shucheng.net/kehuan/taitanwurensheng/342812.html').sourceId, 'web');
  assert.equal(api.nativeResolveBook('https://www.51shucheng.net/zh-tw/kehuan/taitanwurensheng').sourceId, 'web');
  assert.equal(api.nativeResolveBook('https://www.example.com/kehuan/taitanwurensheng').sourceId, 'web');
});

test('51shucheng catalog refuses foreign chapter links and missing structure', () => {
  const { source } = sourceApi(async () => { throw Error('no network expected'); });
  const foreign = bookHtml.split('https://www.51shucheng.net/kehuan/taitanwurensheng/342812.html')
    .join('https://www.51shucheng.net/lishi/otherbook/342812.html');
  assert.throws(() => source.parseShucheng51Catalog('kehuan_taitanwurensheng', foreign), /无效章节链接/);
  assert.throws(() => source.parseShucheng51Catalog('kehuan_taitanwurensheng', '<html><body>无目录</body></html>'),
    /目录结构无效|书名或作者无效/);
});
