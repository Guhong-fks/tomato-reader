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

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', 'washai', name), 'utf8');
const searchHtml = fixture('search.html');
const indexHtml = fixture('index.html');
const indexPage2Html = fixture('index-page2.html');
const chapterHtml = fixture('chapter.html');
// Handcrafted final index page: same list container, no next links, one extra chapter.
const indexLastPageHtml = '<!DOCTYPE html><html><body>'
  + '<ul id="bookIndexList"><li data-index-id="2039351400477999999">'
  + '<a href="/book/1262260513468565390/2039351400477999999.html">第201章  测试末章</a></li></ul>'
  + '</body></html>';

const BOOK_ID = '1262260513468565390';
const ref = (raw) => `washai~${Buffer.from(raw).toString('base64url')}`;
const BOOK = ref(BOOK_ID);
const FIRST_CHAPTER = ref(`${BOOK_ID}_2039351400477281907`);

function sourceApi(nativeRequestText, overrides = {}) {
  const load = modules({ './nativeHttp': { nativeRequestText }, ...overrides });
  return { api: load('nativeSources'), source: load('washaiSource') };
}

test('washai search parses real page and keeps source-bound identities', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://book.washai.net/book/bookclass.html?k=%E7%A5%9E') return searchHtml;
    throw Error(`unexpected request: ${url}`);
  });
  const results = await api.nativeSearchBooks('神', 'washai');
  assert.equal(results.length, 20);
  const book = results.find((item) => item.title === '神序001，参见！');
  assert.ok(book);
  assert.equal(book.sourceId, 'washai');
  assert.equal(book.sourceName, '书海阁');
  assert.equal(book.id, ref('1262260513468561522'));
  assert.equal(book.author, '喜欢吃橘子');
  assert.equal(book.resourceUrl, 'https://book.washai.net/book/1262260513468561522.html');
  assert.equal(book.coverUrl, 'https://book.washai.net/localPic/2026/09/17/f2ec47d4-bd87-4859-bba2-018021ba5ad3.png');
  assert.ok(book.description.length > 0);
  assert.ok(results.every((item) => item.sourceId === 'washai'));
  assert.equal(requests.length, 1);
});

test('washai resolves book links before any network request', async () => {
  const { api } = sourceApi(async () => { throw Error('unexpected request'); });
  const book = api.nativeResolveBook('https://book.washai.net/book/1262260513468565390.html');
  assert.equal(book.sourceId, 'washai');
  assert.equal(book.id, BOOK);
  assert.equal(book.resourceUrl, 'https://book.washai.net/book/1262260513468565390.html');
  // Chapter URLs and foreign hosts fall through to the generic web source instead of washai.
  assert.equal(api.nativeResolveBook('https://book.washai.net/book/1262260513468565390/2039351400477281907.html').sourceId, 'web');
  assert.equal(api.nativeResolveBook('https://example.com/book/1262260513468565390.html').sourceId, 'web');
});

test('washai catalog follows index pagination and strips free markers', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://book.washai.net/book/indexList-1262260513468565390.html') return indexHtml;
    if (url === 'https://book.washai.net/book/indexList/1262260513468565390/2.html') return indexPage2Html;
    if (url === 'https://book.washai.net/book/indexList/1262260513468565390/3.html') return indexLastPageHtml;
    throw Error(`unexpected request: ${url}`);
  });
  const catalog = await api.nativeBookCatalog(BOOK);
  assert.equal(catalog.title, '太古神族');
  assert.equal(catalog.author, '子莫谦');
  assert.equal(catalog.sourceId, 'washai');
  assert.equal(catalog.chapters.length, 201);
  assert.equal(catalog.chapters[0].id, FIRST_CHAPTER);
  assert.equal(catalog.chapters[0].title, '第1章 一段残留的烙印');
  assert.ok(!catalog.chapters.some((item) => item.title.includes('免费')));
  assert.equal(catalog.chapters.at(-1).title, '第201章 测试末章');
  assert.equal([...new Set(catalog.chapters.map((item) => item.id))].length, 201);
  assert.ok(requests.includes('https://book.washai.net/book/indexList/1262260513468565390/2.html'));
  assert.ok(requests.includes('https://book.washai.net/book/indexList/1262260513468565390/3.html'));
});

