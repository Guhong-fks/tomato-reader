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
    const source = fs.readFileSync(path.join(__dirname, '../src', `${name}.ts`), 'utf8');
    const code = ts.transpileModule(source, {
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
      Map,
      Set,
      Date,
      Math,
      Number,
      RegExp,
      TypeError,
      Error,
    });
    return result.exports;
  };
  return load;
}

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const catalogHtml = fixture('biquge-catalog.html');
const baseUrl = 'https://www.biquge5.com/1_1346/';
const chapterUrl = 'https://www.biquge5.com/1_1346/1304104.html';
const secondChapterPageUrl = 'https://www.biquge5.com/1_1346/1304104_2.html';
const firstCatalogTitle = '第一回 宴桃园豪杰三结义 斩黄巾英雄首立功';
const longText = Array(30).fill('这是用于验证网页章节解析与分页合并的测试正文内容。').join('\n');

function chapterHtml(title = '第一章 测试章节', nextUrl) {
  const next = nextUrl ? `<a id="nextpage" href="${nextUrl}">下一页</a>` : '';
  return `<html><head><title>${title}</title></head><body><h1>${title}</h1>
    <div id="content"><p>${longText}</p></div>${next}</body></html>`;
}

function sourceApi(request, parserOverride, nativeRequest = async () => { throw new Error('native read unavailable'); }) {
  const overrides = {
    './webPageSession': { requestWebPage: request },
    './nativeHttp': { nativeRequestText: nativeRequest },
  };
  if (parserOverride) overrides['./webNovelParser'] = parserOverride;
  const load = modules(overrides);
  return { api: load('webNovelSources'), identity: load('sourceIdentity'), parser: load('webNovelParser') };
}

test('inspect uses the selected directory snapshot and requests catalog pages in order', async () => {
  const requests = [];
  const firstPage = `${catalogHtml}<div class="pages"><a href="/1_1346/index_3.html">3</a></div>`;
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    return { url, html: catalogHtml };
  });
  const book = await api.inspectWebCatalog({ url: baseUrl, html: firstPage });
  assert.equal(book.title, '三国演义');
  assert.equal(book.sourceId, 'web');
  assert.equal(book.resourceUrl, baseUrl);
  assert.deepEqual(requests, [
    'https://www.biquge5.com/1_1346/index_2.html',
    'https://www.biquge5.com/1_1346/index_3.html',
  ]);
  const cached = await api.webBookCatalog(book.id);
  assert.equal(cached.chapters.length, 100);
  assert.deepEqual(requests, [
    'https://www.biquge5.com/1_1346/index_2.html',
    'https://www.biquge5.com/1_1346/index_3.html',
  ]);
});

test('web URL source identity round trips URLs longer than the legacy 180-byte limit', () => {
  const { api, identity } = sourceApi(async () => { throw new Error('unexpected request'); });
  const url = `https://reader.example/${'x'.repeat(360)}`;
  const book = api.webBookFromUrl(url);
  assert.ok(book.id.length > 240);
  assert.deepEqual(JSON.parse(JSON.stringify(identity.splitSourceRef(book.id))), { site: 'web', raw: url });
});

test('web reader rejects cross-origin chapters and same-origin chapters absent from this catalog', async () => {
  const { api, identity } = sourceApi(async (url) => ({ url, html: catalogHtml }));
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const foreignChapter = identity.sourceRef('web', 'https://other.example/1_1346/1304104.html');
  const unknownChapter = identity.sourceRef('web', 'https://www.biquge5.com/1_1346/not-in-catalog.html');
  await assert.rejects(api.webReaderChapter(book.id, foreignChapter, '第一章'), /不在同一网站/);
  await assert.rejects(api.webReaderChapter(book.id, unknownChapter, '第一章'), /不属于此小说/);
});

