const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadLocalImport() {
  const sourcePath = path.join(__dirname, '../src/localImport.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  vm.runInNewContext(code, { exports: result.exports, module: result, Error, String });
  return result.exports;
}

test('importLocalAssetBatch continues across individual failures and summarizes mixed results', async () => {
  const { importLocalAssetBatch, formatBatchImportSummary } = loadLocalImport();
  const assets = [
    { uri: 'file:///a.epub', name: '第一本.epub' },
    { uri: 'file:///bad.doc', name: '坏文件.doc' },
    { uri: 'file:///b.pdf', name: '第三本.pdf' },
  ];
  const visited = [];
  const summary = await importLocalAssetBatch(assets, async (asset) => {
    visited.push(asset.name);
    if (asset.name.endsWith('.doc')) throw new Error('请选择 EPUB、TXT 或 PDF 文件');
    return { book: { id: asset.name, title: asset.name, uri: asset.uri, format: 'txt', createdAt: 1, chapterCount: 1 } };
  });

  assert.deepEqual(visited, ['第一本.epub', '坏文件.doc', '第三本.pdf']);
  assert.equal(summary.succeeded.length, 2);
  assert.equal(summary.failed.length, 1);
  const report = formatBatchImportSummary(summary);
  assert.equal(report.title, '批量导入完成');
  assert.match(report.body, /成功导入 2 本，失败 1 本/);
  assert.match(report.body, /坏文件\.doc/);
});

test('formatBatchImportSummary handles all-success and all-failure batches', () => {
  const { formatBatchImportSummary } = loadLocalImport();
  const ok = formatBatchImportSummary({
    succeeded: [{ book: { id: '1' } }, { book: { id: '2' } }],
    failed: [],
  });
  assert.equal(ok.title, '批量导入完成');
  assert.match(ok.body, /2 本/);

  const fail = formatBatchImportSummary({
    succeeded: [],
    failed: [{ name: 'a.txt', reason: '损坏' }],
  });
  assert.equal(fail.title, '导入失败');
  assert.match(fail.body, /a\.txt：损坏/);
});
