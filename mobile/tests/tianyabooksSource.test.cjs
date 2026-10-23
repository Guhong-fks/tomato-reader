const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function modules(overrides = {}) {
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
    });
    return result.exports;
  };
  return load;
}

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const chapterHtml = fixture('tianya-chapter.html');
const indexHtml = fixture('tianya-index.html');

test('tianyabooks chapter parses the real fixture and keeps source identity', async () => {
  const source = modules({ './nativeHttp': { nativeRequestText: async () => chapterHtml } })('tianyabooksSource');
  const chapter = await source.tianyabooksChapter('cn-laoshe22', '94164', '第一章');
  assert.equal(chapter.title, '第一章');
  assert.ok(chapter.text.startsWith('假若我姑母和我大姐的婆母现在还活着'));
  assert.ok(!chapter.text.includes('下一页') && !chapter.text.includes('天涯书库'));
});

test('tianyabooks chapter refuses same-chapter pagination instead of truncating silently', async () => {
  // On tianyabooks a "下一页" label means the next chapter; a real same-chapter pager
  // shows up as {chapterId}_{n}.html continuation links.
  const paged = chapterHtml.replace('href="94165.html"', 'href="94164_2.html"');
  const source = modules({ './nativeHttp': { nativeRequestText: async () => paged } })('tianyabooksSource');
  await assert.rejects(source.tianyabooksChapter('cn-laoshe22', '94164', '第一章'), /分页/);
});

test('tianyabooks catalog binds chapters to its book', async () => {
  const requests = [];
  const source = modules({ './nativeHttp': { nativeRequestText: async (url) => {
    requests.push(url);
    return fixture('tianya-catalog.html');
  } } })('tianyabooksSource');
  const catalog = await source.tianyabooksCatalog('cn-laoshe22');
  assert.equal(catalog.sourceId, 'tianyabooks');
  assert.ok(catalog.chapters.length > 0);
  assert.ok(catalog.chapters.every((chapter) => chapter.id.startsWith('tianyabooks~')));
});

test('tianyabooks search filters the crawled index by terms', async () => {
  const source = modules({ './nativeHttp': { nativeRequestText: async (url) => {
    if (url === 'https://www.tianyabooks.com/cn/') return indexHtml;
    if (url === 'https://www.tianyabooks.com/cn/2.html') {
      return '<meta charset="gb2312"><div class="mulu-list"><a href="/cn/second/">作者：次页书</a></div>';
    }
    throw Error(`unexpected request: ${url}`);
  } } })('tianyabooksSource');
  const books = await source.tianyabooksSearch('正红旗下');
  assert.ok(books.some((book) => book.title === '正红旗下' && book.author === '老舍'));
  assert.ok(books.every((book) => book.sourceId === 'tianyabooks'));
});