test('web reader merges same-chapter pages and never returns partial text after page two fails', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    if (url === chapterUrl) return { url, html: chapterHtml(firstCatalogTitle, secondChapterPageUrl) };
    if (url === secondChapterPageUrl) {
      if (requests.filter((request) => request === secondChapterPageUrl).length > 1) throw new Error('second page failed');
      return { url, html: chapterHtml(firstCatalogTitle) };
    }
    return { url, html: catalogHtml };
  });
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const chapterId = (await api.webBookCatalog(book.id)).chapters[0].id;
  const merged = await api.webReaderChapter(book.id, chapterId, '备用章节名');
  assert.ok(merged.text.includes(longText));
  assert.ok(merged.text.includes('\n\n'));
  await assert.rejects(api.webReaderChapter(book.id, chapterId, '备用章节名'), /second page failed/);
});

test('web reader stops a repeated pagination URL instead of returning accumulated text', async () => {
  const loopParser = {
    canonicalWebUrl: (url) => new URL(url).href,
    parseWebCatalog: () => ({ title: '循环书', author: '', chapters: [{ url: chapterUrl, title: firstCatalogTitle }], pageUrls: [] }),
    parseWebChapter: (_html, url) => ({ title: firstCatalogTitle, text: longText, nextPageUrl: url === chapterUrl ? secondChapterPageUrl : chapterUrl }),
  };
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    return { url, html: catalogHtml };
  }, loopParser);
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const chapterId = (await api.webBookCatalog(book.id)).chapters[0].id;
  await assert.rejects(api.webReaderChapter(book.id, chapterId, '第一章'), /分页重复/);
  assert.deepEqual(requests.slice(-2), [chapterUrl, secondChapterPageUrl]);
});

test('web reader rejects a body whose chapter ordinal differs from the catalog', async () => {
  const requests = [];
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    return { url, html: url === chapterUrl ? chapterHtml('第一百十九回 另一回正文') : catalogHtml };
  });
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const chapterId = (await api.webBookCatalog(book.id)).chapters[0].id;
  await assert.rejects(api.webReaderChapter(book.id, chapterId, firstCatalogTitle), /正文章节与目录不一致/);
  assert.ok(requests.includes(chapterUrl));
});

test('web reader accepts Arabic and Chinese ordinals with decorative book names in the body title', async () => {
  const decorated = '《三国演义》 第1回 宴桃园豪杰三结义 斩黄巾英雄首立功 - 三国演义';
  const { api } = sourceApi(async (url) => ({ url,
    html: url === chapterUrl ? chapterHtml(decorated) : catalogHtml }));
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const chapterId = (await api.webBookCatalog(book.id)).chapters[0].id;
  const chapter = await api.webReaderChapter(book.id, chapterId, firstCatalogTitle);
  assert.ok(chapter.text.includes(longText));
  assert.equal(chapter.title, decorated);
});

test('webBookCatalog uses validated native HTML directly without requesting a WebView snapshot', async () => {
  let nativeCalls = 0;
  let webViewCalls = 0;
  const { api } = sourceApi(async () => { webViewCalls++; throw new Error('unexpected WebView read'); }, undefined,
    async (url, signal, timeoutMs) => {
      nativeCalls++;
      assert.ok([baseUrl, 'https://www.biquge5.com/1_1346/index_2.html'].includes(url));
      assert.equal(signal, undefined);
      assert.equal(timeoutMs, 8000);
      return catalogHtml;
    });
  const book = api.webBookFromUrl(baseUrl);
  const catalog = await api.webBookCatalog(book.id);
  assert.equal(catalog.chapters.length, 100);
  assert.equal(nativeCalls, 2);
  assert.equal(webViewCalls, 0);
  const chapterId = catalog.chapters[0].id;
  // Both directory and chapter HTML may be read without launching a WebView.
  const direct = sourceApi(async () => { throw new Error('unexpected WebView read'); }, undefined,
    async (url) => url === chapterUrl ? chapterHtml(firstCatalogTitle) : catalogHtml);
  const chapter = await direct.api.webReaderChapter(book.id, chapterId, firstCatalogTitle);
  assert.ok(chapter.text.includes(longText));
});

