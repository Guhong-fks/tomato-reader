const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadSource(request) {
  const cache = new Map();
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const module = { exports: {} }; cache.set(name, module);
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', name + '.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, { module, exports: module.exports, URL, Error,
      require: (id) => id === './nativeHttp' ? { nativeRequestText: request } : load(id.slice(2)) });
    return module.exports;
  };
  return load('ixdzs8Source');
}
// Structures captured from public /bsearch, /read/1241/ and /novel/clist/ on 2026-10-04.
const info = '<meta property="og:novel:read_url" content="https://ixdzs8.com/read/1241/">'
  + '<meta property="og:novel:book_name" content="三国演义"><meta property="og:novel:author" content="罗贯中">';
const payload = { rs: 200, data: [
  { ctype: '1', ordernum: '0', title: '正文' },
  { ctype: '0', ordernum: '1', title: '第一回 桃园结义' },
  { ctype: '0', ordernum: '2', title: '第二回' },
] };
const paragraph = '话说天下大势，分久必合，合久必分。周末七国分争，并入于秦。及秦灭之后，楚汉分争，又并入于汉。';
const body = '<div class="page-d-top"><h1 class="page-d-name">第一回 桃园结义</h1></div>'
  + '<article class="page-content"><h3>重复章名</h3><section><div class="abg"><p>广告</p></div>'
  + `<p>${paragraph.repeat(3)}</p></section></article><a href="p2.html">下一章</a>`;
const challenge = '<title>正在验证浏览器</title><script>let token="YWJj+/=";'
  + 'window.location.href=location.pathname+"?challenge="+encodeURIComponent(token);</script>';

test('ixdzs identities reject other paths, hosts, credentials and queries', () => {
  const source = loadSource(() => assert.fail('no network'));
  assert.equal(source.ixdzs8BookIdFromUrl('https://ixdzs8.com/read/1241/'), '1241');
  for (const url of ['https://evil.test/read/1241/', 'https://ixdzs8.com.evil.test/read/1241/',
    'https://me@ixdzs8.com/read/1241/', 'https://ixdzs8.com:444/read/1241/',
    'https://ixdzs8.com/read/1241/?challenge=abc', 'https://ixdzs8.com/read/1241/p1.html']) {
    assert.equal(source.ixdzs8BookIdFromUrl(url), undefined);
  }
});

test('ixdzs search takes book rows only and preserves source identity', () => {
  const source = loadSource(() => assert.fail('no network'));
  const row = (href, title) => `<li class="burl"><h3 class="bname"><a href="${href}">${title}</a></h3>`
    + '<span class="bauthor"><a>罗贯中</a></span><p class="l-p2">简介</p></li>';
  const books = source.parseIxdzs8Search('<a href="/read/999/">最新推荐</a>'
    + row('/read/1241/', '三国演义') + row('/read/1241/', '重复')
    + row('https://evil.test/read/2/', '外链') + row('/read/3/', '坏\ufffd字'));
  assert.equal(books.length, 1);
  assert.equal(books[0].id, 'ixdzs8~MTI0MQ');
  assert.equal(books[0].author, '罗贯中');
  assert.equal(books[0].resourceUrl, 'https://ixdzs8.com/read/1241/');
  assert.throws(() => source.parseIxdzs8Search('<html>限制访问</html>'), /搜索页无效/);
});

test('ixdzs catalog skips volume headings and rejects foreign, duplicate and damaged chapters', () => {
  const source = loadSource(() => assert.fail('no network'));
  const catalog = source.parseIxdzs8Catalog('1241', info, payload);
  assert.equal(catalog.chapters.length, 2);
  assert.equal(catalog.chapters[0].id, 'ixdzs8~MTI0MV9wMQ');
  assert.throws(() => source.parseIxdzs8Catalog('2', info, payload), /不一致/);
  for (const bad of [null, { rs: 403, data: [] }, { rs: 200, data: [payload.data[1], payload.data[1]] },
    { rs: 200, data: [{ ctype: '0', ordernum: '../2', title: '坏章' }] },
    { rs: 200, data: [{ ctype: '0', ordernum: '2', title: '坏\ufffd章' }] }]) {
    assert.throws(() => source.parseIxdzs8Catalog('1241', info, bad), /无效|重复/);
  }
});

