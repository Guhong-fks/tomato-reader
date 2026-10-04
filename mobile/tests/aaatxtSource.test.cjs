const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

let responseHtml = '';
let lastRequest;
function load(relative, cache = new Map()) {
  if (cache.has(relative)) return cache.get(relative).exports;
  const module = { exports: {} }; cache.set(relative, module);
  const source = fs.readFileSync(path.join(__dirname, '../src', `${relative}.ts`), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
  vm.runInNewContext(code, { exports: module.exports, module, URL, TypeError, Error, Set, Map, Date, Math, encodeURIComponent, Uint8Array,
    require: (name) => name === './nativeHttp' ? { nativeRequestText: async (...args) => { lastRequest = args; return responseHtml; } } : load(name.replace(/^\.\//, ''), cache) });
  return module.exports;
}
const source = load('aaatxtSource');
const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures/aaatxt', name), 'utf8');
function serve(html) { responseHtml = html; }

test('book URL identity accepts only canonical same-site book paths', () => {
  assert.equal(source.aaatxtBookIdFromUrl('http://www.aaatxt.com/shu/5197.html'), '5197');
  assert.equal(source.aaatxtBookIdFromUrl('https://aaatxt.com/shu/5197.html'), '5197');
  for (const value of ['https://evil.test/shu/5197.html', 'https://www.aaatxt.com.evil.test/shu/5197.html', 'https://www.aaatxt.com/shu/5197.html?x=1', 'https://www.aaatxt.com/yuedu/5197_1.html', 'https://www.aaatxt.com:444/shu/5197.html']) assert.equal(source.aaatxtBookIdFromUrl(value), undefined);
});

test('search fixture extracts only book results from the search list', async () => {
  try {
    serve(fixture('search.html'));
    const books = await source.aaatxtSearch('三国演义');
    assert.equal(books.length, 2);
    assert.ok(books.every((book) => book.sourceId === 'aaatxt' && book.sourceName === '3A电子书' && book.resourceUrl.includes('/shu/')));
    assert.equal(books[0].author, '');
    assert.match(books[0].id, /^aaatxt~/);
  } finally { responseHtml = ''; }
});

test('GBK query bytes match Chinese, preserve ASCII, and reject unmappable characters', () => {
  assert.equal(source.encodeAaatxtKeyword('三国演义'), '%C8%FD%B9%FA%D1%DD%D2%E5');
  assert.equal(source.encodeAaatxtKeyword('A B'), 'A%20B');
  assert.throws(() => source.encodeAaatxtKeyword('😀'), /不支持的 GBK 字符/);
});

test('search rejects a challenge page instead of treating it as an empty result set', async () => {
  try { serve('<html><body>访问过于频繁，请稍后再试</body></html>'); await assert.rejects(source.aaatxtSearch('三国'), /搜索页无效/); }
  finally { responseHtml = ''; }
});

test('catalog fixture keeps source order and embeds book identity in chapter ids', async () => {
  try {
    serve(fixture('catalog.html'));
    const catalog = await source.aaatxtCatalog('5197');
    assert.equal(catalog.title, '书名');
    assert.deepEqual(JSON.parse(JSON.stringify(catalog.chapters.map((chapter) => chapter.title))), ['第1章', '第2章', '第3章']);
    assert.ok(catalog.chapters.every((chapter) => chapter.id.startsWith('aaatxt~')));
  } finally { responseHtml = ''; }
});

test('catalog refuses cross-book, foreign, and pagination-like links', async () => {
  try {
    serve('<p class="bookname">目录书</p><div class="booklist"><a href="/yuedu/2_1.html">跨书</a><a href="https://evil.test/yuedu/5197_2.html">外链</a><a href="/yuedu/5197_1.html">第一章</a></div><div class="pagelist"><a href="?page=2">2</a></div>');
    await assert.rejects(source.aaatxtCatalog('5197'), /分页/);
  } finally { responseHtml = ''; }
});

test('chapter parser keeps only valid paragraphs and binds chapter to its book', async () => {
  try {
    serve(fixture('chapter.html'));
    const controller = new AbortController();
    const chapter = await source.aaatxtChapter('5197', '5197_1', '备用标题', controller.signal);
    assert.equal(lastRequest[1], controller.signal);
    assert.equal(lastRequest[3].headers.Referer, 'http://www.aaatxt.com/shu/5197.html');
    assert.equal(chapter.title, '第1章 桃园结义');
    assert.match(chapter.text, /^话说天下大势，分久必合，合久必分。/);
    assert.ok(chapter.text.length >= 120);
    assert.ok(!chapter.text.includes('加入书签'));
    await assert.rejects(source.aaatxtChapter('8', '5197_1', '备用'), /不匹配/);
  } finally { responseHtml = ''; }
});

test('chapter title ordinal must match the catalog chapter number', async () => {
  try {
    serve(fixture('chapter.html'));
    await assert.rejects(source.aaatxtChapter('5197', '5197_2', '第2章'), /序号不匹配/);
  } finally { responseHtml = ''; }
});

test('chapter permits only the known same-book next-chunk link and rejects unknown continuation', async () => {
  try {
    serve(fixture('chapter.html'));
    assert.ok((await source.aaatxtChapter('5197', '5197_1', '备用标题')).text.length >= 120);
    serve(fixture('chapter.html').replace('/yuedu/5197_2.html', 'https://evil.test/yuedu/5197_2.html'));
    await assert.rejects(source.aaatxtChapter('5197', '5197_1', '备用标题'), /无法识别的后续页/);
    serve(fixture('chapter.html').replace('/yuedu/5197_2.html', '/yuedu/5197_3.html'));
    await assert.rejects(source.aaatxtChapter('5197', '5197_1', '备用标题'), /无法识别的后续页/);
  } finally { responseHtml = ''; }
});

test('chapter rejects short bodies and private-use text', async () => {
  try {
    serve('<div id="content" class="mc"><p class="title">三国演义-第1章</p><article>很短的正文。</article></div>');
    await assert.rejects(source.aaatxtChapter('5197', '5197_1', '备用'), /完整有效/);
    serve(fixture('chapter.html').replace('天下大势', '天下\ue000势'));
    await assert.rejects(source.aaatxtChapter('5197', '5197_1', '备用'), /完整有效/);
  } finally { responseHtml = ''; }
});

test('chapter parser rejects database failures, damaged text, and unrelated page content', async () => {
  try {
    for (const html of ['连接数据库失败', '<div id="content" class="mc"><p class="title">标题</p><article>坏字�</article></div>', '<div id="content" class="mc"><p class="title">标题</p><p>广告</p></div>']) {
      serve(html);
      await assert.rejects(source.aaatxtChapter('5197', '5197_1', '备用'), /无效|损坏|正文/);
    }
  } finally { responseHtml = ''; }
});
