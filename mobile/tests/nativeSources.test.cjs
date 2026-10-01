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
const tomatoSearch = fixture('tomato-search.json');
const tomatoDetail = fixture('tomato-detail.json');
const tomatoDirectory = fixture('tomato-catalog.json');
const tomatoChapter = fixture('tomato-chapter.json');
const biqugeSearch = fixture('biquge-search.html');
const biqugeCatalog = fixture('biquge-catalog.html');
const tianyaIndex = fixture('tianya-index.html');
const biqugeChapterPage1 = '<h1>第一回 宴桃园豪杰三结义 斩黄巾英雄首立功-《三国演义》</h1><article>第一页的完整正文。</article>';

function sourceApi(nativeRequestText) {
  const load = modules({ './nativeHttp': { nativeRequestText } });
  return { api: load('nativeSources'), identity: load('sourceIdentity') };
}

function biqugePage(body, nextHref) {
  const link = nextHref ? `<a id="nextpage" href="${nextHref}">下一页</a>` : '';
  return /<\/body>/i.test(body) ? body.replace(/<\/body>/i, `${link}</body>`) : `${body}${link}`;
}

test('dispatches all three native search sources and parses their real fixtures', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url.includes('/api/search')) return tomatoSearch;
    if (url.includes('biquge5.com/search.php')) return biqugeSearch;
    if (url === 'https://www.tianyabooks.com/cn/') return tianyaIndex;
    if (url === 'https://www.tianyabooks.com/cn/2.html') return '<meta charset="gb2312"><div class="mulu-list"><a href="/cn/second/">作者：次页书</a></div>';
    throw Error(`unexpected request: ${url}`);
  });
  const warnings = [];
  const results = await api.nativeSearchBooks('三国演义', 'all', (message) => warnings.push(message));
  assert.ok(requests.some((url) => url.includes('/api/search')));
  assert.ok(requests.some((url) => url.includes('biquge5.com/search.php')));
  assert.ok(requests.includes('https://www.tianyabooks.com/cn/'));
  assert.ok(results.some((book) => book.id === '6838936284967209991' && book.sourceId === 'tomato'));
  assert.ok(results.some((book) => book.id === 'biquge5~MTI0XzEyNDA0MA' && book.sourceId === 'biquge5'));
  assert.equal(warnings.at(-1), '');
});

test('partial search failures keep successful source results and report a warning', async () => {
  const warnings = [];
  const { api } = sourceApi(async (url) => {
    if (url.includes('/api/search')) throw Error('tomato offline');
    if (url.includes('biquge5.com/search.php')) return biqugeSearch;
    if (url.includes('tianyabooks.com')) throw Error('index unavailable');
    throw Error(`unexpected request: ${url}`);
  });
  const results = await api.nativeSearchBooks('三国演义', 'all', (message) => warnings.push(message));
  assert.ok(results.length > 0);
  assert.ok(results.every((book) => book.sourceId === 'biquge5'));
  assert.match(warnings[0], /部分书源不可用/);
  assert.match(warnings[0], /tomato offline/);
  assert.match(warnings[0], /index unavailable/);
});

test('Tomato reader refuses chapters outside its catalog and chapters requiring access', async () => {
  const requests = [];
  const directory = JSON.parse(tomatoDirectory);
  directory.data.data.chapterListWithVolume[0][0].isChapterLock = true;
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url.includes('/api/detail')) return tomatoDetail;
    if (url.includes('/api/book')) return JSON.stringify(directory);
    if (url.includes('/api/raw_full')) return tomatoChapter;
    throw Error(`unexpected request: ${url}`);
  });
  const bookId = '6838936284967209991';
  await assert.rejects(api.nativeReaderChapter(bookId, '999999999', '不存在'), /不属于此小说/);
  await assert.rejects(api.nativeReaderChapter(bookId, '6838937002725868045', '版权信息'), /需要登录或购买/);
  assert.equal(requests.filter((url) => url.includes('/api/raw_full')).length, 0);
});

