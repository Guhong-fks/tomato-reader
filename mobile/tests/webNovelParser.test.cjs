const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/webNovelParser.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const loaded = { exports: {} };
vm.runInNewContext(code, {
  exports: loaded.exports, module: loaded, URL, TypeError, Error, Set, Number, RegExp,
  require: (id) => {
    const result = { exports: {} };
    const helperSource = fs.readFileSync(path.join(__dirname, '../src', `${id}.ts`), 'utf8');
    const helperCode = ts.transpileModule(helperSource, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(helperCode, { exports: result.exports, module: result, Set, Number, RegExp });
    return result.exports;
  },
});
const parser = loaded.exports;
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const prose = '夜色渐深，他沿着山路向前走去，终于看见远处亮起的灯火。'.repeat(5);
const chapterHtml = (controls = '', title = '第一章 山路') => `<h1>${title}</h1><div id="content"><p>${prose}</p></div>${controls}`;

test('chapter fallback ranks paragraph density over larger link-heavy wrappers', () => {
  const links = `<a href="other.html">${'其他章节链接'.repeat(60)}</a>`;
  const html = `<h1>第一章 山路</h1><main><div>${links.repeat(5)}</div>
    <section class="unknown-reader"><p>${prose}</p><p>${prose}山顶。</p></section></main>`;
  const chapter = parser.parseWebChapter(html, 'https://example.org/book/1.html', '备用');
  assert.equal(chapter.text, `${prose}\n\n${prose}山顶。`);
});

test('chapter body excludes hidden descendants, navigation links and advertising without losing inline prose', () => {
  const html = `<h1>第一章 山路</h1><div id="content"><p>${prose}<em>风声。</em><span>脚步。</span></p>
    <a href="2.html">下一章</a><div hidden>隐藏甲</div><div aria-hidden="true">隐藏乙</div>
    <div style="DISPLAY : none !important">隐藏丙</div><div style="visibility: hidden">隐藏丁</div>
    <div class="advertisement">广告甲</div><div role="navigation">返回目录</div>
    <p>请收藏本站，下载APP阅读更多。</p></div>`;
  assert.equal(parser.parseWebChapter(html, 'https://example.org/book/1.html', '备用').text, `${prose}风声。脚步。`);
  const hidden = `<section hidden><div id="content">${prose}隐藏全文</div></section><div class="plain"><p>${prose}</p></div>`;
  assert.equal(parser.parseWebChapter(hidden, 'https://example.org/book/1.html', '备用').text, prose);
});

test('chapter density fallback ignores age-gate and dialog overlays on directory pages', () => {
  const gate = 'This website contains material intended for adults. Please confirm your age before continuing. '.repeat(4);
  const html = `<h1>测试小说</h1><section class="alice-index-card">
    <h2>章节目录</h2><div class="alice-index-list">
      <a href="/book/1.html">第一章 开始</a><a href="/book/2.html">第二章 继续</a>
    </div></section><div class="alice-age-gate show" role="dialog" aria-modal="true">
      <h2>年龄验证</h2><p>${gate}</p><button>Enter</button></div>`;
  assert.throws(() => parser.parseWebChapter(html, 'https://example.org/index/1/', ''), /未识别到正文容器/);
});

test('chapter ignores verification copy inside an overlay when the underlying reader body is available', () => {
  const html = `<article><h1>第一章 山路</h1><div id="content"><p>${prose}</p></div></article>
    <div class="verification-modal" role="dialog" aria-modal="true"><h2>人机验证</h2><p>请完成验证后继续。</p></div>`;
  const chapter = parser.parseWebChapter(html, 'https://example.org/book/1.html', '备用');
  assert.equal(chapter.title, '第一章 山路');
  assert.equal(chapter.text, prose);
});

test('chapter extraction prefers the reader node over its article wrapper and controls', () => {
  const html = `<article id="acontent" class="alice-reader-card">
    <div class="fullbar"><span>背景色：</span><a>淡蓝海洋</a><span>字体：</span><a>很小</a></div>
    <header class="alice-reader-head"><h1>第一章 山路</h1><button>阅读设置</button></header>
    <div id="rtext" class="readcontent alice-reader-content"><p>${prose}</p><p>第二段正文。</p></div>
    <nav class="alice-reader-nav"><a href="1_2.html">下一页</a></nav>
  </article><div class="alice-age-gate show" role="dialog"><p>弹窗文字不属于章节。</p></div>`;
  const chapter = parser.parseWebChapter(html, 'https://example.org/book/1.html', '备用');
  assert.equal(chapter.title, '第一章 山路');
  assert.equal(chapter.text, `${prose}\n\n第二段正文。`);
  assert.equal(chapter.nextPageUrl, 'https://example.org/book/1_2.html');
});

test('chapter refuses ambiguous or unsupported next-page targets instead of returning a partial chapter', () => {
  for (const href of ['1_3.html', '1_1.html', '1.html', '2_2.html', '?page=2', '1_2.html?page=2',
    'javascript:nextPage()', '#page2', 'https://foreign.example/book/1_2.html', '/other/1_2.html']) {
    assert.throws(() => parser.parseWebChapter(chapterHtml(`<nav><a href="${href}">下一页</a></nav>`),
      'https://example.org/book/1.html', '备用'), /章节分页.*(?:完整|支持|顺序)/, href);
  }
  const next = parser.parseWebChapter(chapterHtml('<nav><a href="1_3.html">下一页</a></nav>'),
    'https://example.org/book/1_2.html', '备用');
  assert.equal(next.nextPageUrl, 'https://example.org/book/1_3.html');
  assert.equal(parser.parseWebChapter(chapterHtml('<a id="next" href="2.html">下一章</a>'),
    'https://example.org/book/1.html', '备用').nextPageUrl, undefined);
});

test('chapter title page counts must match URL position and a complete sequential continuation', () => {
  const url = 'https://example.org/book/1.html';
  for (const [html, pageUrl] of [
    [chapterHtml('', '第一章 山路（1/2）'), url],
    [chapterHtml('', '第一章 山路（2/3）'), url],
    [chapterHtml('', '第一章 山路（3/2）'), 'https://example.org/book/1_3.html'],
    [chapterHtml('<a href="1_2.html">下一页</a>', '第一章 山路（1/1）'), url],
    [chapterHtml('<a href="1_2.html">下一页</a>', '第一章 山路（1/51）'), url],
    [`<title>第一章 山路（1/3）_书</title>${chapterHtml('<a href="1_2.html">下一页</a>', '第一章 山路（1/2）')}`, url],
    [chapterHtml('', '第一章 山路（0/2）'), url],
  ]) assert.throws(() => parser.parseWebChapter(html, pageUrl, '备用'), /章节分页/, pageUrl);
  const final = parser.parseWebChapter(chapterHtml('', '第一章 山路 第(2/2)页'),
    'https://example.org/book/1_2.html', '备用');
  assert.equal(final.title, '第一章 山路');
  assert.equal(final.nextPageUrl, undefined);
});

test('chapter detects unlabeled page evidence and script-only controls without silently stopping', () => {
  const url = 'https://example.org/book/1.html';
  for (const controls of ['<button onclick="next()">下一页</button>', '<a onclick="next()">下一页</a>',
    '<div class="pagination"><a href="?page=2">2</a></div>', '<p>本章未完，请点击下一页继续阅读。</p>',
    '<a href="1_3.html">3</a>']) {
    assert.throws(() => parser.parseWebChapter(chapterHtml(controls), url, '备用'), /章节分页/, controls);
  }
  assert.equal(parser.parseWebChapter(chapterHtml('<div class="pagination"><a href="1_2.html">2</a></div>'),
    url, '备用').nextPageUrl, 'https://example.org/book/1_2.html');
  assert.equal(parser.parseWebChapter(chapterHtml('<div hidden><a href="?page=2">下一页</a></div>'),
    url, '备用').nextPageUrl, undefined);
  assert.throws(() => parser.parseWebChapter(chapterHtml('<a href="1_51.html">下一页</a>'),
    'https://example.org/book/1_50.html', '备用'), /章节分页/);
});

test('chapter exposes pageNumber and pageCount for cross-page completeness validation', () => {
  const first = parser.parseWebChapter(chapterHtml('<a href="1_2.html">下一页</a>', '第一章 山路（1/3）'),
    'https://example.org/book/1.html', '备用');
  assert.equal(first.pageNumber, 1);
  assert.equal(first.pageCount, 3);
  const second = parser.parseWebChapter(chapterHtml(), 'https://example.org/book/1_2.html', '备用');
  assert.equal(second.pageNumber, 2);
  assert.equal(second.pageCount, undefined);
  const last = parser.parseWebChapter(chapterHtml('', '第一章 山路（3/3）'), 'https://example.org/book/1_3.html', '备用');
  assert.equal(last.pageNumber, 3);
  assert.equal(last.pageCount, 3);
});

test('chapter preserves inline prose anchors but removes standalone link navigation', () => {
  const html = `<h1>第一章 山路</h1><div id="content"><p>${prose}<a href="/glossary.html">山口</a>就在眼前。</p>
    <p>他看见<a href="/name.html">小王</a>。</p>
    <div><a href="previous.html">上一章</a> <a href="catalog.html">返回目录</a></div></div>`;
  assert.equal(parser.parseWebChapter(html, 'https://example.org/book/1.html', '备用').text, `${prose}山口就在眼前。\n\n他看见小王。`);
});

test('ordinary Biquge single-page fixture layout stays readable and ambiguous Tianya next-page controls stay explicit', () => {
  for (const [name, url] of [
    ['biquge-chapter.html', 'https://www.biquge5.com/1_1346/1304104.html'],
    ['tianya-chapter.html', 'https://www.tianyabooks.com/cn/laoshe22/94164.html'],
  ]) {
    // These structural fixtures deliberately truncate prose below the web parser's 80-character minimum.
    const html = fixture(name).replace('这是保留网站结构的测试正文。', prose)
      .replace('假若我姑母和我大姐的婆母现在还活着，测试正文。', prose);
    if (name === 'tianya-chapter.html') {
      // Tianya labels its next chapter 下一页: only its native adapter has enough catalog context to disambiguate.
      assert.throws(() => parser.parseWebChapter(html, url, '第一章'), /章节分页/);
      continue;
    }
    const chapter = parser.parseWebChapter(html, url, '第一章');
    assert.ok(chapter.text.length >= 80, name);
    assert.equal(chapter.nextPageUrl, undefined, name);
  }
});

test('canonicalWebUrl normalizes safe HTTP(S), strips fragments, and resolves relative URLs', () => {
  assert.equal(parser.canonicalWebUrl('../chapter.html#part', 'https://example.org/book/catalog.html'), 'https://example.org/chapter.html');
  assert.equal(parser.canonicalWebUrl('http://example.org:80/a'), 'http://example.org/a');
  assert.equal(parser.canonicalWebUrl('https://example.org:443/a'), 'https://example.org/a');
  for (const url of [
    'javascript:alert(1)', 'file:///etc/passwd', 'https://user:pw@example.org/a',
    'http://localhost/a', 'https://sub.localhost/a', 'http://127.0.0.1/a', 'http://10.2.3.4/a',
    'http://192.168.1.2/a', 'http://[::1]/a', 'http://169.254.1.1/a',
    'https://example.org:8443/a', 'http://example.org:443/a',
  ]) assert.throws(() => parser.canonicalWebUrl(url), undefined, url);
  assert.throws(() => parser.canonicalWebUrl('/chapter.html', 'http://127.0.0.1/book/'));
  assert.throws(() => parser.canonicalWebUrl(`https://example.org/${'x'.repeat(1540)}`));
});

test('catalog recognizes the real Biquge catalog fixture and its complete chapter cluster', () => {
  const catalog = parser.parseWebCatalog(fixture('biquge-catalog.html'), 'https://www.biquge5.com/1_1346/');
  assert.equal(catalog.title, '三国演义');
  assert.equal(catalog.author, '罗贯中');
  assert.ok(catalog.chapters.length >= 100);
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.chapters.slice(0, 2))), [
    { url: 'https://www.biquge5.com/1_1346/1304104.html', title: '第一回 宴桃园豪杰三结义 斩黄巾英雄首立功' },
    { url: 'https://www.biquge5.com/1_1346/1304105.html', title: '第二回 张翼德怒鞭督邮 何国舅谋诛宦竖' },
  ]);
  assert.ok(catalog.pageUrls.includes('https://www.biquge5.com/1_1346/index_2.html'));
});

