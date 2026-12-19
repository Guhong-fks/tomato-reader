const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadAlignment() {
  const sourcePath = path.join(__dirname, '../src/chapterAlignment.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, Error, Number, Math, String });
  return result.exports;
}

test('normalizes Chinese and Arabic chapter ordinals with punctuation differences', () => {
  const { normalizeChapterTitle, extractChapterOrdinal } = loadAlignment();
  assert.equal(normalizeChapterTitle('第一百二十章：风起！'), normalizeChapterTitle('第120章 风起'));
  assert.equal(normalizeChapterTitle('第二十回 决战'), normalizeChapterTitle('第20回决战'));
  assert.equal(extractChapterOrdinal('第3章 入门'), 3);
  assert.equal(extractChapterOrdinal('第一百零五章 归来'), 105);
  assert.equal(extractChapterOrdinal('序言'), undefined);
});

test('aligns by exact normalized title of the next remaining chapter first', () => {
  const { alignSourceChapters } = loadAlignment();
  const aligned = alignSourceChapters({
    previousChapters: [
      { id: 'a1', title: '第一章 初遇' },
      { id: 'a2', title: '第二章 分别' },
      { id: 'a3', title: '第三章 重逢' },
    ],
    firstChapterNumber: 1,
    keptCount: 2,
    candidateChapters: [
      { id: 'b0', title: '楔子' },
      { id: 'b1', title: '第1章 初遇' },
      { id: 'b2', title: '第2章 分别' },
      { id: 'b3', title: '第3章 重逢' },
      { id: 'b4', title: '第4章 尾声' },
    ],
  });
  assert.equal(aligned.confidence, 'title-exact');
  assert.equal(aligned.startIndex, 3);
  assert.equal(aligned.endIndex, 4);
  assert.equal(aligned.warning, undefined);
});

test('aligns to the chapter after the anchor when the next chapter title differs', () => {
  const { alignSourceChapters } = loadAlignment();
  const aligned = alignSourceChapters({
    previousChapters: [
      { id: 'a1', title: '第一章 初遇' },
      { id: 'a2', title: '第二章 分别' },
      { id: 'a3', title: '第三章 缺失标题' },
    ],
    firstChapterNumber: 1,
    keptCount: 2,
    candidateChapters: [
      { id: 'b1', title: '第1章 初遇' },
      { id: 'b2', title: '第2章 分别' },
      { id: 'b3', title: '第3章 改名后的重逢' },
    ],
  });
  assert.equal(aligned.confidence, 'title-after-anchor');
  assert.equal(aligned.startIndex, 2);
});

test('falls back to ordinal match with a warning when titles cannot match uniquely', () => {
  const { alignSourceChapters } = loadAlignment();
  const aligned = alignSourceChapters({
    previousChapters: [
      { id: 'a1', title: '第一章 A' },
      { id: 'a2', title: '第二章 B' },
    ],
    firstChapterNumber: 1,
    keptCount: 1,
    candidateChapters: [
      { id: 'b1', title: '第1章 某章节' },
      { id: 'b2', title: '第2章 另一标题' },
      { id: 'b3', title: '第3章 后续' },
    ],
  });
  assert.equal(aligned.confidence, 'ordinal');
  assert.equal(aligned.startIndex, 1);
  assert.ok(aligned.warning);
});
