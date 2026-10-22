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

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const biqugeSearch = fixture('biquge-search.html');
const biqugeCatalog = fixture('biquge-catalog.html');
const tianyaIndex = fixture('tianya-index.html');
const aaatxtSearch = fixture('aaatxt/search.html');
const fsshuSearch = fixture('fsshu/search.html');
const biquge345Search = fixture('biquge345/search.html');
const shucheng51Search = fixture('shucheng51/search.html');
const diyizhanSearch = fixture('diyizhan/search.html');
const washaiSearch = fixture('washai/search.html');
const biqugeChapterPage1 = '<h1>第一回 宴桃园豪杰三结义 斩黄巾英雄首立功-《三国演义》</h1><article>第一页的完整正文。</article>';

test('native source registry preserves the nine searchable sources in display order without fetching', () => {
  const { api } = sourceApi(() => assert.fail('listing sources must not fetch'));
  assert.deepEqual(Array.from(api.nativeSourceList, ({ id }) => id),
    ['fsshu', 'biquge345', 'ixdzs8', 'biquge5', 'tianyabooks', 'aaatxt', 'shucheng51', 'diyizhan', 'washai']);
  assert.ok(api.nativeSourceList.every(({ name, searchable }) => name && searchable));
});

function sourceApi(nativeRequestText, overrides = {}, globals = {}) {
  const load = modules({ './nativeHttp': { nativeRequestText }, ...overrides }, globals);
  return { api: load('nativeSources'), identity: load('sourceIdentity') };
}

function biqugePage(body, nextHref) {
  const link = nextHref ? `<a id="nextpage" href="${nextHref}">下一页</a>` : '';
  return /<\/body>/i.test(body) ? body.replace(/<\/body>/i, `${link}</body>`) : `${body}${link}`;
}

test('dispatches native search sources and parses their real fixtures', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url.includes('fsshu.com/search.php')) return fsshuSearch;
    if (url.includes('xbiquge345.com/s.php')) return biquge345Search;
    if (url.includes('biquge5.com/search.php')) return biqugeSearch;
    if (url.includes('ixdzs8.com/bsearch')) return '<li class="burl"><div class="bname"><a href="/read/12/">三国演义</a></div><span class="bauthor">罗贯中</span></li>';
    if (url.includes('aaatxt.com/search.php')) return aaatxtSearch;
    if (url.startsWith('https://www.51shucheng.net/search?q=')) return shucheng51Search;
    if (url.startsWith('https://www.diyizhan.org/search/?searchkey=')) return diyizhanSearch;
    if (url.startsWith('https://book.washai.net/book/bookclass.html?k=')) return washaiSearch;
    if (url === 'https://www.tianyabooks.com/cn/') return tianyaIndex;
    if (url === 'https://www.tianyabooks.com/cn/2.html') return '<meta charset="gb2312"><div class="mulu-list"><a href="/cn/second/">作者：次页书</a></div>';
    throw Error(`unexpected request: ${url}`);
  });
  const warnings = [];
  const results = await api.nativeSearchBooks('三国演义', 'all', (message) => warnings.push(message));
  assert.ok(!requests.some((url) => url.includes('/api/')));
  assert.ok(requests.some((url) => url.includes('biquge5.com/search.php')));
  assert.ok(requests.includes('https://www.tianyabooks.com/cn/'));
  assert.ok(results.every((book) => book.sourceId !== 'tomato'));
  assert.ok(results.some((book) => book.id === 'biquge5~MTI0XzEyNDA0MA' && book.sourceId === 'biquge5'));
  assert.ok(results.some((book) => book.sourceId === 'shucheng51' && book.title === '泰坦无人声'));
  assert.ok(results.some((book) => book.sourceId === 'diyizhan' && book.title === '斗罗猎杀'));
  assert.ok(results.some((book) => book.sourceId === 'washai' && book.title === '神序001，参见！'));
  assert.equal(warnings.at(-1), '');
});

