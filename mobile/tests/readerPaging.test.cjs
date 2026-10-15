const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const readerSource = fs.readFileSync(path.join(__dirname, '../src/ReaderScreen.tsx'), 'utf8');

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
