const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadTs(file, cache = {}) {
  const full = path.join(__dirname, '../src', `${file}.ts`);
  if (cache[full]) return cache[full].exports;
  const loaded = { exports: {} };
  cache[full] = loaded;
  const code = ts.transpileModule(fs.readFileSync(full, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, {
    exports: loaded.exports, module: loaded, URL, TypeError, Error, Set, Number, RegExp, String, Array, Object, Math,
    require: (id) => loadTs(id.replace(/^\.\//, ''), cache),
  });
  return loaded.exports;
}

const { parseNetworkImportInput } = loadTs('networkImportInput');

test('extracts and deduplicates links from Chinese share text', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(parseNetworkImportInput('《三国演义》分享给你，https://example.com/book?id=7 复制打开'))), {
    kind: 'links', links: ['https://example.com/book?id=7'],
  });
});

test('returns all links and leaves selection to the caller', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(parseNetworkImportInput('https://a.example/x https://b.example/y https://a.example/x'))), {
    kind: 'links', links: ['https://a.example/x', 'https://b.example/y'],
  });
});

test('strips share punctuation without damaging balanced URL parentheses or queries', () => {
  assert.deepEqual(JSON.parse(JSON.stringify(parseNetworkImportInput('看这里：https://example.com/a_(b)?q=(x,y)。'))), {
    kind: 'links', links: ['https://example.com/a_(b)?q=(x,y)'],
  });
  assert.deepEqual(JSON.parse(JSON.stringify(parseNetworkImportInput('(www.example.com/book?id=3)。'))), {
    kind: 'links', links: ['https://www.example.com/book?id=3'],
  });
});

test('supports bare domains and keywords while refusing numeric legacy IDs', () => {
  assert.equal(parseNetworkImportInput('example.com/novel/123').links[0], 'https://example.com/novel/123');
  assert.deepEqual(JSON.parse(JSON.stringify(parseNetworkImportInput('想找一本仙侠小说'))), { kind: 'keyword', keyword: '想找一本仙侠小说' });
  assert.deepEqual(JSON.parse(JSON.stringify(parseNetworkImportInput('1984'))), { kind: 'keyword', keyword: '1984' });
  assert.deepEqual(JSON.parse(JSON.stringify(parseNetworkImportInput('123456789'))), {
    kind: 'error', message: '数字 ID 来源已下线，请使用书名搜索或粘贴目录网址',
  });
});

test('rejects unsafe schemes, private hosts, credentials, invalid ports, and oversized input', () => {
  for (const input of [
    'javascript:alert(1)', 'file:///etc/passwd', 'data:text/plain,hello', 'http://127.0.0.1/a',
    'https://user:pass@example.com/a', 'https://example.com:8443/a', 'http://192.168.1.2/book',
    'file://example.com/x', 'javascript:https://example.com', '1'.repeat(31),
  ]) assert.equal(parseNetworkImportInput(input).kind, 'error', input);
  assert.equal(parseNetworkImportInput('书名'.repeat(4001)).kind, 'error');
});