test('partial search failures keep successful source results and report a warning', async () => {
  const warnings = [];
  const { api } = sourceApi(async (url) => {
    if (url.includes('biquge5.com/search.php')) return biqugeSearch;
    if (url.includes('tianyabooks.com')) throw Error('index unavailable');
    throw Error(`unexpected request: ${url}`);
  });
  const results = await api.nativeSearchBooks('三国演义', 'all', (message) => warnings.push(message));
  assert.ok(results.length > 0);
  assert.ok(results.every((book) => book.sourceId === 'biquge5'));
  assert.match(warnings[0], /部分书源不可用/);
  assert.match(warnings[0], /index unavailable/);
});

test('search cancellation reaches each active source through independent child signals', async () => {
  for (const source of ['fsshu', 'biquge345', 'biquge5', 'tianyabooks', 'ixdzs8', 'aaatxt']) {
    const calls = [];
    const signal = new AbortController().signal;
    const { api } = sourceApi(async (url, requestSignal) => {
      calls.push({ url, signal: requestSignal });
      if (url.includes('fsshu.com/search.php')) return fsshuSearch;
      if (url.includes('xbiquge345.com/s.php')) return biquge345Search;
      if (url.includes('biquge5.com/search.php')) return biqugeSearch;
      if (url.includes('ixdzs8.com/bsearch')) return '<li class="burl"><div class="bname"><a href="/read/12/">三国演义</a></div><span class="bauthor">罗贯中</span></li>';
      if (url.includes('aaatxt.com/search.php')) return aaatxtSearch;
      if (url === 'https://www.tianyabooks.com/cn/') return tianyaIndex;
      if (url === 'https://www.tianyabooks.com/cn/2.html') return '<meta charset="gb2312"><div class="mulu-list"><a href="/cn/second/">作者：次页书</a></div>';
      throw Error(`unexpected request: ${url}`);
    });
    const books = await api.nativeSearchBooks(source === 'tianyabooks' ? '次页书' : '三国演义', source, undefined, signal);
    if (source !== 'ixdzs8') assert.ok(books.length > 0);
    assert.ok(calls.length > 0);
    assert.ok(calls.every((call) => call.signal && call.signal !== signal), `${source} did not receive its independent source signal`);
  }
});

test('search cancellation rejects before work and after all settled sources, without caching partial Tianya index', async () => {
  const alreadyAborted = new AbortController();
  alreadyAborted.abort();
  let requests = 0;
  const preCancelled = sourceApi(async () => { requests += 1; return biqugeSearch; }).api;
  await assert.rejects(preCancelled.nativeSearchBooks('三国演义', 'biquge5', undefined, alreadyAborted.signal), /取消/);
  assert.equal(requests, 0);

  const controller = new AbortController();
  let firstIndexLoads = 0;
  const { api } = sourceApi(async (url) => {
    requests += 1;
    if (url === 'https://www.tianyabooks.com/cn/') {
      firstIndexLoads += 1;
      if (firstIndexLoads === 1) {
        controller.abort();
        return tianyaIndex;
      }
      return tianyaIndex;
    }
    if (url === 'https://www.tianyabooks.com/cn/2.html') return '<meta charset="gb2312"><div class="mulu-list"><a href="/cn/second/">作者：次页书</a></div>';
    if (url.includes('biquge5.com/search.php')) return biqugeSearch;
    if (url.includes('ixdzs8.com/bsearch')) return '<title>搜索下载-爱下电子书</title>';
    if (url.includes('aaatxt.com/search.php')) return aaatxtSearch;
    throw Error(`unexpected request: ${url}`);
  });
  await assert.rejects(api.nativeSearchBooks('三国演义', 'tianyabooks', undefined, controller.signal), /取消/);
  const priorRequests = requests;
  const results = await api.nativeSearchBooks('次页书', 'tianyabooks');
  assert.ok(results.length > 0);
  assert.ok(requests > priorRequests, 'cancelled index must be fetched again instead of using an incomplete cache');

  const duringSearch = new AbortController();
  let settled = 0;
  const concurrent = sourceApi(async (url) => {
    settled += 1;
    if (url.includes('biquge5.com/search.php')) {
      duringSearch.abort();
    }
    if (url.includes('biquge5.com/search.php')) return biqugeSearch;
    if (url === 'https://www.tianyabooks.com/cn/') return tianyaIndex;
    if (url === 'https://www.tianyabooks.com/cn/2.html') return '<meta charset="gb2312"><div class="mulu-list"><a href="/cn/second/">作者：次页书</a></div>';
    throw Error(`unexpected request: ${url}`);
  }).api;
  await assert.rejects(concurrent.nativeSearchBooks('三国演义', 'all', undefined, duringSearch.signal), /取消/);
  assert.ok(settled > 0);
});

