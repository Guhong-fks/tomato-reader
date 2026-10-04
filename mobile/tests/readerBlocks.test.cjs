const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadReaderBlocks() {
  const sourcePath = path.join(__dirname, '../src/readerBlocks.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result });
  return result.exports;
}

test('reader blocks map UTF-8 text back to exact source offsets across CRLF and emoji', () => {
  const { createReaderBlocks } = loadReaderBlocks();
  const text = 'zero😀\none漢\n\n  final🙂  \n';
  const blocks = createReaderBlocks(text, 100, [6, 11, 12, 24]);

  assert.deepEqual(Array.from(blocks, (block) => block.text), ['zero😀\none漢', 'final🙂']);
  assert.deepEqual(Array.from(blocks, (block) => block.textOffset), [100, 122]);
});

test('reader blocks keep a UTF-8 offset when a long block boundary touches a surrogate pair', () => {
  const { createReaderBlocks } = loadReaderBlocks();
  const text = `${'a'.repeat(719)}😀${'中'.repeat(20)}`;
  const blocks = createReaderBlocks(text, 50);

  assert.equal(blocks[0].text.length, 719);
  assert.equal(blocks[0].textOffset, 50);
  assert.equal(blocks[1].textOffset, 50 + 719);
  assert.ok(blocks.every((block) => !(/[\uD800-\uDBFF]$/.test(block.text))));
});