test('washai chapter parses real reader page with the full free content', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://book.washai.net/book/indexList-1262260513468565390.html') return indexHtml;
    if (url === 'https://book.washai.net/book/indexList/1262260513468565390/2.html') return indexPage2Html;
    if (url === 'https://book.washai.net/book/indexList/1262260513468565390/3.html') return indexLastPageHtml;
    if (url === 'https://book.washai.net/book/1262260513468565390/2039351400477281907.html') return chapterHtml;
    throw Error(`unexpected request: ${url}`);
  });
  const result = await api.nativeReaderChapter(BOOK, FIRST_CHAPTER, '调用者提供的错误标题');
  assert.equal(result.title, '第1章 一段残留的烙印');
  assert.match(result.text, /莫阳，四长老已经死了/);
  assert.ok(result.text.length > 2000);
  assert.ok(!result.text.includes('VIP章节'));
  assert.ok(requests.includes('https://book.washai.net/book/1262260513468565390/2039351400477281907.html'));
});

test('washai chapter rejects foreign chapters and tampered titles', async () => {
  const requests = [];
  const { api, source } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://book.washai.net/book/indexList-1262260513468565390.html') return indexHtml;
    if (url === 'https://book.washai.net/book/indexList/1262260513468565390/2.html') return indexPage2Html;
    if (url === 'https://book.washai.net/book/indexList/1262260513468565390/3.html') return indexLastPageHtml;
    if (url === 'https://book.washai.net/book/1262260513468565390/2039351400477281907.html') return tamperedTitle;
    throw Error(`unexpected request: ${url}`);
  });
  const tamperedTitle = chapterHtml.replace(
    '<span id="indexName">第1章  一段残留的烙印</span>', '<span id="indexName">被篡改的标题</span>');
  await assert.rejects(api.nativeReaderChapter(BOOK, ref(`${BOOK_ID}_999999999999999999`), '外章'), /不属于此小说/);
  assert.ok(!requests.some((url) => url.includes('/book/1262260513468565390/')));
  await assert.rejects(api.nativeReaderChapter(BOOK, FIRST_CHAPTER, '备用'), /标题与目录不一致/);
  assert.throws(() => source.parseWashaiChapter(
    chapterHtml, '1262260513468565391', '2039351400477281907', '第1章 一段残留的烙印'), /正文与书籍不一致/);
});

test('washai chapter without readable body reports subscription requirement', async () => {
  const vipPage = '<input type="hidden" id="bookId" value="1262260513468565390"/>'
    + '<h1><span id="indexName">第1章  一段残留的烙印</span></h1>'
    + '<div class="txtwrap" id="vipPanel"><div id="showBooking" class="orderBox">'
    + '<h3>此章为VIP章节，需要订阅后才能继续阅读</h3></div></div>';
  const { api } = sourceApi(async (url) => {
    if (url === 'https://book.washai.net/book/indexList-1262260513468565390.html') return indexHtml;
    if (url === 'https://book.washai.net/book/indexList/1262260513468565390/2.html') return indexPage2Html;
    if (url === 'https://book.washai.net/book/indexList/1262260513468565390/3.html') return indexLastPageHtml;
    if (url === 'https://book.washai.net/book/1262260513468565390/2039351400477281907.html') return vipPage;
    throw Error(`unexpected request: ${url}`);
  });
  await assert.rejects(api.nativeReaderChapter(BOOK, FIRST_CHAPTER, '第1章 一段残留的烙印'), /需要订阅/);
});

test('washai chapter refuses same-chapter pagination instead of truncating silently', () => {
  const { source } = sourceApi(async () => { throw Error('no network'); });
  const chapter = source.parseWashaiChapter(chapterHtml, BOOK_ID, '2039351400477281907', '第1章 一段残留的烙印');
  assert.ok(chapter.text.length > 100);
  const paged = chapterHtml.replace(
    'href="/book/1262260513468565390/2039351400477281908.html" id="nextTopLink">下一章</a>',
    'href="/book/1262260513468565390/2039351400477281907_2.html" id="nextTopLink">下一页</a>');
  assert.throws(() => source.parseWashaiChapter(paged, BOOK_ID, '2039351400477281907', '第1章 一段残留的烙印'), /分页/);
});
