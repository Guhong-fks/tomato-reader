const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { createSourceLoader } = require('./helpers/sourceLoader.cjs');

const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures/fsshu', name), 'utf8');
function loadSource(request) {
  return createSourceLoader(request, { AbortSignal })('fsshuSource');
}

test('fsshu book URLs and chapter identities are strict and source-bound', async () => {
  const source = loadSource(() => assert.fail('no network'));
  assert.equal(source.fsshuBookIdFromUrl('https://www.fsshu.com/biquge/1_1346/'), '1_1346');
  for (const url of ['https://evil.test/biquge/1_1346/', 'https://www.fsshu.com.evil.test/biquge/1_1346/',
    'https://user@www.fsshu.com/biquge/1_1346/', 'https://www.fsshu.com:444/biquge/1_1346/',
    'https://www.fsshu.com/biquge/1_1346/?x=1', 'https://www.fsshu.com/biquge/1_1346/c1304223.html']) {
    assert.equal(source.fsshuBookIdFromUrl(url), undefined);
  }
  await assert.rejects(source.fsshuChapter('2_4', '1_1346_c1304223', 'chapter'), /不属于/);
});

test('fsshu search accepts h3 book cards and ignores their latest chapter links', () => {
  const source = loadSource(() => assert.fail('no network'));
  const books = source.parseFsshuSearch(fixture('search.html'));
  const target = books.find(book => book.title === '三国演义');
  assert.ok(target);
  assert.equal(target.author, '罗贯中');
  assert.equal(target.id, 'fsshu~MV8xMzQ2');
  assert.equal(target.resourceUrl, 'https://www.fsshu.com/biquge/1_1346/');
  assert.ok(!books.some(book => book.id.includes('c1304223')));
  const malformed = '<dl><dt></dt><h3><a href="https://evil.test/biquge/1_1/">污染</a></h3></dl>';
  assert.equal(source.parseFsshuSearch(malformed).length, 0);
  assert.throws(() => source.parseFsshuSearch('<html>访问限制</html>'), /搜索页无效/);
});

test('fsshu catalog binds to its book, merges bounded pages, and prefixes chapter IDs with book ID', () => {
  const source = loadSource(() => assert.fail('no network'));
  const first = fixture('catalog.html');
  const second = fixture('catalog-page2.html');
  const catalog = source.parseFsshuCatalog('1_1346', [first, second]);
  assert.equal(catalog.title, '三国演义');
  assert.equal(catalog.author, '罗贯中');
  assert.equal(catalog.sourceId, 'fsshu');
  assert.equal(catalog.chapters.length, 120);
  assert.ok(catalog.chapters[0].title.startsWith('第一回'));
  assert.ok(catalog.chapters.at(-1).title.startsWith('第一百二十回'));
  assert.ok(catalog.chapters.some(chapter => chapter.id === 'fsshu~MV8xMzQ2X2MxMzA0MjIz'));
  assert.throws(() => source.parseFsshuCatalog('2_3', [first, second]), /不一致/);
  assert.throws(() => source.parseFsshuCatalog('1_1346', [first]), /分页不完整/);
  assert.throws(() => source.parseFsshuCatalog('1_1346', [first, second.replace('index_2.html">2', 'index_3.html">3')]), /分页/);
  assert.throws(() => source.parseFsshuCatalogPage('1_1346', first.replace('/biquge/1_1346/c1304104.html', '/biquge/2_3/c1304104.html')), /其他书籍/);
  assert.throws(() => source.parseFsshuCatalog('1_1346', [first, first.replace('第二回 张翼德', '坏\uFFFD 张翼德')]), /损坏/);
});

test('fsshu chapter matches catalog title and excludes page navigation and ad blocks', () => {
  const source = loadSource(() => assert.fail('no network'));
  const html = fixture('chapter.html');
  const chapter = source.parseFsshuChapter(html, '第一百二十回 荐杜预老将献新谋 降孙皓三分归一统', '1_1346', 'c1304223');
  assert.ok(chapter.text.length > 100);
  assert.ok(!chapter.text.includes('上一章') && !chapter.text.includes('存书签'));
  assert.throws(() => source.parseFsshuChapter(html, '第二回', '1_1346', 'c1304223'), /标题/);
  assert.throws(() => source.parseFsshuChapter(html.replace('<article', '<article').replace('</article>', '<div>坏\uE001</div></article>'),
    chapter.title, '1_1346', 'c1304223'), /损坏/);
  assert.throws(() => source.parseFsshuChapter(html.replace('</article>', '第(1/2)页</article>'),
    chapter.title, '1_1346', 'c1304223'), /分页/);
  assert.throws(() => source.parseFsshuChapter(html.replace('</article>', '</article><a href="/biquge/1_1346/c1304223_2.html">续页</a>'),
    chapter.title, '1_1346', 'c1304223'), /分页/);
});