test('invalid static chapter HTML falls back to rendered WebView DOM and validates it', async () => {
  let webViewCalls = 0;
  const { api } = sourceApi(async (url) => {
    if (url === chapterUrl) webViewCalls++;
    return { url, html: url === chapterUrl ? chapterHtml(firstCatalogTitle) : catalogHtml };
  }, undefined, async () => '<html><body><h1>正在加载</h1><div id="content">脚本壳</div></body></html>');
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const chapterId = (await api.webBookCatalog(book.id)).chapters[0].id;
  const chapter = await api.webReaderChapter(book.id, chapterId, firstCatalogTitle);
  assert.ok(chapter.text.includes(longText));
  assert.equal(webViewCalls, 1);
});

test('cancelled native reads do not fall back to WebView', async () => {
  const controller = new AbortController();
  let webViewCalls = 0;
  const { api } = sourceApi(async () => {
    webViewCalls++;
    return { url: chapterUrl, html: chapterHtml(firstCatalogTitle) };
  }, undefined, async (url) => {
    if (url !== chapterUrl) return catalogHtml;
    controller.abort();
    throw new Error('下载已取消');
  });
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const chapterId = (await api.webBookCatalog(book.id)).chapters[0].id;
  await assert.rejects(api.webReaderChapter(book.id, chapterId, firstCatalogTitle, controller.signal), /下载已取消/);
  assert.equal(webViewCalls, 0);
});

test('web reader rejects a login heading for a non-ordinal preface chapter', async () => {
  const prefaceParser = {
    canonicalWebUrl: (url) => new URL(url).href,
    parseWebCatalog: () => ({ title: '测试小说', author: '', chapters: [{ url: chapterUrl, title: '楔子' }], pageUrls: [] }),
    parseWebChapter: () => ({ title: '登录', text: longText }),
  };
  const { api } = sourceApi(async (url) => ({ url, html: catalogHtml }), prefaceParser);
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const chapterId = (await api.webBookCatalog(book.id)).chapters[0].id;
  await assert.rejects(api.webReaderChapter(book.id, chapterId, '楔子'), /正文章节与目录不一致/);
  assert.equal(api.webChapterTitleMatches('前言', '前 言'), true);
  assert.equal(api.webChapterTitleMatches('前言', '登录'), false);
});

test('a directory page with a different title fails before the catalog is cached', async () => {
  const requests = [];
  const mismatched = catalogHtml.replace('property="og:novel:book_name" content="三国演义"',
    'property="og:novel:book_name" content="另一本书"');
  const { api } = sourceApi(async (url) => {
    requests.push(url);
    return { url, html: url === 'https://www.biquge5.com/1_1346/index_2.html' ? mismatched : catalogHtml };
  });
  await assert.rejects(api.inspectWebCatalog({ url: baseUrl, html: catalogHtml }), /目录分页书名不一致/);
  const id = api.webBookFromUrl(baseUrl).id;
  await assert.rejects(api.webBookCatalog(id), /目录分页书名不一致/);
  assert.equal(requests.filter((url) => url === baseUrl).length, 1);
});

test('chapter entry validates catalog membership and opens the selected rendered chapter, not chapter one', async () => {
  const currentUrl = 'https://example.org/book/2.html';
  const directory = 'https://example.org/book/';
  const requests = [];
  const catalog = `<h1>测试书</h1><div id="list"><a href="1.html">第一章 开始</a><a href="2.html">第二章 继续</a></div>`;
  const { api, identity } = sourceApi(async (url) => {
    requests.push(url);
    if (url !== directory) throw new Error('must reuse selected chapter DOM');
    return { url, html: catalog };
  });
  assert.equal(typeof api.inspectWebResource, 'function');
  const entry = await api.inspectWebResource({ url: currentUrl,
    html: `${chapterHtml('第二章 继续')}<nav><a href="/book/">返回目录</a><a href="https://foreign.example/">目录</a></nav>` });
  assert.equal(entry.book.id, identity.sourceRef('web', directory));
  assert.equal(entry.chapterIndex, 1);
  assert.equal(entry.initialChapter.title, '第二章 继续');
  assert.ok(entry.initialChapter.text.includes(longText));
  assert.equal(entry.catalog.chapters.length, 2);
  assert.deepEqual(requests, [directory]);
});

