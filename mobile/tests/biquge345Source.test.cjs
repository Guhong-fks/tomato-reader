const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures/biquge345', name + '.html'), 'utf8');
function load(request = () => assert.fail('unexpected network')) {
  const cache = new Map();
  const read = name => {
    if (cache.has(name)) return cache.get(name).exports;
    const module = { exports: {} }; cache.set(name, module);
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', name + '.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, URL, Error,
      require: id => id === './nativeHttp' ? { nativeRequestText: request } : read(id.slice(2)) });
    return module.exports;
  };
  return read('biquge345Source');
}
const firstTitle = '第001回 宴桃园豪杰三结义 斩黄巾英雄首立功';
const page = (text, next = '') => `<div id="neirong"><h1>${firstTitle}</h1><div id="txt">${text.repeat(30)}</div></div>${next}`;

test('biquge345 live search and complete 120-chapter directory bind the correct book and order', () => {
  const source = load();
  const books = source.parseBiquge345Search(fixture('search'));
  const book = books.find(item => item.title === '三国演义');
  assert.equal(book.author, '罗贯中');
  assert.equal(book.resourceUrl, 'https://www.xbiquge345.com/book/9655/');
  const catalog = source.parseBiquge345Catalog('9655', fixture('catalog'));
  assert.equal(catalog.chapters.length, 120);
  assert.equal(catalog.chapters[0].title, firstTitle);
  assert.equal(catalog.chapters[0].id, 'biquge345~OTY1NV81MDE3MjQz');
  assert.match(catalog.chapters.at(-1).title, /^第120回/);
  assert.throws(() => source.parseBiquge345Catalog('1346', fixture('catalog')), /不一致/);
  assert.throws(() => source.parseBiquge345Catalog('9655', fixture('catalog').replaceAll('/chapter/9655/5017243.html', '/chapter/7/5017243.html')), /跨书/);
});

test('biquge345 live first chapter uses the full title and excludes the site advertisement', () => {
  const parsed = load().parseBiquge345Chapter('9655', '5017243', 1, fixture('chapter'), firstTitle);
  assert.ok(parsed.text.length > 4000);
  assert.match(parsed.text, /话说天下大势/);
  assert.ok(!parsed.text.includes('一秒记住') && !parsed.text.includes('下一章'));
  assert.equal(parsed.nextUrl, undefined);
  assert.throws(() => load().parseBiquge345Chapter('9655', '5017243', 1, fixture('chapter'), '另一章'), /标题/);
  assert.throws(() => load().parseBiquge345Chapter('9655', '5017243', 1, page('错误\uE001'), firstTitle), /损坏/);
});

test('biquge345 POST search sends the upstream form and ignores malformed result cards', async () => {
  let args;
  const source = load(async (...values) => { args = values; return fixture('search'); });
  await source.biquge345Search(' 三国演义 ');
  assert.equal(args[0], 'https://www.xbiquge345.com/s.php');
  assert.equal(args[3].method, 'POST');
  assert.equal(args[3].body, 'type=articlename&s=%E4%B8%89%E5%9B%BD%E6%BC%94%E4%B9%89&submit=');
  assert.equal(args[3].credentials, 'include');
  assert.equal(source.parseBiquge345Search('<ul class="search"><li><span class="name"><a href="http://[">坏链接</a></span></li></ul>').length, 0);
});

test('biquge345 chapter pagination joins only consecutive pages of the same chapter', async () => {
  const calls = [];
  const source = load(async url => {
    calls.push(url);
    return calls.length === 1 ? page('第一页正文', '<a href="/chapter/9655/5017243_2.html">下一页</a>') : page('第二页正文');
  });
  const chapter = await source.biquge345Chapter('9655', '9655_5017243', firstTitle);
  assert.equal(calls.length, 2);
  assert.equal(calls[1], 'https://www.xbiquge345.com/chapter/9655/5017243_2.html');
  assert.ok(chapter.text.indexOf('第一页正文') < chapter.text.indexOf('第二页正文'));
  for (const href of ['/chapter/9655/9_2.html', '/chapter/9655/5017243_3.html', 'https://evil.test/chapter/9655/5017243_2.html']) {
    assert.throws(() => source.parseBiquge345Chapter('9655', '5017243', 1, page('正常正文', `<a href="${href}">下一页</a>`), firstTitle), /分页/);
  }
  assert.throws(() => source.parseBiquge345Chapter('9655', '5017243', 1, page('本章未完'), firstTitle), /无法确认/);
});

