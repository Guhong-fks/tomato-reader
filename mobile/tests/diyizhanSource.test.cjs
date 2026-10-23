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

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'diyizhan', name), 'utf8');
const searchHtml = fixture('search.html');
const indexHtml = fixture('index.html');
const indexPage2Html = fixture('index-page2.html');
const chapterHtml = fixture('chapter.html');
const chapterPage2Html = fixture('chapter-page2.html');

const ref = (raw) => `diyizhan~${Buffer.from(raw).toString('base64url')}`;
const BOOK = ref('1900');
const FIRST_CHAPTER = ref('1900_134481');
const LAST_CHAPTER = ref('1900_442428');

function sourceApi(nativeRequestText, overrides = {}) {
  const load = modules({ './nativeHttp': { nativeRequestText }, ...overrides });
  return { api: load('nativeSources'), source: load('diyizhanSource') };
}

test('diyizhan search parses real page and keeps source-bound identities', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://www.diyizhan.org/search/?searchkey=%E6%96%97%E7%BD%97') return searchHtml;
    throw Error(`unexpected request: ${url}`);
  });
  const results = await api.nativeSearchBooks('斗罗', 'diyizhan');
  assert.equal(results.length, 23);
  const book = results.find((item) => item.title === '斗罗猎杀');
  assert.ok(book);
  assert.equal(book.sourceId, 'diyizhan');
  assert.equal(book.sourceName, '第一站');
  assert.equal(book.id, ref('1483'));
  assert.equal(book.author, '必杀江南老狗');
  assert.equal(book.resourceUrl, 'https://www.diyizhan.org/book/1483.html');
  assert.ok(results.every((item) => item.sourceId === 'diyizhan'));
  assert.equal(requests.length, 1);
});

test('diyizhan resolves book links before any network request', async () => {
  const { api } = sourceApi(async () => { throw Error('unexpected request'); });
  const book = api.nativeResolveBook('https://www.diyizhan.org/book/1900.html');
  assert.equal(book.sourceId, 'diyizhan');
  assert.equal(book.id, BOOK);
  assert.equal(book.resourceUrl, 'https://www.diyizhan.org/book/1900.html');
  // Chapter URLs and foreign hosts fall through to the generic web source instead of diyizhan.
  assert.equal(api.nativeResolveBook('https://www.diyizhan.org/book/1900/134481.html').sourceId, 'web');
  assert.equal(api.nativeResolveBook('https://example.com/book/1900.html').sourceId, 'web');
});

test('diyizhan catalog follows index pagination and keeps membership-checked identities', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://www.diyizhan.org/index/1900/') return indexHtml;
    if (url === 'https://www.diyizhan.org/index/1900/2/') return indexPage2Html;
    throw Error(`unexpected request: ${url}`);
  });
  const catalog = await api.nativeBookCatalog(BOOK);
  assert.equal(catalog.title, '除魔卫道怎么成了除膜慰道？');
  assert.equal(catalog.author, '乐福不受');
  assert.equal(catalog.sourceId, 'diyizhan');
  assert.equal(catalog.chapters.length, 64);
  assert.equal(catalog.chapters[0].id, FIRST_CHAPTER);
  assert.equal(catalog.chapters[0].title, '第1章 寡妇尝淫欲，妖狐盗元阳');
  assert.equal(catalog.chapters.at(-1).id, LAST_CHAPTER);
  assert.equal(catalog.chapters.at(-1).title, '第55章 成佛：魔佛');
  assert.deepEqual([...new Set(catalog.chapters.map((item) => item.id))].length, 64);
  assert.ok(requests.includes('https://www.diyizhan.org/index/1900/'));
  assert.ok(requests.includes('https://www.diyizhan.org/index/1900/2/'));
});