test('DiyiZhan chapter entry ignores overlays, follows its numeric catalog pages, and merges chapter pages', async () => {
  const directory = 'https://www.diyizhan.org/index/2850/';
  const chapterUrl = 'https://www.diyizhan.org/book/2850/327598.html';
  const secondChapterPage = 'https://www.diyizhan.org/book/2850/327598_2.html';
  const chapterPages = [
    [
      { url: 'https://www.diyizhan.org/book/2850/327596.html', title: '第701章 第一章测试' },
      { url: 'https://www.diyizhan.org/book/2850/327597.html', title: '第702章 第二章测试' },
    ],
    [
      { url: chapterUrl, title: '第703章 测试章节' },
      { url: 'https://www.diyizhan.org/book/2850/327599.html', title: '第704章 第四章测试' },
    ],
    [
      { url: 'https://www.diyizhan.org/book/2850/327600.html', title: '第705章 第五章测试' },
      { url: 'https://www.diyizhan.org/book/2850/327601.html', title: '第706章 第六章测试' },
    ],
  ];
  const pageUrl = (page) => page === 1 ? directory : `${directory}${page}/`;
  const optionHtml = Array.from({ length: 3 }, (_, index) => {
    const page = index + 1;
    const value = pageUrl(page).replace(directory, '/index/2850/');
    return `<option value="${value}">${page}</option>`;
  }).join('');
  const catalogPage = (page) => {
    const previousUrl = page === 2 ? '/index/2850/' : `/index/2850/${page - 1}/`;
    const previous = page > 1 ? `<a href="${previousUrl}">上一页</a>` : '';
    const next = page < 3 ? `<a href="/index/2850/${page + 1}/">下一页</a>` : '';
    const links = chapterPages[page - 1].map(({ url, title }) =>
      `<a href="${new URL(url).pathname}" title="${title}"><span>${title}</span></a>`).join('');
    return `<html><head><title>神秘复苏最新章节目录_第一站</title></head><body>
      <section class="alice-index-card"><div class="alice-index-head"><h1>神秘复苏</h1></div></section>
      <section class="alice-index-card alice-index-list-card"><div class="alice-index-title"><h2>章节目录</h2>
        <div class="alice-index-pager">${previous}<select id="indexselect">${optionHtml}</select>${next}</div>
      </div><div class="alice-index-list">${links}</div></section>
      <div class="alice-age-gate show" role="dialog" aria-modal="true"><h2>人机验证</h2><p>请完成验证后继续。</p>
        <a href="/book/2850/999999.html">第999章 弹窗伪章节</a></div></body></html>`;
  };
  const longBody = '这是章节正文内容，用来验证弹窗不会污染正文，并且章节分页可以完整合并。'.repeat(3);
  const bodyPage = (page) => {
    const title = `第703章 测试章节（${page}/2）`;
    const next = page === 1
      ? `<a id="linkNext" href="${new URL(secondChapterPage).pathname}">下一页</a>`
      : '<a href="/book/2850/327599.html">下一章</a>';
    const text = page === 1 ? '正文第一页。' : '正文第二页。';
    return `<html><head><title>${title} - 神秘复苏</title></head><body>
      <article id="acontent" class="alice-reader-card"><div class="fullbar"><span>背景色：</span><span>字体：</span></div>
        <header class="alice-reader-head"><h1>${title}</h1><p>神秘复苏 · 佛前献花 · ${page} / 2</p></header>
        <div id="rtext" class="readcontent alice-reader-content"><p>${text}${longBody}</p></div>
        <nav class="alice-reader-nav">${next}</nav></article>
      <a href="/index/2850/">目录</a><div class="alice-age-gate show" role="dialog"><p>年龄验证弹窗内容。</p></div>
    </body></html>`;
  };
  const documents = new Map(chapterPages.map((_, index) => [pageUrl(index + 1), catalogPage(index + 1)]));
  documents.set(chapterUrl, bodyPage(1));
  documents.set(secondChapterPage, bodyPage(2));
  const requests = [];
  const { api, identity } = sourceApi(async (url) => {
    requests.push(url);
    if (!documents.has(url)) throw new Error(`unexpected page request: ${url}`);
    return { url, html: documents.get(url) };
  });

  const entry = await api.inspectWebResource({ url: chapterUrl, html: bodyPage(1) });
  assert.equal(entry.book.id, identity.sourceRef('web', directory));
  assert.equal(entry.chapterIndex, 2);
  assert.equal(entry.catalog.chapters.length, 6);
  assert.equal(entry.initialChapter.title, '第703章 测试章节');
  assert.ok(entry.initialChapter.text.includes('正文第一页。'));
  assert.ok(entry.initialChapter.text.includes('正文第二页。'));
  assert.ok(!entry.initialChapter.text.includes('背景色'));
  assert.ok(!entry.initialChapter.text.includes('年龄验证'));
  assert.ok(!entry.catalog.chapters.some(({ title }) => title.includes('弹窗伪章节')));
  assert.ok(!requests.includes(chapterUrl));
  assert.ok(requests.includes(secondChapterPage));
});