test('biquge345 failed later page returns no partial chapter, and foreign book IDs make no request', async () => {
  let requests = 0;
  const source = load(async () => {
    requests++;
    if (requests === 2) throw Error('second page unavailable');
    return page('完整正文', '<a href="/chapter/9655/5017243_2.html">下一页</a>');
  });
  await assert.rejects(source.biquge345Chapter('9655', '9655_5017243', firstTitle), /second page unavailable/);
  assert.equal(requests, 2);
  await assert.rejects(source.biquge345Chapter('7', '9655_5017243', firstTitle), /不属于/);
  assert.equal(requests, 2);
});

test('biquge345 detects numeric directory pagination instead of returning an incomplete directory', () => {
  const source = load();
  for (const pager of ['<div class="pagination"><a href="?page=2">2</a></div>',
    '<a href="/book/9655/index_2.html">2</a>', '<a href="/book/9655/?page=2">2</a>']) {
    assert.throws(() => source.parseBiquge345Catalog('9655', fixture('catalog') + pager), /目录分页/);
  }
});

test('biquge345 honors declared body page totals and numeric next-page links', () => {
  const source = load();
  const numbered = marker => page('正常正文').replace(firstTitle, `${firstTitle}（第${marker}页）`);
  assert.throws(() => source.parseBiquge345Chapter('9655', '5017243', 1, numbered('1/2'), firstTitle), /不完整/);
  assert.throws(() => source.parseBiquge345Chapter('9655', '5017243', 1, numbered('2/2'), firstTitle), /页序/);
  const parsed = source.parseBiquge345Chapter('9655', '5017243', 1,
    numbered('1/2') + '<a href="/chapter/9655/5017243_2.html">2</a>', firstTitle);
  assert.equal(parsed.nextUrl, 'https://www.xbiquge345.com/chapter/9655/5017243_2.html');
  assert.equal(source.parseBiquge345Chapter('9655', '5017243', 2, numbered('2/2'), firstTitle).nextUrl, undefined);
  assert.throws(() => source.parseBiquge345Chapter('9655', '5017243', 1,
    numbered('1/1') + '<a href="/chapter/9655/5017243_2.html">2</a>', firstTitle), /范围/);
});

test('biquge345 rejects cancellation before a request and after a response', async () => {
  for (const method of ['biquge345Search', 'biquge345Catalog', 'biquge345Chapter']) {
    const args = method === 'biquge345Search' ? ['三国演义'] : method === 'biquge345Catalog' ? ['9655'] : ['9655', '9655_5017243', firstTitle];
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(load()[method](...args, controller.signal), /取消/);
    const after = new AbortController();
    const source = load(async () => { after.abort(); return fixture(method === 'biquge345Search' ? 'search' : method === 'biquge345Catalog' ? 'catalog' : 'chapter'); });
    await assert.rejects(source[method](...args, after.signal), /取消/);
  }
});

test('biquge345 preserves the first declared page total across later pages', async () => {
  for (const secondMarker of ['', '（第2/2页）']) {
    let requests = 0;
    const source = load(async () => {
      requests++;
      return requests === 1
        ? page('第一页正文', '<a href="/chapter/9655/5017243_2.html">下一页</a>').replace(firstTitle, firstTitle + '（第1/3页）')
        : page('第二页正文').replace(firstTitle, firstTitle + secondMarker);
    });
    await assert.rejects(source.biquge345Chapter('9655', '9655_5017243', firstTitle), /分页不完整|总页数不一致/);
    assert.equal(requests, 2);
  }
});
