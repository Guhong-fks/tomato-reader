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