test('catalog selects the chapter list and ignores recommendations, latest rows, nav, duplicate, and foreign links', () => {
  const html = `<html><head><meta property="og:novel:book_name" content="目录书">
    <meta property="og:novel:author" content="作者"></head><body>
    <nav><a href="/nav/1.html">第一章 导航误收</a></nav>
    <div id="latest"><a href="/book/9.html">第九章 最新章节重复</a></div>
    <div class="recommend"><a href="/recommend/3.html">第三章 推荐书</a></div>
    <div id="list"><ul><li><a href="1.html">第一章 开始</a></li>
      <li><a href="2.html">第二节 继续</a></li><li><a href="2.html">第二节 重复链接</a></li>
      <li><a href="https://evil.example/3.html">第三章 站外</a></li></ul></div>
    <a href="index_2.html">下一页</a></body></html>`;
  const catalog = parser.parseWebCatalog(html, 'https://example.org/book/catalog.html');
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.chapters)), [
    { url: 'https://example.org/book/1.html', title: '第一章 开始' },
    { url: 'https://example.org/book/2.html', title: '第二节 继续' },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.pageUrls)), ['https://example.org/book/index_2.html']);
});

test('known book_list2 wins over a wider container with separate latest-chapter links', () => {
  const html = `<meta property="og:novel:book_name" content="顺序书">
    <div class="outer"><div class="latest"><a href="9.html">第九章 最新</a><a href="8.html">第八章 最新</a></div>
      <div class="book_list2"><dl><dd><a href="1.html">第一章 正文一</a></dd>
        <dd><a href="2.html">第二章 正文二</a></dd><dd><a href="3.html">第三章 正文三</a></dd></dl></div></div>`;
  const catalog = parser.parseWebCatalog(html, 'https://example.org/book/');
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.chapters.map((chapter) => chapter.title))), [
    '第一章 正文一', '第二章 正文二', '第三章 正文三',
  ]);
});

