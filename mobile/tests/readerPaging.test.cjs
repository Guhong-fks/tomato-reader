const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

const readerSource = fs.readFileSync(path.join(__dirname, '../src/ReaderScreen.tsx'), 'utf8');

function loadPagingHelpers() {
  const sourcePath = path.join(__dirname, '../src/readerPaging.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, Math });
  return result.exports;
}

function isAtEnd(scrollY, viewportHeight, contentHeight) {
  const maxScrollY = Math.max(0, contentHeight - viewportHeight);
  const expression = readerSource.match(/const atEnd = ([^;]+);/)?.[1];
  assert.ok(expression, 'reader should define an end-of-chapter check');
  return Function('scrollY', 'viewportHeight', 'maxScrollY', `return ${expression};`)(
    scrollY,
    viewportHeight,
    maxScrollY,
  );
}

test('tap paging does not skip the final viewport when deciding the chapter has ended', () => {
  const viewportHeight = 700;
  const contentHeight = 2200;
  const maxScrollY = contentHeight - viewportHeight;

  assert.equal(isAtEnd(maxScrollY - viewportHeight, viewportHeight, contentHeight), false);
  assert.equal(isAtEnd(maxScrollY, viewportHeight, contentHeight), true);
});

test('computeTapPageStep aligns to lineHeight and preserves at least one line of overlap', () => {
  const { computeTapPageStep, computeSliderChapterIndex, formatImmersiveProgress } = loadPagingHelpers();
  const lineHeight = 34;
  const viewportHeight = 700;
  const step = computeTapPageStep(viewportHeight, lineHeight);
  assert.equal(step % lineHeight, 0);
  assert.ok(viewportHeight - step >= lineHeight);
  assert.ok(step >= lineHeight * 3);

  assert.equal(computeSliderChapterIndex(0, 300, 100), 0);
  assert.equal(computeSliderChapterIndex(300, 300, 100), 99);
  assert.equal(computeSliderChapterIndex(150, 300, 101), 50);
  assert.equal(formatImmersiveProgress(11, 200), '12/200 · 6.0%');
});
