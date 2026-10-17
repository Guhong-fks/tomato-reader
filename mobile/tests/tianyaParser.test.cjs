const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const source = fs.readFileSync(path.join(__dirname, '../src/tianyaParser.ts'), 'utf8');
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
vm.runInNewContext(code, { exports: loaded.exports, module: loaded, URL, TypeError, Error, Set, Map, Number, RegExp,
  require: (id) => loadHelper(id.replace(/^\.\//, '')) });
const parser = loaded.exports;

function fixture(name) {
  return fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
}

test('index fixture extracts book, title, and author from the actual list DOM', () => {
  const books = parser.parseTianyaIndex(fixture('tianya-index.html'));
  assert.ok(books.some((book) => book.rawId === 'cn-laoshe22' && book.title === '正红旗下' && book.author === '老舍'));
  assert.ok(books.some((book) => book.rawId === 'cn-ljshiwuri' && book.title === '两京十五日' && book.author === '马伯庸'));
  assert.ok(!books.some((book) => book.rawId === 'cn-2' || book.title === '下一页'));
});

test('index only accepts book links in mulu-list and rejects foreign and malformed paths', () => {
  const html = `<div class="mulu-list"><ul>
    <li><a href="/cn/good_2/">作者：<b>书名</b></a></li>
    <li><a href="https://evil.example/cn/evil/">坏：站外</a></li>
    <li><a href="//evil.example/cn/evil/">坏：协议相对</a></li>
    <li><a href="/cn/3.html">坏：分页</a></li>
    <li><a href="/cn/a/b/">坏：多段</a></li>
  </ul></div><div class="nav-top"><a href="/cn/nav/">导航：误收</a></div>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseTianyaIndex(html))), [
    { rawId: 'cn-good_2', title: '书名', author: '作者' },
  ]);
});

test('catalog fixture pairs only chapter links under its dl/dd and keeps chapter ids', () => {
  const catalog = parser.parseTianyaCatalog(fixture('tianya-catalog.html'), 'cn-laoshe22');
  assert.equal(catalog.title, '正红旗下');
  assert.deepEqual(JSON.parse(JSON.stringify(catalog.chapters.slice(0, 3))), [
    { rawId: '94164', title: '第一章' },
    { rawId: '94165', title: '第二章' },
    { rawId: '94166', title: '第三章' },
  ]);
});

test('catalog rejects cross-book, off-site, page, and unrelated links', () => {
  const html = `<h1>《测试书》</h1><dl><dt>正文</dt>
    <dd><a href="001.html">第一章</a></dd>
    <dd><a href="/cn/other/002.html">跨书</a></dd>
    <dd><a href="https://evil.example/cn/test/003.html">站外</a></dd>
    <dd><a href="4.html?x=1">带参数</a></dd>
    <dd><a href="2.html">第二章</a></dd>
  </dl><a href="005.html">目录外</a>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseTianyaCatalog(html, 'cn-test'))), {
    title: '测试书', chapters: [{ rawId: '001', title: '第一章' }, { rawId: '2', title: '第二章' }],
  });
});

test('catalog parses mulu-list and idx-list chapters with book-path validation', () => {
  const html = `<h1>《列表书》</h1><div class="mulu-list"><a href="000.html">序章</a>
    <a href="/cn/test/001.html">第一章</a><a href="/cn/elsewhere/002.html">跨书</a>
    <a href="https://evil.example/cn/test/003.html">站外</a></div>
    <ul class="idx-list"><li><a href="/cn/test/004.html">第四章</a></li></ul>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseTianyaCatalog(html, 'cn-test'))), {
    title: '列表书', chapters: [
      { rawId: '000', title: '序章' }, { rawId: '001', title: '第一章' }, { rawId: '004', title: '第四章' },
    ],
  });
});

test('catalog rejects an empty title or an empty chapter list', () => {
  assert.throws(() => parser.parseTianyaCatalog('<dl><dd><a href="001.html">第一章</a></dd></dl>', 'cn-test'), /目录缺少/);
  assert.throws(() => parser.parseTianyaCatalog('<h1>空书</h1><dl><dt>正文</dt></dl>', 'cn-test'), /目录缺少/);
});

test('chapter extracts paragraphs from content and ignores scripts, navigation, and ads', () => {
  const html = `<html><head><title>页面标题</title><script>广告脚本内容</script></head><body>
    <nav><p>上一章</p></nav><div class="ad"><p>广告文本</p></div>
    <div class="neirong"><h1>第三章 风雨</h1><p>正文第一段。</p><p>正文<b>第二</b>段。</p>
      <div class="catalog"><p>章节目录</p></div><script><p>脚本伪正文</p></script>
    </div><p>页面外围文字</p></body></html>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseTianyaChapter(html, '备用标题'))), {
    title: '第三章 风雨', text: '正文第一段。\n\n正文第二段。',
  });
});