test('catalog ignores login dialog h1, uses matching h2, and chooses the near-complete deeper chapter list', () => {
  const chapterLinks = [];
  for (let chapter = 1; chapter <= 120; chapter += 1) {
    chapterLinks.push(`<dd><a href="${chapter}.html">第${chapter}章 正文标题${chapter}</a></dd>`);
  }
  const outerExtras = [];
  for (let chapter = 201; chapter <= 215; chapter += 1) {
    outerExtras.push(`<a href="${chapter}.html">第${chapter}章 页面附加项</a>`);
  }
  const html = `<html><head><title>三国演义_罗贯中_在线阅读_九九藏书网</title></head><body>
    <form role="dialog" class="login-modal"><h1>登录九九藏书网</h1></form>
    <h2> 三国演义 </h2><div class="unclassified-wrapper"><div>${outerExtras.join('')}</div>
      <div class="small-card"><a href="301.html">第301章 孤立项一</a><a href="302.html">第302章 孤立项二</a></div>
      <section><dl>${chapterLinks.join('')}</dl></section></div></body></html>`;
  const catalog = parser.parseWebCatalog(html, 'https://example.org/novel/');
  assert.equal(catalog.title, '三国演义');
  assert.equal(catalog.chapters.length, 120);
  assert.equal(catalog.chapters[0].title, '第1章 正文标题1');
  assert.equal(catalog.chapters[119].title, '第120章 正文标题120');
});

