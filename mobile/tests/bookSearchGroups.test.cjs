const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function load() {
  const sourcePath = path.join(__dirname, '../src/bookSearchGroups.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, require: () => ({}) });
  return result.exports.groupSearchBooks;
}

function book(id, title, author, sourceId) {
  return { id, title, author, sourceId, sourceName: sourceId, description: '', coverUrl: '' };
}

test('normalizes fullwidth forms, book-title marks, spaces, and punctuation for grouping', () => {
  const groupSearchBooks = load();
  const groups = groupSearchBooks([
    book('a1', '《全　角：书名！》', '张三', 'a'),
    book('b1', '全角: 书名!', '张三', 'b'),
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].title, '《全　角：书名！》');
  assert.deepEqual([...groups[0].sources].map((item) => item.id), ['a1', 'b1']);
});

test('keeps different authors and unknown authors separate across sources', () => {
  const groupSearchBooks = load();
  const groups = groupSearchBooks([
    book('a1', '同名作品', '甲', 'a'), book('b1', '同名作品', '乙', 'b'),
    book('a2', '另一作品', '', 'a'), book('b2', '另一作品', '未知', 'b'),
    book('a3', '匿名作品', '佚名', 'a'), book('b3', '匿名作品', 'anonymous', 'b'),
    book('a4', '未知作品', '作者未知', 'a'), book('b4', '未知作品', '未知作者', 'b'),
  ]);
  assert.equal(groups.length, 8);
});

test('deduplicates identical IDs but retains same-source distinct IDs and merges other sources', () => {
  const groupSearchBooks = load();
  const groups = groupSearchBooks([
    book('a1', '作品', '作者', 'a'), book('a1', '重复副本', '其他', 'x'),
    book('a2', '作品', '作者', 'a'), book('b1', '作品', '作者', 'b'),
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual([...groups[0].sources].map((item) => item.id), ['a1', 'a2', 'b1']);
  assert.equal(groups[0].sources[0].title, '作品');
});

test('keeps group and source order stable and does not mutate the input', () => {
  const groupSearchBooks = load();
  const input = [book('a1', '第一部', '作者', 'a'), book('b1', '第一部', '作者', 'b'), book('c1', '第二部', '作者', 'c')];
  const before = structuredClone(input);
  const groups = groupSearchBooks(input);
  assert.deepEqual([...groups].map(({ id }) => id), ['a1', 'c1']);
  assert.deepEqual([...groups[0].sources].map(({ sourceId }) => sourceId), ['a', 'b']);
  assert.deepEqual(input, before);
});

test('does not merge matching titles when a source identity is absent', () => {
  const groupSearchBooks = load();
  assert.equal(groupSearchBooks([book('a1', '作品', '作者', undefined), book('b1', '作品', '作者', 'b')]).length, 2);
});