test('chapter preserves br paragraph boundaries, recognizes class article, and decodes entities once', () => {
  const html = `<div class="article"><h1>第四章</h1><p>第一段<br><br>第二段 &amp;lt;标签</p></div>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseTianyaChapter(html, '备用'))), {
    title: '第四章', text: '第一段\n\n第二段 &lt;标签',
  });
});

test('chapter fixture reads the real chapter page paragraphs under #main', () => {
  const chapter = parser.parseTianyaChapter(fixture('tianya-chapter.html'), '备用标题');
  assert.equal(chapter.title, '第一章');
  assert.ok(chapter.text.startsWith('假若我姑母和我大姐的婆母现在还活着'));
  assert.ok(!chapter.text.includes('728x90.js'));
});

test('chapter uses fallback title and throws when the content region has no paragraphs', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseTianyaChapter('<main><p>短正文</p></main>', '备用'))), {
    title: '备用', text: '短正文',
  });
  assert.throws(() => parser.parseTianyaChapter('<main><div class="ad"><p>广告</p></div></main>', '备用'), /未找到天涯书库章节正文/);
});

test('book URLs are restricted to Tianya book directory URLs and ids', () => {
  assert.equal(parser.tianyaBookIdFromUrl('https://www.tianyabooks.com/cn/laoshe22/'), 'cn-laoshe22');
  assert.equal(parser.tianyaBookIdFromUrl('http://tianyabooks.com/cn/laoshe22/'), 'cn-laoshe22');
  assert.equal(parser.tianyaBookIdFromUrl('https://tianyabooks.com/cn/laoshe22/index.html'), undefined);
  assert.equal(parser.tianyaBookIdFromUrl('https://evil.example/cn/laoshe22/'), undefined);
  assert.equal(parser.tianyaBookIdFromUrl('https://www.tianyabooks.com.evil.example/cn/a/'), undefined);
  assert.equal(parser.tianyaBookUrl('cn-laoshe22'), 'https://www.tianyabooks.com/cn/laoshe22/');
  assert.equal(parser.tianyaChapterUrl('cn-laoshe22', '94164'), 'https://www.tianyabooks.com/cn/laoshe22/94164.html');
  assert.throws(() => parser.tianyaBookUrl('../evil'), /无效/);
  assert.throws(() => parser.tianyaChapterUrl('cn-laoshe22', '../evil'), /无效/);
});

test('index page parser returns unique same-site pages 2 through 10 only', () => {
  const html = `<ul class="pagelist"><li><a href="1.html">1</a></li>
    <li><a href="2.html">2</a></li><li><a href="/cn/2.html">二</a></li>
    <li><a href="https://tianyabooks.com/cn/10.html">10</a></li>
    <li><a href="/cn/11.html">11</a></li><li><a href="https://evil.example/cn/3.html">站外</a></li>
    <li><a href="/cn/3.html?from=evil">带query</a></li></ul>
    <a href="/cn/4.html">分页容器外</a>`;
  assert.deepEqual(JSON.parse(JSON.stringify(parser.parseTianyaIndexPages(html))), [
    'https://www.tianyabooks.com/cn/2.html', 'https://www.tianyabooks.com/cn/10.html',
  ]);
});