test('hash-only pagination links are ignored rather than treated as unsupported next pages', () => {
  const html = `<meta property="og:novel:book_name" content="锚点书"><div id="list">
    <a href="1.html">第一章</a><a href="2.html">第二章</a></div>
    <div class="pagination"><a href="#page-2">2</a></div>`;
  const catalog = parser.parseWebCatalog(html, 'https://example.org/book/');
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.pageUrls)), []);
});

test('catalog follows the numeric index route and collects every page from its selector', () => {
  const options = Array.from({ length: 33 }, (_, index) => {
    const page = index + 1;
    const href = page === 1 ? '/index/2850/' : `/index/2850/${page}/`;
    return `<option value="${href}"${page === 15 ? ' selected' : ''}>${page}</option>`;
  }).join('');
  const chapters = Array.from({ length: 50 }, (_, index) => {
    const number = index + 701;
    const id = number + 326895;
    return `<a href="/book/2850/${id}.html" title="第${number}章 测试章节"><span>第${number}章 测试章节</span></a>`;
  }).join('');
  const gate = 'This website contains material intended for adults. Please confirm your age. '.repeat(4);
  const html = `<title>神秘复苏最新章节目录_第一站</title><section class="alice-index-card alice-index-list-card">
    <div class="alice-index-head"><h1>神秘复苏</h1><p>作者：佛前献花 · 共 1612 章</p></div>
    <div class="alice-index-title"><h2>章节目录</h2><div class="alice-index-pager">
      <a href="/index/2850/14/">上一页</a><select id="indexselect">${options}</select><a href="/index/2850/16/">下一页</a>
    </div></div><div class="alice-index-list">${chapters}</div></section>
    <div class="alice-age-gate show" role="dialog" aria-modal="true"><h2>年龄验证</h2><p>${gate}</p></div>`;
  const catalog = parser.parseWebCatalog(html, 'https://www.diyizhan.org/index/2850/15/');
  assert.equal(catalog.title, '神秘复苏');
  assert.equal(catalog.chapters.length, 50);
  assert.equal(catalog.chapters[0].title, '第701章 测试章节');
  assert.equal(catalog.pageUrls.length, 32);
  assert.ok(catalog.pageUrls.includes('https://www.diyizhan.org/index/2850/'));
  assert.ok(catalog.pageUrls.includes('https://www.diyizhan.org/index/2850/14/'));
  assert.ok(catalog.pageUrls.includes('https://www.diyizhan.org/index/2850/16/'));
  assert.ok(!catalog.pageUrls.includes('https://www.diyizhan.org/index/2850/15/'));
});