test('Biquge chapter pages are parsed and merged as one complete chapter', async () => {
  const direct = modules()('biqugeParser').parseBiqugeChapter(
    biqugePage(biqugeChapterPage1, '/1_1346/1304104_2.html'), '1_1346', '1304104', '第一回');
  assert.equal(direct.nextPageUrl, 'https://www.biquge5.com/1_1346/1304104_2.html');
  const requests = [];
  const chapterPage2 = '<h1>第一回 宴桃园豪杰三结义 斩黄巾英雄首立功</h1><article>这是第二页的完整正文。</article>';
  const { api, identity } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://www.biquge5.com/1_1346/') return biqugeCatalog;
    if (url.endsWith('/index_2.html')) return biqugeCatalog;
    if (url === 'https://www.biquge5.com/1_1346/1304104.html') {
      return biqugePage(biqugeChapterPage1, '/1_1346/1304104_2.html');
    }
    if (url === 'https://www.biquge5.com/1_1346/1304104_2.html') return chapterPage2;
    throw Error(`unexpected request: ${url}`);
  });
  const bookId = identity.sourceRef('biquge5', '1_1346');
  const chapterId = identity.sourceRef('biquge5', '1304104');
  const result = await api.nativeReaderChapter(bookId, chapterId, '第一回', undefined);
  assert.ok(requests.includes('https://www.biquge5.com/1_1346/1304104.html'));
  assert.ok(requests.includes('https://www.biquge5.com/1_1346/1304104_2.html'));
  assert.match(result.text, /第一页的完整正文/);
  assert.match(result.text, /这是第二页的完整正文/);
  assert.ok(result.text.indexOf('第一页的完整正文') < result.text.indexOf('这是第二页的完整正文'));
});

test('Biquge pagination loops and second-page failures reject instead of returning partial text', async () => {
  for (const failure of ['loop', 'fetch']) {
    const requests = [];
    const { api, identity } = sourceApi(async (url) => {
      requests.push(url);
      if (url === 'https://www.biquge5.com/1_1346/' || url.endsWith('/index_2.html')) return biqugeCatalog;
      if (url === 'https://www.biquge5.com/1_1346/1304104.html') {
        return biqugePage(biqugeChapterPage1, '/1_1346/1304104_2.html');
      }
      if (url === 'https://www.biquge5.com/1_1346/1304104_2.html') {
        if (failure === 'fetch') throw Error('second page failed');
        return biqugePage('<h1>第一回 宴桃园豪杰三结义 斩黄巾英雄首立功</h1><article>第二页内容</article>',
          '/1_1346/1304104_2.html');
      }
      throw Error(`unexpected request: ${url}`);
    });
    const bookId = identity.sourceRef('biquge5', '1_1346');
    const chapterId = identity.sourceRef('biquge5', '1304104');
    await assert.rejects(api.nativeReaderChapter(bookId, chapterId, '第一回', undefined),
      failure === 'loop' ? /分页重复或过多/ : /second page failed/);
    assert.ok(requests.includes('https://www.biquge5.com/1_1346/1304104.html'));
    assert.ok(requests.includes('https://www.biquge5.com/1_1346/1304104_2.html'));
  }
});


test('failed Tianya index page never caches an incomplete search index; retry reloads the first page', async () => {
  const requests = [];
  let broken = true;
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === 'https://www.tianyabooks.com/cn/') return tianyaIndex;
    if (url === 'https://www.tianyabooks.com/cn/2.html') return broken
      ? '<html><body>验证码</body></html>'
      : '<meta charset="gb2312"><div class="mulu-list"><a href="/cn/second/">作者：次页书</a></div>';
    throw Error('unexpected request');
  });
  await assert.rejects(api.nativeSearchBooks('次页书', 'tianyabooks'), /索引分页没有返回有效条目/);
  broken = false;
  const books = await api.nativeSearchBooks('次页书', 'tianyabooks');
  assert.equal(books[0].title, '次页书');
  assert.equal(requests.filter((url) => url.endsWith('/cn/')).length, 2);
});