test('diyizhan chapter merges same-chapter pages into one complete chapter', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://www.diyizhan.org/index/1900/') return indexHtml;
    if (url === 'https://www.diyizhan.org/index/1900/2/') return indexPage2Html;
    if (url === 'https://www.diyizhan.org/book/1900/134481.html') return chapterHtml;
    if (url === 'https://www.diyizhan.org/book/1900/134481_2.html') return chapterPage2Html;
    throw Error(`unexpected request: ${url}`);
  });
  const result = await api.nativeReaderChapter(BOOK, FIRST_CHAPTER, '调用者提供的错误标题');
  assert.equal(result.title, '第1章 寡妇尝淫欲，妖狐盗元阳');
  assert.match(result.text, /华东区，H市/);
  assert.match(result.text, /就更别说生孩子了/);
  assert.ok(result.text.indexOf('华东区，H市') < result.text.indexOf('就更别说生孩子了'));
  assert.ok(requests.includes('https://www.diyizhan.org/book/1900/134481.html'));
  assert.ok(requests.includes('https://www.diyizhan.org/book/1900/134481_2.html'));
});

test('diyizhan chapter rejects foreign chapters and mismatched titles without extra fetches', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://www.diyizhan.org/index/1900/') return indexHtml;
    if (url === 'https://www.diyizhan.org/index/1900/2/') return indexPage2Html;
    if (url === 'https://www.diyizhan.org/book/1900/134481.html') {
      return chapterHtml.replace('第1章 寡妇尝淫欲，妖狐盗元阳</h1>', '被篡改的标题</h1>');
    }
    throw Error(`unexpected request: ${url}`);
  });
  await assert.rejects(api.nativeReaderChapter(BOOK, ref('1900_999999'), '外章'), /不属于此小说/);
  assert.ok(!requests.some((url) => url.includes('/book/')));
  await assert.rejects(api.nativeReaderChapter(BOOK, FIRST_CHAPTER, '备用'), /标题与目录不一致/);
});

test('diyizhan chapter stops on pagination loops instead of returning partial text', async () => {
  const { api } = sourceApi(async (url) => {
    if (url === 'https://www.diyizhan.org/index/1900/') return indexHtml;
    if (url === 'https://www.diyizhan.org/index/1900/2/') return indexPage2Html;
    if (url === 'https://www.diyizhan.org/book/1900/134481.html') return chapterHtml;
    if (url === 'https://www.diyizhan.org/book/1900/134481_2.html') {
      return chapterPage2Html.replace('href="/book/1900/134482.html"', 'href="/book/1900/134481_2.html"');
    }
    throw Error(`unexpected request: ${url}`);
  });
  await assert.rejects(api.nativeReaderChapter(BOOK, FIRST_CHAPTER, '备用'), /分页重复或过多/);
});

test('diyizhan follows labeled pager links and rejects conflicting or foreign pagers', () => {
  const { source } = sourceApi(async () => { throw Error('no network'); });
  const title = '第1章 寡妇尝淫欲，妖狐盗元阳';
  // A labeled 下一页 without #linkNext is still followed when it targets the same chapter.
  const noLinkNext = fixture('chapter.html').replace(' id="linkNext"', '');
  const followed = source.parseDiyizhanChapter(noLinkNext, '1900', '134481', title);
  assert.equal(followed.nextPageUrl, 'https://www.diyizhan.org/book/1900/134481_2.html');
  // A 下一页 label pointing at a foreign chapter cannot confirm a complete chapter.
  const foreign = fixture('chapter.html').replace('href="/book/1900/134481_2.html"', 'href="/book/1900/134482.html"');
  assert.throws(() => source.parseDiyizhanChapter(foreign, '1900', '134481', title), /分页/);
  // Conflicting pager targets are rejected.
  const conflicting = fixture('chapter.html').replace('134481_2.html', '134481_3.html')
    + '<a id="pagerExtra" href="/book/1900/134481_2.html">下一页</a>';
  assert.throws(() => source.parseDiyizhanChapter(conflicting, '1900', '134481', title), /分页/);
});