test('DiyiZhan catalog selects its chapter-list node, ignores an updated-chapter link, and skips disabled pagination', () => {
  const html = `<title>神秘复苏最新章节目录_第一站</title>
    <section class="alice-index-card"><h1>神秘复苏</h1></section>
    <section class="alice-index-card alice-index-list-card">
      <div class="alice-index-head"><a href="/book/2850/999999.html">第1612章 最新章节</a></div>
      <div class="alice-index-title"><h2>章节目录</h2><div class="alice-index-pager">
        <a href="javascript:void(0);">没有了</a>
        <select id="indexselect"><option value="/index/2850/" selected>1 - 50章</option>
          <option value="/index/2850/2/">51 - 100章</option></select>
        <a href="/index/2850/2/">下一页</a>
      </div></div>
      <div class="alice-index-list"><a href="/book/2850/326896.html">第1章 论坛里的鬼故事。</a>
        <a href="/book/2850/326897.html">第2章 临时讲课</a></div>
    </section>
    <div class="alice-age-gate show" role="dialog" aria-modal="true"><h2>年龄验证</h2>进入 Enter</div>`;

  const catalog = parser.parseWebCatalog(html, 'https://www.diyizhan.org/index/2850/');
  assert.equal(catalog.title, '神秘复苏');
  assert.equal(catalog.chapters.length, 2);
  assert.deepEqual(Array.from(catalog.chapters, (chapter) => chapter.title), ['第1章 论坛里的鬼故事。', '第2章 临时讲课']);
  assert.deepEqual(Array.from(catalog.pageUrls), ['https://www.diyizhan.org/index/2850/2/']);
});

test('catalog rejects search pages and pages without a multi-chapter catalog', () => {
  assert.throws(() => parser.parseWebCatalog(fixture('biquge-search.html'), 'https://www.biquge5.com/search.php?q=x'), /目录/);
  assert.throws(() => parser.parseWebCatalog('<h1>书</h1><div id="list"><a href="1.html">第一章</a></div>', 'https://example.org/book/'), /目录/);
  assert.throws(() => parser.parseWebCatalog('<div id="list"><a href="1.html">第一章</a><a href="2.html">第二章</a></div>', 'https://example.org/book/'), /书名/);
  assert.throws(() => parser.parseWebCatalog('<h1>书</h1><div id="list"><a href="1.html">第一章</a><a href="2.html">第二章</a></div><div class="pagination"><a href="?page=2">下一页</a></div>', 'https://example.org/book/'), /分页/);
});

test('chapter uses only the explicit reader container, preserves paragraphs, and detects a same-chapter page', () => {
  const longBody = '正文内容完整。'.repeat(20);
  const html = `<html><head><title>页面</title><script>广告伪正文</script></head><body>
    <h1>第一章 章节名（1/2）</h1><nav><p>导航不进正文</p></nav>
    <div id="content"><head><title>嵌套头部污染</title></head><p>${longBody}</p><p>第二段<br>换行</p>
      <div class="ad-slot">广告文本</div><div class="sponsor-banner">赞助商干扰</div>
      <div aria-label="广告推广">广告位干扰</div></div>
    <div id="recommend"><p>${longBody}</p></div>
    <a id="nextpage" href="catalog.html">目录</a>
    <a id="next" href="1304104_2.html">下一页</a>
    <a id="next1" href="1304105_2.html">下一章</a></body></html>`;
  const chapter = parser.parseWebChapter(html, 'https://example.org/book/1304104.html', '备用');
  assert.equal(chapter.title, '第一章 章节名');
  assert.ok(chapter.text.startsWith(`${longBody}\n\n第二段\n换行`));
  assert.ok(!chapter.text.includes('导航不进正文'));
  assert.ok(!chapter.text.includes('广告文本'));
  assert.ok(!chapter.text.includes('赞助商干扰'));
  assert.ok(!chapter.text.includes('广告位干扰'));
  assert.ok(!chapter.text.includes('广告伪正文'));
  assert.ok(!chapter.text.includes('嵌套头部污染'));
  assert.ok(!chapter.text.includes('下一页'));
  assert.equal(chapter.nextPageUrl, 'https://example.org/book/1304104_2.html');
});