test('chapter entry refuses same-title chapters absent from the discovered catalog', async () => {
  const { api } = sourceApi(async (url) => ({ url, html:
    '<h1>其他书</h1><div id="list"><a href="10.html">第一章</a><a href="20.html">第二章</a></div>' }));
  await assert.rejects(api.inspectWebResource({ url: 'https://example.org/book/2.html',
    html: `${chapterHtml('第二章')}<a href="/book/">目录</a>` }), /无法确认当前章节属于/);
});

test('chapter entry refuses URL membership when the actual chapter title differs', async () => {
  const { api } = sourceApi(async (url) => ({ url, html:
    '<h1>测试书</h1><div id="list"><a href="1.html">第一章</a><a href="2.html">第二章</a></div>' }));
  await assert.rejects(api.inspectWebResource({ url: 'https://example.org/book/2.html',
    html: `${chapterHtml('第三章')}<a href="/book/">目录</a>` }), /无法确认当前章节属于/);
});

test('chapter entry does not follow foreign catalog hints or guess a catalog from the URL', async () => {
  let calls = 0;
  const { api } = sourceApi(async () => { calls++; throw new Error('unexpected request'); });
  await assert.rejects(api.inspectWebResource({ url: 'https://example.org/book/2.html',
    html: `${chapterHtml('第二章')}<a href="https://foreign.example/book/">目录</a>` }), /未找到可验证的目录链接/);
  assert.equal(calls, 0);
});

test('resource inspection preserves directory entry without auto-selecting a chapter', async () => {
  const { api } = sourceApi(async (url) => ({ url, html: catalogHtml }));
  const entry = await api.inspectWebResource({ url: baseUrl, html: catalogHtml });
  assert.equal(entry.book.title, '三国演义');
  assert.equal(entry.chapterIndex, undefined);
  assert.equal(entry.initialChapter, undefined);
});

test('chapter entry never opens the first page when a continuation fails', async () => {
  const { api } = sourceApi(async (url) => {
    if (url.endsWith('2_2.html')) throw new Error('continuation unavailable');
    return { url, html: '<h1>测试书</h1><div id="list"><a href="1.html">第一章</a><a href="2.html">第二章</a></div>' };
  });
  await assert.rejects(api.inspectWebResource({ url: 'https://example.org/book/2.html',
    html: `${chapterHtml('第二章', '2_2.html')}<a href="/book/">目录</a>` }), /continuation unavailable/);
});

test('reader carries the declared first-page total when a later page omits its pager', async () => {
  const { api } = sourceApi(async (url) => ({ url, html: url === chapterUrl
    ? chapterHtml(`${firstCatalogTitle}（1/3）`, secondChapterPageUrl)
    : url === secondChapterPageUrl ? chapterHtml(firstCatalogTitle) : catalogHtml }));
  const book = await api.inspectWebCatalog({ url: baseUrl, html: catalogHtml });
  const chapter = (await api.webBookCatalog(book.id)).chapters[0];
  await assert.rejects(api.webReaderChapter(book.id, chapter.id, chapter.title), /分页.*完整|分页.*页数/);
});
