const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/biqugeParser.ts'), 'utf8');
const code = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText;
const helperCache = new Map();
function loadHelper(name) {
  if (helperCache.has(name)) return helperCache.get(name).exports;
  const result = { exports: {} };
  helperCache.set(name, result);
  const helperSource = fs.readFileSync(path.join(__dirname, '../src', `${name}.ts`), 'utf8');
  const helperCode = ts.transpileModule(helperSource, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(helperCode, { exports: result.exports, module: result, URL, TypeError, Error, Set, Map, Number, RegExp,
    require: (id) => id === './nativeHttp' ? { nativeRequestText: async () => { throw new Error('unexpected network'); } }
      : loadHelper(id.replace(/^\.\//, '')) });
  return result.exports;
}
const loaded = { exports: {} };
vm.runInNewContext(code, {
  exports: loaded.exports, module: loaded, URL, TypeError, Error, Set, Number, RegExp,
  require: (id) => loadHelper(id.replace(/^\.\//, '')),
});
const parser = loaded.exports;
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');

test('book URL mapping accepts only canonical same-site book and catalog paths', () => {
  assert.equal(parser.biqugeBookIdFromUrl('https://www.biquge5.com/1_1346/'), '1_1346');
  assert.equal(parser.biqugeBookIdFromUrl('http://biquge5.com/1_1346/index_2.html'), '1_1346');
  for (const url of [
    'https://evil.example/1_1346/', 'https://www.biquge5.com.evil/1_1346/',
    'https://www.biquge5.com:443/1_1346/', 'https://user@www.biquge5.com/1_1346/',
    'https://www.biquge5.com/1_1346/?x=1', 'https://www.biquge5.com/1_1346/#x',
    'https://www.biquge5.com/1_1346/../../2_3/',
  ]) assert.equal(parser.biqugeBookIdFromUrl(url), undefined);
  assert.equal(parser.biqugeBookUrl('1_1346'), 'https://www.biquge5.com/1_1346/');
  assert.equal(parser.biqugeChapterUrl('1_1346', '001'), 'https://www.biquge5.com/1_1346/001.html');
  assert.throws(() => parser.biqugeBookUrl('1_1346/../../2_3'));
  assert.throws(() => parser.biqugeChapterUrl('1_1346', '1.html'));
});

test('search fixture reads only book result cards, excluding latest chapter and navigation links', () => {
  const books = parser.parseBiqugeSearch(fixture('biquge-search.html'));
  const book = books.find((item) => item.rawId === '1_1346');
  assert.ok(book);
  assert.equal(book.title, '三国演义');
  assert.equal(book.author, '罗贯中');
  assert.ok(book.coverUrl.includes('/images/1/1346/1346s.jpg'));
  assert.ok(!books.some((item) => item.rawId === '1_1346/1304223'));
  assert.ok(!books.some((item) => item.title.includes('下一页')));
});

test('catalog fixture returns book_list2 chapter rows and bounded same-book pagination only', () => {
  const catalog = parser.parseBiqugeCatalog(fixture('biquge-catalog.html'), '1_1346');
  assert.equal(catalog.title, '三国演义');
  assert.equal(catalog.author, '罗贯中');
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.chapters.slice(0, 2))), [
    { rawId: '1304104', title: '第一回 宴桃园豪杰三结义 斩黄巾英雄首立功' },
    { rawId: '1304105', title: '第二回 张翼德怒鞭督邮 何国舅谋诛宦竖' },
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.pageUrls)), ['https://www.biquge5.com/1_1346/index_2.html']);
});

test('catalog ignores cross-book, foreign, out-of-range, and unrelated links', () => {
  const html = `<meta property="og:novel:book_name" content="测试书">
    <div class="book_list2"><a href="/1_1346/001.html">一</a><a href="/2_3/002.html">跨书</a>
      <a href="https://evil.example/1_1346/003.html">站外</a><a href="/1_1346/index_2.html">目录分页</a></div>
    <a class="page-link" href="/1_1346/index_2.html">2</a>
    <a class="page-link" href="/1_1346/index_201.html">201</a>
    <a class="page-link" href="//evil.example/1_1346/index_3.html">3</a>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseBiqugeCatalog(html, '1_1346'))), {
    title: '测试书', author: '', chapters: [{ rawId: '001', title: '一' }],
    pageUrls: ['https://www.biquge5.com/1_1346/index_2.html'],
  });
  assert.throws(() => parser.parseBiqugeCatalog('<div class="book_list2"><a href="/1_1346/1.html">一</a></div>', '1_1346'));
});

test('catalog resolves relative page hrefs against the current book catalog URL', () => {
  const html = `<meta property="og:novel:book_name" content="相对页书">
    <div class="book_list2"><a href="001.html">第一章</a></div>
    <ul><li class="page-item"><a class="page-link" href="index_2.html">2</a></li></ul>`;
  const catalog = parser.parseBiqugeCatalog(html, '1_1346');
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.pageUrls)), ['https://www.biquge5.com/1_1346/index_2.html']);
});

test('search skips result entries containing replacement or private-use characters', () => {
  const html = `<div class="box hot"><div class="row"><dl>
    <dt><a href="/1_1/"><img src="/cover.jpg"></a></dt>
    <dd><h3><a href="/1_1/">正常书名</a></h3></dd><dd class="book_other">作者：<span>正常作者</span></dd></dl>
    <dl><dt><a href="/2_2/"><img src="/cover.jpg"></a></dt>
    <dd><h3><a href="/2_2/">损坏&#xE000;</a></h3></dd><dd class="book_other">作者：<span>作者</span></dd></dl>
    <dl><dt><a href="/3_3/"><img src="/cover.jpg"></a></dt>
    <dd><h3><a href="/3_3/">损坏&#xFFFD;</a></h3></dd><dd class="book_other">作者：<span>作者</span></dd></dl>
  </div></div>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseBiqugeSearch(html).map((book) => book.rawId))), ['1_1']);
});