test('chapter rejects CAPTCHA, short text, replacement characters, and private-use text', () => {
  const repeated = '足够长的正文内容。'.repeat(15);
  assert.throws(() => parser.parseWebChapter(`<title>安全验证</title><div id="content">${repeated}</div>`, 'https://example.org/1.html', '标题'), /验证码/);
  assert.throws(() => parser.parseWebChapter('<div id="content">太短</div>', 'https://example.org/1.html', '标题'), /过短/);
  assert.throws(() => parser.parseWebChapter(`<h1>标题</h1><div id="content">${repeated}�</div>`, 'https://example.org/1.html', '标题'), /无效字符/);
  assert.throws(() => parser.parseWebChapter(`<h1>标题</h1><div id="content">${repeated}&#xE000;</div>`, 'https://example.org/1.html', '标题'), /无效字符/);
});

test('chapter title ignores login modal h1 and preserves the actual chapter h2 over fallback', () => {
  const body = '正文段落足够长，用来确认解析器读取的是正文容器而不是弹窗内容。'.repeat(3);
  const html = `<form role="dialog" class="login-modal"><h1>登录九九藏书网</h1></form>
    <div id="content"><h2>第六章 真正的页面章节</h2><p>${body}</p></div>`;
  const chapter = parser.parseWebChapter(html, 'https://example.org/book/6.html', '目录中可能不一致的章节标题');
  assert.equal(chapter.title, '第六章 真正的页面章节');
  assert.ok(chapter.text.startsWith(body));
});

test('named content rules cover common novel-site and WordPress-family containers', () => {
  const cases = [
    ['<div class="showtxt">', '</div>'],
    ['<div id="htmlContent">', '</div>'],
    ['<article class="entry-content">', '</article>'],
    ['<div class="txtnav">', '</div>'],
  ];
  for (const [open, close] of cases) {
    const chapter = parser.parseWebChapter(`<h1>第一章 山路</h1>${open}<p>${prose}</p>${close}`,
      'https://example.org/book/1.html', '备用');
    assert.ok(chapter.text.includes('夜色渐深'), open);
  }
});

test('ad watermark and bare URL lines are stripped from recognized prose', () => {
  const html = `<h1>第一章 山路</h1><div id="content"><p>${prose}</p>
    <p>一秒记住【本站域名】，精彩小说无弹窗免费阅读！</p>
    <p>天才一秒记住本站地址：</p>
    <p>本书来自 APP，最新章节：第一章 山路</p>
    <p>https://www.example.com/books/1.html</p>
    <p>www.example.com</p>
    <p>手机用户请浏览 m.example.com 阅读</p></div>`;
  const chapter = parser.parseWebChapter(html, 'https://example.org/book/1.html', '备用');
  assert.ok(chapter.text.includes('夜色渐深'));
  assert.ok(!chapter.text.includes('一秒记住'));
  assert.ok(!chapter.text.includes('本书来自'));
  assert.ok(!chapter.text.includes('example.com'));
  assert.ok(!chapter.text.includes('手机用户请'));
});

test('a link-heavy named container loses to genuine prose containers', () => {
  const links = `<a href="x.html">${'章节导航链接'.repeat(40)}</a>`;
  const html = `<h1>第一章 山路</h1><div class="showtxt">${links.repeat(4)}</div>
    <section class="unknown-reader"><p>${prose}</p></section>`;
  const chapter = parser.parseWebChapter(html, 'https://example.org/book/1.html', '备用');
  assert.ok(chapter.text.includes('夜色渐深'));
  assert.ok(!chapter.text.includes('章节导航链接'));
});
