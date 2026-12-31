const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadEngine() {
  const sourcePath = path.join(__dirname, '../src/pageLayoutEngine.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, Math, Number, String });
  return result.exports;
}

test('paginateChapterText splits a long chapter into discrete non-overlapping pages preserving all text', () => {
  const { paginateChapterText, clampPageIndex } = loadEngine();
  const paragraphs = Array.from({ length: 18 }, (_, i) => `第${i + 1}段：这是一段用来测试按页排版引擎的长中文段落，包含标点符号和English words 123。`);
  const fullText = paragraphs.join('\n\n');

  const pages = paginateChapterText({
    title: '第一章 风起青萍之末',
    chapterNumber: 1,
    text: fullText,
    viewportWidth: 360,
    viewportHeight: 620,
    fontSize: 18,
    lineHeight: 34,
    horizontalPadding: 22,
    paragraphGap: 24,
  });

  assert.ok(pages.length >= 2, 'long chapter should paginate across multiple discrete pages');
  assert.equal(pages[0].isFirstPage, true);
  assert.equal(pages[1].isFirstPage, false);
  for (let i = 0; i < pages.length; i += 1) {
    assert.equal(pages[i].pageIndex, i);
    assert.equal(pages[i].totalPages, pages.length);
    assert.ok(pages[i].lines.length > 0);
  }

  // Reconstruct all text across pages and verify nothing is lost or duplicated
  const reconstructed = pages
    .flatMap((page) => page.lines)
    .reduce((acc, line) => acc + line.text + (line.paragraphEnd ? '\n\n' : ''), '')
    .trim();
  assert.equal(reconstructed, fullText);

  assert.equal(clampPageIndex(-3, pages.length), 0);
  assert.equal(clampPageIndex(999, pages.length), pages.length - 1);
});

test('paginateChapterText always yields at least one page for short or empty text', () => {
  const { paginateChapterText } = loadEngine();
  const pages = paginateChapterText({
    title: '序',
    chapterNumber: 1,
    text: '短句。',
    viewportWidth: 360,
    viewportHeight: 620,
    fontSize: 18,
    lineHeight: 34,
    horizontalPadding: 22,
    paragraphGap: 24,
  });
  assert.equal(pages.length, 1);
  assert.equal(pages[0].isFirstPage, true);
  assert.equal(pages[0].lines[0].text, '短句。');
});