test('chapter fixture keeps article text and excludes navigation and script content', () => {
  const chapter = parser.parseBiqugeChapter(fixture('biquge-chapter.html'), '1_1346', '1304104', '备用标题');
  assert.equal(chapter.title, '第一回 宴桃园豪杰三结义 斩黄巾英雄首立功');
  assert.ok(chapter.text.length > 0);
  assert.ok(!chapter.text.includes('ddfirst'));
  assert.ok(!chapter.text.includes('下一章'));
});

test('chapter supports explicit same-book pagination and rejects next-chapter or unsafe links', () => {
  const html = `<html><head><script><html><head>伪正文</head></html></script></head><body>
    <h1>第三章 标题-《小说》</h1><article><p>正文一</p><p>正文二<br>续行</p>
      <div class="ad-banner">广告内容</div><div class="catalog">目录不要</div></article>
    <a id="next" href="/2_3/1304104_2.html">下一页</a>
    <a id="nextpage" href="/1_1346/1304105.html">下一页</a>
    <a id="nextpage" href="https://evil.example/1_1346/1304104_2.html">下一页</a>
    <a id="nextpage" href="/1_1346/1304104_51.html">下一页</a>
    <a id="next" href="/1_1346/1304105.html">下一章</a></body></html>`;
  const chapter = parser.parseBiqugeChapter(html, '1_1346', '1304104', '备份');
  assert.equal(chapter.title, '第三章 标题');
  assert.match(chapter.text, /正文一[\s\S]*正文二\n续行/);
  assert.ok(!chapter.text.includes('伪正文'));
  assert.ok(!chapter.text.includes('广告内容'));
  assert.ok(!chapter.text.includes('目录不要'));
  assert.equal(chapter.nextPageUrl, undefined);
  const paged = parser.parseBiqugeChapter(html.replace('<a id="next" href="/2_3/1304104_2.html">下一页</a>',
    '<a id="nextpage" href="1304104_2.html">下一页</a>'), '1_1346', '1304104', '备份');
  assert.equal(paged.nextPageUrl, 'https://www.biquge5.com/1_1346/1304104_2.html');
});

test('id=next may label a same-chapter page as 下一章 and output remains canonical HTTPS', () => {
  const html = `<h1>第一回</h1><article><p>正文</p></article>
    <a id="next" href="http://biquge5.com/1_1346/1304104_2.html">下一章</a>`;
  const chapter = parser.parseBiqugeChapter(html, '1_1346', '1304104', '备用');
  assert.equal(chapter.nextPageUrl, 'https://www.biquge5.com/1_1346/1304104_2.html');
});

test('chapter pagination labels are removed from h1 and body page-number lines', () => {
  const html = `<h1>第一回 宴桃园（1/2）-《三国演义》</h1><article><p>正文开始</p>
    <p>第(1/2)页</p><p>正文继续</p></article>`;
  const chapter = parser.parseBiqugeChapter(html, '1_1346', '1304104', '备用标题');
  assert.equal(chapter.title, '第一回 宴桃园');
  assert.equal(chapter.text, '正文开始\n\n正文继续');
});

test('chapter rejects empty or damaged text and validates raw IDs before parsing', () => {
  assert.throws(() => parser.parseBiqugeChapter('<h1>空</h1><article> \n </article>', '1_1346', '1', '备用'));
  assert.throws(() => parser.parseBiqugeChapter('<h1>坏</h1><article>正文\uFFFD</article>', '1_1346', '1', '备用'));
  assert.throws(() => parser.parseBiqugeChapter('<h1>标题&#xE000;</h1><article>正文</article>', '1_1346', '1', '备用'));
  assert.throws(() => parser.parseBiqugeCatalog('<meta property="og:novel:book_name" content="书&#xFFFD;"><div class="book_list2"><a href="1.html">一</a></div>', '1_1346'));
  assert.throws(() => parser.parseBiqugeChapter('<h1>标题</h1><article>正文</article>', '1_1346/..', '1', '备用'));
});

test('chapter rejects verification and rate-limit interception pages', () => {
  assert.throws(() => parser.parseBiqugeChapter(
    '<h1>第一章 标题</h1><article>系统检测到异常访问，请输入验证码后再试。</article>', '1_1346', '1', '第一章 标题'), /验证码|拦截/);
  assert.throws(() => parser.parseBiqugeChapter(
    '<h1>第一章 标题</h1><article>正在验证浏览器，请稍候。</article>', '1_1346', '1', '第一章 标题'), /验证码|拦截/);
});