test('legacy Tomato book IDs and links are refused before any network request', async () => {
  let requests = 0;
  const { api } = sourceApi(async () => { requests += 1; throw Error('unexpected request'); });
  await assert.rejects(api.nativeBookCatalog('6838936284967209991'), /番茄来源已移除/);
  await assert.rejects(api.nativeBookCatalog('tomato~NjgzODkzNjI4NDk2NzIwOTk5MQ'), /番茄来源已移除/);
  assert.throws(() => api.nativeResolveBook('https://fanqienovel.com/page/6838936284967209991'), /番茄来源已移除/);
  assert.throws(() => api.nativeResolveBook('https://www.fanqienovel.com/reader/100'), /番茄来源已移除/);
  assert.throws(() => api.nativeResolveBook('https://m.fanqienovel.com/page/100'), /番茄来源已移除/);
  assert.equal(requests, 0);
});

test('catalog requests propagate cancellation signals to native fetches and explain unsupported old sources', async () => {
  const calls = [];
  const signal = new AbortController().signal;
  const { api, identity } = sourceApi(async (url, requestSignal) => {
    calls.push({ url, signal: requestSignal });
    if (url === 'https://www.biquge5.com/1_1346/' || url.endsWith('/index_2.html')) return biqugeCatalog;
    throw Error(`unexpected request: ${url}`);
  });
  const catalog = await api.nativeBookCatalog(identity.sourceRef('biquge5', '1_1346'), signal);
  assert.ok(catalog.chapters.length > 0);
  assert.ok(calls.every((call) => call.signal === signal));
  assert.ok(calls.length > 0);
  await assert.rejects(api.nativeBookCatalog(identity.sourceRef('legacy', '100')), /此来源尚未支持手机获取；已下载文件仍可离线阅读/);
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

test('active-source search routes independently and excludes the retired Tomato source', async () => {
  const signals = [];
  const result = (sourceId) => [{ id: `${sourceId}~MQ`, title: '测试书', author: '作者', description: '', coverUrl: '', sourceId }];
  const { api } = sourceApi(async (_url, signal) => { signals.push(signal); return 'response'; }, {
    './biqugeParser': { parseBiqugeSearch: () => [{ rawId: '1', title: '测试书', author: '作者' }] },
    './tianyaParser': {
      parseTianyaIndex: () => [{ rawId: '1', title: '测试书', author: '作者' }],
      parseTianyaIndexPages: () => [],
    },
    './aaatxtSource': { aaatxtSearch: async (_keyword, signal) => { signals.push(signal); return result('aaatxt'); } },
    './ixdzs8Source': { ixdzs8Search: async (_keyword, signal) => { signals.push(signal); return result('ixdzs8'); } },
    './fsshuSource': { fsshuSearch: async (_keyword, signal) => { signals.push(signal); return result('fsshu'); } },
    './biquge345Source': { biquge345Search: async (_keyword, signal) => { signals.push(signal); return result('biquge345'); } },
    './shucheng51Source': {
      shucheng51Search: async (_keyword, signal) => { signals.push(signal); return result('shucheng51'); },
      shucheng51Catalog: async () => { throw Error('not used'); },
      shucheng51Chapter: async () => { throw Error('not used'); },
      shucheng51BookIdFromUrl: () => undefined,
    },
    './diyizhanSource': {
      diyizhanSearch: async (_keyword, signal) => { signals.push(signal); return result('diyizhan'); },
      diyizhanCatalog: async () => { throw Error('not used'); },
      diyizhanChapter: async () => { throw Error('not used'); },
    },
    './washaiSource': {
      washaiSearch: async (_keyword, signal) => { signals.push(signal); return result('washai'); },
      washaiCatalog: async () => { throw Error('not used'); },
      washaiChapter: async () => { throw Error('not used'); },
    },
  });
  const received = [];
  const outer = new AbortController().signal;
  const books = await api.nativeSearchBooks('测试书', 'all', undefined, outer,
    (items, statuses) => received.push({ items: items.map((item) => item.sourceId), statuses: statuses.map((item) => item.state) }));
  assert.deepEqual([...books].map((item) => item.sourceId), ['fsshu', 'biquge345', 'ixdzs8', 'biquge5', 'tianyabooks', 'aaatxt', 'shucheng51', 'diyizhan', 'washai']);
  assert.equal(received.length, 9);
  assert.ok(received.some(({ statuses }) => statuses.includes('searching') && statuses.includes('success')));
  const sourceSignals = [...new Set(signals)];
  assert.equal(sourceSignals.length, 9, 'each source should receive its own signal');
  assert.ok(sourceSignals.every((signal) => signal !== outer));
  assert.ok(!api.nativeSourceList.some(({ id }) => id === 'tomato'));
});

test('Ixdzs8 and 3A resolve links, preserve encoded identities, and enforce catalog membership', async () => {
  const calls = [];
  const { api, identity } = sourceApi(async () => 'unused', {
    './ixdzs8Source': {
      ixdzs8BookIdFromUrl: (url) => url === 'https://ixdzs8.com/read/77/' ? '77' : undefined,
      ixdzs8Catalog: async (raw) => ({ title: '爱下书', chapters: [{ id: identityRef('ixdzs8', `${raw}_p1`), title: '第一章' }] }),
      ixdzs8Chapter: async (...args) => { calls.push(['ixdzs8', ...args]); return { title: args[2], text: '爱下正文' }; },
    },
    './aaatxtSource': {
      aaatxtBookIdFromUrl: (url) => url === 'http://www.aaatxt.com/shu/88.html' ? '88' : undefined,
      aaatxtCatalog: async (raw) => ({ title: '3A书', chapters: [{ id: identityRef('aaatxt', `${raw}_1`), title: '第一章' }] }),
      aaatxtChapter: async (...args) => { calls.push(['aaatxt', ...args]); return { title: args[2], text: '3A正文' }; },
    },
  });
  function identityRef(site, raw) { return identity.sourceRef(site, raw); }

  const ixdzsBook = api.nativeResolveBook('https://ixdzs8.com/read/77/');
  const aaatxtBook = api.nativeResolveBook('http://www.aaatxt.com/shu/88.html');
  assert.equal(ixdzsBook.resourceUrl, 'https://ixdzs8.com/read/77/');
  assert.equal(aaatxtBook.resourceUrl, 'http://www.aaatxt.com/shu/88.html');
  assert.equal(identity.splitSourceRef(ixdzsBook.id).site, 'ixdzs8');
  assert.equal(identity.splitSourceRef(ixdzsBook.id).raw, '77');
  assert.equal(identity.splitSourceRef(aaatxtBook.id).site, 'aaatxt');
  assert.equal(identity.splitSourceRef(aaatxtBook.id).raw, '88');
  const ixCatalog = await api.nativeBookCatalog(ixdzsBook.id);
  const aaCatalog = await api.nativeBookCatalog(aaatxtBook.id);
  assert.equal(identity.splitSourceRef(ixCatalog.chapters[0].id).raw, '77_p1');
  assert.equal(identity.splitSourceRef(aaCatalog.chapters[0].id).raw, '88_1');
  assert.equal((await api.nativeReaderChapter(ixdzsBook.id, ixCatalog.chapters[0].id, '备用')).text, '爱下正文');
  assert.equal((await api.nativeReaderChapter(aaatxtBook.id, aaCatalog.chapters[0].id, '备用')).text, '3A正文');
  await assert.rejects(api.nativeReaderChapter(ixdzsBook.id, 'ixdzs8~OTlfcDE', '外书章节'), /不属于此小说/);
  assert.deepEqual(calls.map(([site]) => site), ['ixdzs8', 'aaatxt']);
});

test('new upstream sources use native search, directory and first-chapter routes with source-bound identities', async () => {
  const calls = [];
  const { api, identity } = sourceApi(async (url) => {
    calls.push(url);
    if (url.includes('xbiquge345.com/s.php')) return biquge345Search;
    if (url === 'https://www.xbiquge345.com/book/9655/') return fixture('biquge345/catalog.html');
    if (url === 'https://www.xbiquge345.com/chapter/9655/5017243.html') return fixture('biquge345/chapter.html');
    if (url.includes('fsshu.com/search.php')) return fsshuSearch;
    if (url === 'https://www.fsshu.com/biquge/1_1346/') return fixture('fsshu/catalog.html');
    if (url === 'https://www.fsshu.com/biquge/1_1346/index_2.html') return fixture('fsshu/catalog-page2.html');
    if (url === 'https://www.fsshu.com/biquge/1_1346/c1304104.html') return fixture('fsshu/first-chapter.html');
    throw Error(`unexpected request: ${url}`);
  });
  for (const [site, url, raw] of [['fsshu', 'https://www.fsshu.com/biquge/1_1346/', '1_1346'],
    ['biquge345', 'https://www.xbiquge345.com/book/9655/', '9655']]) {
    const book = api.nativeResolveBook(url);
    assert.equal(book.sourceId, site);
    assert.equal(identity.splitSourceRef(book.id).raw, raw);
    assert.ok((await api.nativeSearchBooks('三国演义', site)).some(item => item.id === book.id));
    const catalog = await api.nativeBookCatalog(book.id);
    assert.equal(catalog.chapters.length, 120);
    const first = catalog.chapters[0];
    const parsed = await api.nativeReaderChapter(book.id, first.id, '调用者提供的错误标题');
    assert.match(parsed.text, /话说天下大势/);
    assert.ok(parsed.text.length > 4000);
    const before = calls.length;
    await assert.rejects(api.nativeReaderChapter(book.id, identity.sourceRef(site, '999_1'), '错章'), /不属于/);
    assert.equal(calls.length, before);
  }
});

test('fast source updates before a slow failure and keeps successful books', async () => {
  let failSlow;
  let fastUpdated;
  const fastUpdate = new Promise((resolve) => { fastUpdated = resolve; });
  const { api } = sourceApi(async () => biqugeSearch, {
    './ixdzs8Source': { ixdzs8Search: () => new Promise((_resolve, reject) => { failSlow = reject; }) },
    './aaatxtSource': { aaatxtSearch: async () => [{ id: 'aaatxt~MQ', title: '快速结果', author: '', description: '', coverUrl: '', sourceId: 'aaatxt' }] },
    './tianyaParser': { parseTianyaIndex: () => [], parseTianyaIndexPages: () => [] },
  });
  const updates = [];
  const pending = api.nativeSearchBooks('测试', 'all', undefined, undefined, (books, statuses) => {
    updates.push({ books, statuses });
    if (statuses.some((status) => status.id === 'aaatxt' && status.state === 'success')) fastUpdated();
  });
  await fastUpdate;
  assert.ok(updates.some(({ books }) => books.some((item) => item.id === 'aaatxt~MQ')));
  failSlow(new Error('慢源失败'));
  const results = await pending;
  assert.ok(results.some((item) => item.id === 'aaatxt~MQ'));
  assert.ok(updates.some(({ statuses }) => statuses.some((status) => status.id === 'ixdzs8' && status.state === 'failed')));
});

test('cancellation after a partial update rejects and suppresses later updates and warnings', async () => {
  const controller = new AbortController();
  let resolveFast;
  const firstUpdate = new Promise((resolve) => { resolveFast = resolve; });
  const updates = [];
  const warnings = [];
  const { api } = sourceApi(async () => biqugeSearch, {
    './ixdzs8Source': { ixdzs8Search: (_keyword, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })) },
    './aaatxtSource': { aaatxtSearch: async () => [{ id: 'aaatxt~MQ', title: '快速结果', author: '', description: '', coverUrl: '', sourceId: 'aaatxt' }] },
    './tianyaParser': { parseTianyaIndex: () => [], parseTianyaIndexPages: () => [] },
  });
  const pending = api.nativeSearchBooks('测试', 'all', (warning) => warnings.push(warning), controller.signal,
    (_books, statuses) => { updates.push(statuses); resolveFast(); });
  await firstUpdate;
  const countBeforeAbort = updates.length;
  controller.abort();
  await assert.rejects(pending, /取消/);
  assert.equal(updates.length, countBeforeAbort);
  assert.deepEqual(warnings, []);
});