test('ixdzs body checks catalog title, strips ad ancestors and refuses unsupported pagination', () => {
  const source = loadSource(() => assert.fail('no network'));
  const chapter = source.parseIxdzs8Chapter(body, '第一回 桃园结义');
  assert.ok(chapter.text.length > 100);
  assert.ok(!chapter.text.includes('广告') && !chapter.text.includes('重复章名'));
  assert.throws(() => source.parseIxdzs8Chapter(body, '第二回'), /不一致/);
  assert.throws(() => source.parseIxdzs8Chapter(body.replace(paragraph, '坏\ue000字'), '第一回 桃园结义'), /损坏/);
  assert.throws(() => source.parseIxdzs8Chapter(body.replace('下一章', '下一页'), '第一回 桃园结义'), /分页/);
  assert.throws(() => source.parseIxdzs8Chapter(body.replace(paragraph.repeat(3), '短文'), '第一回 桃园结义'), /无效/);
});

test('ixdzs follows one declared public verification navigation without executing scripts', async () => {
  const calls = [];
  const controller = new AbortController();
  const source = loadSource(async (...args) => { calls.push(args); return calls.length === 1 ? challenge : body; });
  const chapter = await source.ixdzs8Chapter('1241', '1241_p1', '第一回 桃园结义', controller.signal);
  assert.ok(chapter.text.length > 100);
  assert.equal(calls.length, 2);
  assert.equal(calls[1][0], 'https://ixdzs8.com/read/1241/p1.html?challenge=YWJj%2B%2F%3D');
  assert.equal(calls[1][3].verificationReturnUrl, 'https://ixdzs8.com/read/1241/p1.html');
  assert.ok(calls.every((call) => call[1] === controller.signal && call[3].credentials === 'include'
    && call[3].headers.Referer === 'https://ixdzs8.com/read/1241/'));
  const unknown = loadSource(async () => challenge.replace('location.pathname', '"https://evil.test/"'));
  await assert.rejects(unknown.ixdzs8Chapter('1241', '1241_p1', '第一回 桃园结义'), /网站验证/);
  const repeated = [];
  const blocked = loadSource(async (url) => { repeated.push(url); return challenge; });
  await assert.rejects(blocked.ixdzs8Chapter('1241', '1241_p1', '第一回 桃园结义'), /验证未完成/);
  assert.equal(repeated.length, 2);
});

test('ixdzs follows the declared path-only navigation, restores search, and cancel stops the next request', async () => {
  const calls = [];
  const source = loadSource(async (url) => { calls.push(url); return calls.length === 1 ? challenge : '<title>搜索下载-爱下电子书</title>'; });
  assert.equal((await source.ixdzs8Search('NBA')).length, 0);
  assert.equal(new URL(calls[1]).searchParams.get('q'), null);
  assert.equal(new URL(calls[1]).searchParams.get('challenge'), 'YWJj+/=');
  assert.equal(calls[2], calls[0]);
  assert.equal(calls.length, 3);
  const controller = new AbortController(); let count = 0;
  const cancelled = loadSource(async () => { count++; controller.abort(); return challenge; });
  await assert.rejects(cancelled.ixdzs8Chapter('1241', '1241_p1', '第一回 桃园结义', controller.signal), /取消/);
  assert.equal(count, 1);
});

test('ixdzs catalog submits a source-bound form with cancellation and rejects invalid JSON', async () => {
  const calls = [];
  const controller = new AbortController();
  const source = loadSource(async (...args) => { calls.push(args); return args[3].method === 'POST' ? JSON.stringify(payload) : info; });
  assert.equal((await source.ixdzs8Catalog('1241', controller.signal)).chapters.length, 2);
  assert.equal(calls[1][0], 'https://ixdzs8.com/novel/clist/');
  assert.equal(calls[1][3].method, 'POST');
  assert.equal(calls[1][3].body, 'bid=1241');
  assert.equal(calls[1][1], controller.signal);
  assert.equal(calls[1][3].headers.Origin, 'https://ixdzs8.com');
  const invalid = loadSource(async (_url, _signal, _timeout, options) => options.method === 'POST' ? challenge : info);
  await assert.rejects(invalid.ixdzs8Catalog('1241'), /响应无效/);
  await assert.rejects(source.ixdzs8Chapter('2', '1241_p1', '备用标题'), /不属于/);
  assert.equal(calls.length, 2);
});