test('fsshu live adapter fetches each recognized catalog page and propagates cancellation', async () => {
  const calls = [];
  const pages = [fixture('catalog.html'), fixture('catalog-page2.html')];
  const controller = new AbortController();
  const source = loadSource(async (url, signal) => { calls.push([url, signal]); return pages[calls.length - 1]; });
  const catalog = await source.fsshuCatalog('1_1346', controller.signal);
  assert.equal(catalog.chapters.length, 120);
  assert.deepEqual(calls.map(item => item[0]), ['https://www.fsshu.com/biquge/1_1346/', 'https://www.fsshu.com/biquge/1_1346/index_2.html']);
  assert.ok(calls.every(item => item[1] === controller.signal));
  let requests = 0;
  const cancelled = loadSource(async () => { requests++; controller.abort(); return pages[0]; });
  await assert.rejects(cancelled.fsshuCatalog('1_1346', controller.signal), /取消/);
  assert.equal(requests, 1);
});

test('fsshu catalog parses each fetched HTML page once and reuses its validated author', async () => {
  const pages = [fixture('catalog.html'), fixture('catalog-page2.html')];
  let requests = 0, parses = 0;
  const load = createSourceLoader(async () => pages[requests++], { AbortSignal });
  const tree = load('htmlTree');
  const parse = tree.parseHtml;
  tree.parseHtml = (...args) => { parses++; return parse(...args); };
  const catalog = await load('fsshuSource').fsshuCatalog('1_1346');
  assert.equal(catalog.author, '罗贯中');
  assert.equal(catalog.chapters.length, 120);
  assert.equal(requests, 2);
  assert.equal(parses, 2, 'each HTML response should be parsed only once');
});

test('fsshu search, catalog, and chapter stop before requests when already cancelled and after in-flight cancellation', async () => {
  const abortedBefore = new AbortController();
  abortedBefore.abort();
  let requests = 0;
  const noRequest = loadSource(async () => { requests++; throw new Error('unexpected request'); });
  await assert.rejects(noRequest.fsshuSearch('三国演义', abortedBefore.signal), /取消/);
  await assert.rejects(noRequest.fsshuCatalog('1_1346', abortedBefore.signal), /取消/);
  await assert.rejects(noRequest.fsshuChapter('1_1346', '1_1346_c1304104', '第一回', abortedBefore.signal), /取消/);
  assert.equal(requests, 0);

  for (const [invoke, response] of [
    [(source, signal) => source.fsshuSearch('三国演义', signal), fixture('search.html')],
    [(source, signal) => source.fsshuCatalog('1_1346', signal), fixture('catalog.html')],
    [(source, signal) => source.fsshuChapter('1_1346', '1_1346_c1304104', '第一回 宴桃园豪杰三结义 斩黄巾英雄首立功', signal), fixture('first-chapter.html')],
  ]) {
    const during = new AbortController();
    const source = loadSource(async () => { requests++; during.abort(); return response; });
    await assert.rejects(invoke(source, during.signal), /取消/);
  }
  assert.equal(requests, 3);
});

test('fsshu chapter fetch uses book-bound chapter URL and passes signal', async () => {
  let args;
  const controller = new AbortController();
  const source = loadSource(async (...values) => { args = values; return fixture('chapter.html'); });
  const chapter = await source.fsshuChapter('1_1346', '1_1346_c1304223', '第一百二十回 荐杜预老将献新谋 降孙皓三分归一统', controller.signal);
  assert.ok(chapter.text.length > 100);
  assert.equal(args[0], 'https://www.fsshu.com/biquge/1_1346/c1304223.html');
  assert.equal(args[1], controller.signal);
});

test('fsshu parses the actual first catalog chapter body', () => {
  const source = loadSource(() => assert.fail('no network'));
  const expected = '第一回 宴桃园豪杰三结义 斩黄巾英雄首立功';
  const chapter = source.parseFsshuChapter(fixture('first-chapter.html'), expected, '1_1346', 'c1304104');
  assert.match(chapter.title, /^第一回/);
  assert.ok(chapter.text.length > 100);
});