test('per-source 15 second deadline aborts the slow source, reports failure, keeps fast results, then parent cancellation is silent', async () => {
  let nextTimer = 1;
  const timers = new Map();
  const fakeSetTimeout = (callback, delay) => { const id = nextTimer++; timers.set(id, { callback, delay }); return id; };
  const fakeClearTimeout = (id) => timers.delete(id);
  const fireFirstDeadline = () => {
    const entry = [...timers.entries()].find(([, timer]) => timer.delay === 15000);
    assert.ok(entry, 'a source deadline should be scheduled');
    timers.delete(entry[0]);
    entry[1].callback();
  };
  const controller = new AbortController();
  const aborts = { ix: 0, aa: 0 };
  const result = [{ id: 'biquge5~MQ', title: '快速结果', author: '', description: '', coverUrl: '', sourceId: 'biquge5' }];
  let timeoutUpdate;
  const timedOut = new Promise((resolve) => { timeoutUpdate = resolve; });
  const { api } = sourceApi(async () => '', {
    './ixdzs8Source': { ixdzs8Search: (_keyword, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborts.ix += 1; reject(new Error('aborted')); }, { once: true })) },
    './biqugeParser': { parseBiqugeSearch: () => [{ rawId: '1', title: '快速结果', author: '' }] },
    './tianyaParser': { parseTianyaIndex: () => [{ rawId: '1', title: '其他书', author: '作者' }], parseTianyaIndexPages: () => [] },
    './aaatxtSource': { aaatxtSearch: (_keyword, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => { aborts.aa += 1; reject(new Error('aborted')); }, { once: true })) },
  }, { setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout });
  const updates = [];
  const pending = api.nativeSearchBooks('快速结果', 'all', undefined, controller.signal, (books, statuses) => {
    updates.push({ books, statuses });
    if (statuses.some((status) => status.id === 'ixdzs8' && status.state === 'failed')) timeoutUpdate();
  });
  await new Promise((resolve) => setImmediate(resolve));
  fireFirstDeadline();
  await timedOut;
  const timeoutSnapshot = updates.at(-1);
  assert.ok(timeoutSnapshot.books.some((book) => book.id === 'biquge5~MQ'));
  const ixStatus = timeoutSnapshot.statuses.find(item => item.id === 'ixdzs8');
  assert.deepEqual({ state: ixStatus.state, message: ixStatus.message }, { state: 'failed', message: '请求超时' });
  assert.equal(aborts.ix, 1, 'deadline must abort the source-specific signal');
  const updatesBeforeCancel = updates.length;
  controller.abort();
  await assert.rejects(pending, /取消/);
  assert.equal(aborts.aa, 1, 'parent cancellation must abort another still-running source');
  assert.equal(updates.length, updatesBeforeCancel, 'no progress callback may run after parent cancellation');
});
