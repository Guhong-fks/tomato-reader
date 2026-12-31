const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');
const fflate = require('fflate');

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

function crc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function zip(entries, overrides = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const content = Buffer.from(entry.content, 'utf8');
    const method = entry.method ?? 8;
    const compressed = method === 0 ? content : Buffer.from(fflate.deflateSync(content));
    const crc = (crc32(content) ^ (entry.badCrc ? 0x01010101 : 0)) >>> 0;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    localParts.push(local, compressed);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(entry.declaredSize ?? content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centralParts.push(central);
    offset += local.length + compressed.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const localRecords = Buffer.concat(localParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(localRecords.length, 16);
  return Buffer.concat([localRecords, centralDirectory, eocd]);
}

const container = '<?xml version="1.0"?><container><rootfiles><rootfile full-path="OPS/book.opf"/></rootfiles></container>';
const opf = '<?xml version="1.0"?><package><metadata><title>测试 EPUB</title></metadata><manifest>'
  + '<item id="first" href="chapter1.xhtml" media-type="application/xhtml+xml"/>'
  + '<item id="second" href="chapter2.xhtml" media-type="application/xhtml+xml"/>'
  + '</manifest><spine><itemref idref="second"/><itemref idref="first"/></spine></package>';
const chapterOne = '<html><head><title>第一章</title></head><body><h1>第一章</h1><p>第一段正文</p></body></html>';
const chapterTwo = '<html><body><h1>第二章</h1><p>第二段正文</p></body></html>';

function epub(entries = []) {
  return zip([
    { name: 'META-INF/container.xml', content: container, method: 0 },
    { name: 'OPS/book.opf', content: opf, method: 8 },
    { name: 'OPS/chapter1.xhtml', content: chapterOne, method: 8 },
    { name: 'OPS/chapter2.xhtml', content: chapterTwo, method: 0 },
    ...entries,
  ]);
}

function loadEpub(onInflate = () => {}) {
  const sourcePath = path.join(__dirname, '../src/epub.ts');
  const code = ts.transpileModule(fs.readFileSync(sourcePath, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const result = { exports: {} };
  const handle = {
    offset: 0,
    readBytes(length) {
      const bytes = data.subarray(this.offset, this.offset + length);
      this.offset += bytes.length;
      return Uint8Array.from(bytes);
    },
    close() {},
  };
  let data = Buffer.alloc(0);
  const FileMode = { ReadOnly: 'r' };
  vm.runInNewContext(code, {
    exports: result.exports,
    module: result,
    require(id) {
      if (id === 'fflate') return { ...fflate, Inflate: class extends fflate.Inflate {
        constructor(...args) { onInflate(); super(...args); }
      } };
      if (id === 'expo-file-system') return { FileMode };
      return require(id);
    },
    setTimeout,
    Error,
    BigInt,
    Uint8Array,
    Uint32Array,
    DataView,
  });
  return {
    api: result.exports,
    withBytes(bytes, callback) {
      data = Buffer.from(bytes);
      const file = { size: data.length, open: () => handle };
      return callback(file);
    },
  };
}

test('indexed EPUB follows spine order and reads stored and deflated chapters on demand', async () => {
  const harness = loadEpub();
  const bytes = epub();
  const index = await harness.withBytes(bytes, (file) => harness.api.buildEpubReaderIndex(file, 'fallback.epub'));
  assert.equal(index.title, '测试 EPUB');
  assert.deepEqual(Array.from(index.chapters, ({ title, path: archivePath }) => [title, archivePath]), [
    ['第二章', 'OPS/chapter2.xhtml'],
    ['第一章', 'OPS/chapter1.xhtml'],
  ]);
  const chapter = harness.withBytes(bytes, (file) => harness.api.readEpubReaderChapter(file, index.chapters[0], 0));
  assert.equal(chapter.title, '第二章');
  assert.equal(chapter.text, '第二段正文');
});

test('EPUB opens at the first readable chapter and skips image-only pages between chapters', async () => {
  const harness = loadEpub();
  const withImages = opf.replace('</manifest>',
    '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/>'
    + '<item id="illustration" href="illustration.xhtml" media-type="application/xhtml+xml"/></manifest>')
    .replace('<spine>', '<spine><itemref idref="cover"/>')
    .replace('<itemref idref="first"/>', '<itemref idref="illustration"/><itemref idref="first"/>');
  const bytes = zip([
    { name: 'META-INF/container.xml', content: container },
    { name: 'OPS/book.opf', content: withImages },
    { name: 'OPS/cover.xhtml', content: '<html><head><title>封面</title></head><body><svg><image href="cover.jpg"/></svg></body></html>' },
    { name: 'OPS/illustration.xhtml', content: '<html><body><div><img src="illustration.jpg"/></div></body></html>' },
    { name: 'OPS/chapter1.xhtml', content: chapterOne },
    { name: 'OPS/chapter2.xhtml', content: chapterTwo },
  ]);
  await harness.withBytes(bytes, async (file) => {
    const index = await harness.api.buildEpubReaderIndex(file, 'fallback.epub');
    assert.equal(harness.api.readEpubReaderChapter(file, index.chapters[0], 0).text, '第二段正文');
    assert.deepEqual(Array.from(index.chapters, (chapter) => chapter.path), ['OPS/chapter2.xhtml', 'OPS/chapter1.xhtml']);
  });
});

test('EPUB uses nested NCX labels instead of placeholder HTML titles without changing spine order', async () => {
  const harness = loadEpub();
  const indexedOpf = opf.replace('</manifest>',
    '<item id="toc" href="nav/book.ncx" media-type="application/x-dtbncx+xml"/></manifest>')
    .replace('<spine>', '<spine toc="toc">');
  const ncx = '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap>'
    + '<navPoint><navLabel><text>卷一 &amp; 前言</text></navLabel><content src="../chapter1.xhtml#entry"/>'
    + '<navPoint><navLabel><text>02</text></navLabel><content src="../chapter2.xhtml"/></navPoint>'
    + '</navPoint></navMap></ncx>';
  const bytes = zip([
    { name: 'META-INF/container.xml', content: container },
    { name: 'OPS/book.opf', content: indexedOpf },
    { name: 'OPS/nav/book.ncx', content: ncx },
    { name: 'OPS/chapter1.xhtml', content: chapterOne.replace('<title>第一章</title>', '<title>未知</title>') },
    { name: 'OPS/chapter2.xhtml', content: chapterTwo },
  ]);
  await harness.withBytes(bytes, async (file) => {
    const index = await harness.api.buildEpubReaderIndex(file, 'fallback.epub');
    assert.deepEqual(Array.from(index.chapters, ({ title, sourceIndex }) => [title, sourceIndex]), [['02', 0], ['卷一 & 前言', 1]]);
    const chapter = harness.api.readEpubReaderChapter(file, index.chapters[1], 1);
    assert.equal(chapter.title, '卷一 & 前言');
    assert.match(chapter.text, /第一段正文/);
  });
});

test('EPUB retains image-only covers and renders local illustrations in text order', async () => {
  const harness = loadEpub();
  const book = opf.replace('</manifest>', '<item id="cover" href="cover.xhtml" media-type="application/xhtml+xml"/></manifest>')
    .replace('<spine>', '<spine><itemref idref="cover"/>');
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=', 'base64');
  const bytes = zip([
    { name: 'META-INF/container.xml', content: container },
    { name: 'OPS/book.opf', content: book },
    { name: 'OPS/cover.xhtml', content: '<html><body><svg><image xlink:href="art/picture.png"/></svg></body></html>' },
    { name: 'OPS/chapter2.xhtml', content: '<html><body><h1>第二章</h1><p>图前</p><img src="art/picture.png" alt="插图"/><p>图后</p><img src="https://example.invalid/offsite.png"/></body></html>' },
    { name: 'OPS/chapter1.xhtml', content: chapterOne },
    { name: 'OPS/art/picture.png', content: png },
  ]);
  await harness.withBytes(bytes, async (file) => {
    const index = await harness.api.buildEpubReaderIndex(file, 'fallback.epub');
    assert.equal(index.chapters[0].path, 'OPS/cover.xhtml');
    const cover = harness.api.readEpubReaderChapter(file, index.chapters[0], 0);
    assert.equal(cover.parts[0].load().uri, `data:image/png;base64,${png.toString('base64')}`);
    const chapter = harness.api.readEpubReaderChapter(file, index.chapters[1], 1);
    assert.deepEqual(Array.from(chapter.parts, (part) => part.kind === 'text' ? part.text : part.alt), ['图前', '插图', '图后']);
  });
});

test('EPUB skips mid-book tiny spacer-only split pages instead of creating blank chapters', async () => {
  const harness = loadEpub();
  const book = opf.replace('</manifest>', '<item id="spacer" href="spacer.xhtml" media-type="application/xhtml+xml"/></manifest>')
    .replace('<itemref idref="first"/>', '<itemref idref="spacer"/><itemref idref="first"/>');
  const tinyPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jD1sAAAAASUVORK5CYII=', 'base64');
  const bytes = zip([
    { name: 'META-INF/container.xml', content: container },
    { name: 'OPS/book.opf', content: book },
    { name: 'OPS/chapter2.xhtml', content: chapterTwo },
    { name: 'OPS/spacer.xhtml', content: '<html><body><div><img src="art/spacer.png" alt="0"/></div></body></html>' },
    { name: 'OPS/chapter1.xhtml', content: chapterOne },
    { name: 'OPS/art/spacer.png', content: tinyPng },
  ]);
  await harness.withBytes(bytes, async (file) => {
    const index = await harness.api.buildEpubReaderIndex(file, 'fallback.epub');
    assert.deepEqual(Array.from(index.chapters, ({ path, sourceIndex }) => [path, sourceIndex]), [
      ['OPS/chapter2.xhtml', 0],
      ['OPS/chapter1.xhtml', 2],
    ]);
  });
});

test('indexed EPUB rejects a chapter with a bad CRC', async () => {
  const harness = loadEpub();
  // Point the second spine item at the deliberately corrupted entry.
  const alteredOpf = opf.replace('href="chapter1.xhtml"', 'href="bad.xhtml"');
  const badPackage = zip([
    { name: 'META-INF/container.xml', content: container, method: 0 },
    { name: 'OPS/book.opf', content: alteredOpf, method: 8 },
    { name: 'OPS/chapter2.xhtml', content: chapterTwo, method: 0 },
    { name: 'OPS/bad.xhtml', content: chapterOne, method: 8, badCrc: true },
  ]);
  await assert.rejects(harness.withBytes(badPackage,
    (file) => harness.api.buildEpubReaderIndex(file, 'fallback.epub')), /校验失败/);
});

test('oversized declared expanded chapter is rejected before inflate is called', async () => {
  let inflateCalls = 0;
  const harness = loadEpub(() => { inflateCalls += 1; });
  const bytes = epub([{ name: 'OPS/huge.xhtml', content: chapterOne, method: 8, declaredSize: 0x7fffffff }]);
  const alteredOpf = opf.replace('href="chapter1.xhtml"', 'href="huge.xhtml"');
  const oversized = zip([
    { name: 'META-INF/container.xml', content: container, method: 0 },
    { name: 'OPS/book.opf', content: alteredOpf, method: 8 },
    { name: 'OPS/chapter2.xhtml', content: chapterTwo, method: 0 },
    { name: 'OPS/huge.xhtml', content: chapterOne, method: 8, declaredSize: 0x7fffffff },
  ]);
  await assert.rejects(harness.withBytes(oversized,
    (file) => harness.api.buildEpubReaderIndex(file, 'fallback.epub')), /范围|过大|限制|支持/);
  assert.equal(inflateCalls, 1, 'only the small OPF entry may be inflated');
});

test('deflate output larger than the declared chapter size is stopped during bounded inflation', async () => {
  const harness = loadEpub();
  const oversizedBody = '<html><body>' + '正文'.repeat(100000) + '</body></html>';
  const alteredOpf = opf.replace('href="chapter1.xhtml"', 'href="huge.xhtml"');
  const bytes = zip([
    { name: 'META-INF/container.xml', content: container, method: 0 },
    { name: 'OPS/book.opf', content: alteredOpf, method: 8 },
    { name: 'OPS/chapter2.xhtml', content: chapterTwo, method: 0 },
    { name: 'OPS/huge.xhtml', content: oversizedBody, method: 8, declaredSize: 1024 },
  ]);
  await assert.rejects(harness.withBytes(bytes,
    (file) => harness.api.buildEpubReaderIndex(file, 'fallback.epub')), /超出声明大小|校验失败/);
});

test('extractEpubCover extracts declared PNG cover from EPUB metadata/manifest and returns null when absent', async () => {
  const harness = loadEpub();
  const tinyPng = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x10, 0x00, 0x00, 0x00, 0x20,
    0x08, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ]);
  const opfWithCover = '<?xml version="1.0"?><package><metadata><title>有封面</title><meta name="cover" content="cover-img"/></metadata>'
    + '<manifest><item id="cover-img" href="images/cover.png" media-type="image/png"/>'
    + '<item id="first" href="chapter1.xhtml" media-type="application/xhtml+xml"/></manifest>'
    + '<spine><itemref idref="first"/></spine></package>';
  const withCoverBytes = zip([
    { name: 'META-INF/container.xml', content: container, method: 0 },
    { name: 'OPS/book.opf', content: opfWithCover, method: 8 },
    { name: 'OPS/chapter1.xhtml', content: chapterOne, method: 8 },
    { name: 'OPS/images/cover.png', content: tinyPng, method: 0 },
  ]);
  const cover = await harness.withBytes(withCoverBytes, (file) => harness.api.extractEpubCover(file));
  assert.ok(cover);
  assert.equal(cover.extension, 'png');
  assert.equal(cover.bytes.length, tinyPng.length);

  const noCover = await harness.withBytes(epub(), (file) => harness.api.extractEpubCover(file));
  assert.equal(noCover, null);
});
