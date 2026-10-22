const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadReaderGestures() {
  const sourcePath = path.join(__dirname, '../src/readerGestures.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, require });
  return result.exports;
}

const touch = (x, y, startedAt = 1000) => ({
  start: { x, y, startedAt },
  end: { x, y, endedAt: startedAt + 100 },
  width: 400,
  allowSwipe: false,
});

test('reader edge taps turn pages and center taps toggle the reading menu', () => {
  const { classifyReaderTouch } = loadReaderGestures();

  assert.equal(classifyReaderTouch(touch(40, 300)), 'previous');
  assert.equal(classifyReaderTouch(touch(200, 300)), 'toggle-menu');
  assert.equal(classifyReaderTouch(touch(360, 300)), 'next');
});

test('scroll mode never turns pages from edge taps but still allows the center menu', () => {
  const { classifyReaderTouch } = loadReaderGestures();
  const scrollTouch = (x) => ({ ...touch(x, 300), allowEdgeTap: false });

  assert.equal(classifyReaderTouch(scrollTouch(40)), 'toggle-menu');
  assert.equal(classifyReaderTouch(scrollTouch(360)), 'toggle-menu');
  assert.equal(classifyReaderTouch(scrollTouch(200)), 'toggle-menu');
});

test('reader touch classification ignores vertical scrolling and long presses', () => {
  const { classifyReaderTouch } = loadReaderGestures();
  const verticalDrag = { ...touch(40, 300), end: { x: 44, y: 380, endedAt: 1150 } };
  const longPress = { ...touch(200, 300), end: { x: 200, y: 300, endedAt: 1600 } };

  assert.equal(classifyReaderTouch(verticalDrag), 'none');
  assert.equal(classifyReaderTouch(longPress), 'none');
});

test('horizontal swipe page turns stay limited to tap-page mode', () => {
  const { classifyReaderTouch } = loadReaderGestures();
  const swipe = { ...touch(220, 300), end: { x: 90, y: 308, endedAt: 1200 }, allowSwipe: true };

  assert.equal(classifyReaderTouch(swipe), 'next');
  assert.equal(classifyReaderTouch({ ...swipe, allowSwipe: false }), 'none');
});
