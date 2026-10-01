const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadTypeScript(relativePath, dependencies = {}) {
  const source = fs.readFileSync(path.join(__dirname, relativePath), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const loaded = { exports: {} };
  vm.runInNewContext(code, {
    exports: loaded.exports,
    module: loaded,
    require: (name) => dependencies[name] ?? require(name),
    Error,
    Set,
    Map,
    Object,
    Array,
    String,
    RegExp,
  });
  return loaded.exports;
}

const fanqieHtml = loadTypeScript('../src/fanqieHtml.ts');
const parser = loadTypeScript('../src/tomatoNativeParser.ts', { './fanqieHtml': fanqieHtml });

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8'));
}

test('search fixture returns the actual book and skips chapter-shaped objects', () => {
  const books = parser.parseTomatoSearch(fixture('tomato-search.json'));
  assert.ok(books.some((book) => book.id === '6838936284967209991' && book.title === '三国演义'));
  assert.ok(books.every((book) => book.sourceId === 'tomato' && book.sourceName === '番茄（公共 API）'));
  assert.ok(!books.some((book) => book.title.startsWith('第一百')));
});

test('catalog fixture unwraps nested code zero and keeps string IDs', () => {
  const catalog = parser.parseTomatoCatalog(fixture('tomato-detail.json'), fixture('tomato-catalog.json'));
  assert.equal(catalog.title, '三国演义');
  assert.equal(catalog.chapters.length, 4);
  assert.equal(catalog.chapters[0].id, '6838937002725868045');
  assert.equal(catalog.chapters[0].title, '版权信息');
  assert.equal(catalog.sourceId, 'tomato');
});

test('catalog marks explicit restrictions inaccessible and leaves unknown access unspecified', () => {
  const detail = { code: 200, data: { book_name: '测试书' } };
  const directory = { code: 200, data: { chapterListWithVolume: [[
    { itemId: '1', title: '可读', isChapterLock: false },
    { itemId: '2', title: '受限', needPay: 1 },
    { itemId: '3', title: '未知' },
  ]] } };
  const chapters = parser.parseTomatoCatalog(detail, directory).chapters;
  assert.equal(chapters[0].accessible, undefined);
  assert.equal(chapters[1].accessible, false);
  assert.equal(chapters[2].accessible, undefined);
  for (const needPay of [2, '2']) {
    const restricted = parser.parseTomatoCatalog(detail, {
      code: 200, data: { chapterListWithVolume: [[{ itemId: '4', title: '需付费', needPay }]] },
    });
    assert.equal(restricted.chapters[0].accessible, false);
  }
});

test('search skips invalid display titles and catalog rejects them', () => {
  const results = parser.parseTomatoSearch({ code: 200, data: [
    { book_id: '1', book_name: '\uE999书' },
    { book_id: '2', book_name: '坏\uFFFD书' },
    { book_id: '3', book_name: '正常书' },
  ] });
  assert.deepEqual(JSON.parse(JSON.stringify(results.map((book) => book.id))), ['3']);
  for (const title of ['坏\uE999书', '坏\uFFFD书']) {
    assert.throws(() => parser.parseTomatoCatalog(
      { code: 200, data: { book_name: title } },
      { code: 200, data: { chapterListWithVolume: [[{ itemId: '1', title: '正常章' }]] } },
    ), /有效书名/);
    assert.throws(() => parser.parseTomatoCatalog(
      { code: 200, data: { book_name: '正常书' } },
      { code: 200, data: { chapterListWithVolume: [[{ itemId: '1', title }]] } },
    ), /无效章节标题/);
  }
});

test('IDs must be string digits and cannot be rounded through JavaScript numbers', () => {
  const detail = { code: 200, data: { book_name: '长ID' } };
  const rounded = Number('12345678901234567890');
  const directory = { code: 200, data: { chapterListWithVolume: [[{ itemId: rounded, title: '章节' }]] } };
  assert.throws(() => parser.parseTomatoCatalog(detail, directory), /无效章节 ID/);
  assert.equal(parser.parseTomatoSearch({ code: 200, data: [{ book_id: rounded, book_name: '误差书' }] }).length, 0);
  assert.equal(parser.parseTomatoSearch({ code: 200, data: [{ book_id: '123456789012345678901234567890', book_name: '长ID书' }] })[0].id,
    '123456789012345678901234567890');
});

test('catalog rejects inner error codes even with outer HTTP-style success code', () => {
  const detail = { code: 200, data: { code: 0, data: { book_name: '测试书' } } };
  const directory = { code: 200, data: { code: 401, data: { chapterListWithVolume: [] } } };
  assert.throws(() => parser.parseTomatoCatalog(detail, directory), /目录接口返回错误/);
});

test('chapter decoder rejects empty bodies and unknown PUA glyphs', () => {
  assert.throws(() => parser.parseTomatoChapter({ code: 200, data: { content: '  ' } }, '标题'), /正文为空/);
  assert.throws(() => parser.parseTomatoChapter({ code: 200, data: { content: '<p>未知\uE999字</p>' } }, '标题'), /字体字符/);
});

test('chapter decoder uses the shared known font mapping', () => {
  const result = parser.parseTomatoChapter({ code: 200, data: { content: '<p>在家</p>' } }, '标题');
  assert.equal(result.text, '在家');
  const mapped = parser.parseTomatoChapter({ code: 200, data: { content: '<p>\uE3E9\uE3EC</p>' } }, '标题');
  assert.equal(mapped.text, '在家');
});

test('real chapter fixture accepts verified flags and uses its API title', () => {
  const chapter = parser.parseTomatoChapter(fixture('tomato-chapter.json'), '备用标题');
  assert.equal(chapter.title, '测试章节');
  assert.equal(chapter.text, '测试正文第一段。\n\n测试正文第二段。');
});

test('chapter parser accepts verified zero status flags and rejects nonzero or malformed flags', () => {
  const zeroFlags = { code: 200, data: { crypt_status: 0, compress_status: '0', content: '<p>正常正文</p>' } };
  assert.equal(parser.parseTomatoChapter(zeroFlags, '标题').text, '正常正文');
  for (const flags of [{ crypt_status: 1 }, { compress_status: 1 }, { crypt_status: 'unknown' }]) {
    assert.throws(() => parser.parseTomatoChapter({ code: 200, data: { ...flags, content: '<p>正文</p>' } }, '标题'), /不受支持/);
  }
});

test('chapter parser removes only the known voice placeholder and ad nodes', () => {
  const payload = { code: 200, data: { content: '<p>正文一</p>{!-- PGC_VOICE:播放器占位 --}<div class="novel-fm-asr"><p>语音广告</p></div><div class="muye-reader-content-voice">朗读推广</div><p>正文二</p>' } };
  const result = parser.parseTomatoChapter(payload, '标题');
  assert.equal(result.text, '正文一\n\n正文二');
});

test('voice removal preserves a surrounding wrapper and handles nested same-tag elements', () => {
  const payload = { code: 200, data: { content: '<div class="wrapper"><p>外层前</p><div class="novel-fm-asr"><div><p>语音嵌套广告</p></div></div><p>外层后</p></div>' } };
  const result = parser.parseTomatoChapter(payload, '标题');
  assert.equal(result.text, '外层前\n\n外层后');
});

test('chapter parser rejects known API error and verification interstitial bodies', () => {
  for (const marker of ['内容加载失败', '页面不存在', '访问太频繁', '验证码中间页']) {
    assert.throws(() => parser.parseTomatoChapter({ code: 200, data: { content: `<p>${marker}</p>` } }, '标题'), /没有返回有效正文/);
  }
});
