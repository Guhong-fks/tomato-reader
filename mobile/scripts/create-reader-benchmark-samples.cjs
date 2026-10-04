const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { strToU8, zipSync } = require('fflate');

const outputDirectory = path.resolve(process.argv[2] || path.join(os.tmpdir(), 'tomato-reader-benchmark'));
const txtTargetBytes = Math.max(1, Number(process.argv[3] || 16)) * 1024 * 1024;
const epubTargetBytes = Math.max(1, Number(process.argv[4] || 8)) * 1024 * 1024;
fs.mkdirSync(outputDirectory, { recursive: true });

async function createLargeTxt() {
  const target = path.join(outputDirectory, 'reader-benchmark-large.txt');
  const output = fs.createWriteStream(target);
  const paragraph = '这是用于阅读性能测量的中文段落，包含标点、换行和较长正文。用于检查大文件分段读取与滚动期间的内存变化。';
  let bytes = 0;
  let index = 0;
  while (bytes < txtTargetBytes) {
    let chunk = '';
    for (let count = 0; count < 256 && bytes < txtTargetBytes; count += 1) {
      const row = `第${String(index + 1).padStart(6, '0')}段：${paragraph}\r\n\r\n`;
      chunk += row;
      bytes += Buffer.byteLength(row);
      index += 1;
    }
    if (!output.write(chunk)) await new Promise((resolve) => output.once('drain', resolve));
  }
  await new Promise((resolve, reject) => output.end((error) => error ? reject(error) : resolve()));
  return { path: target, sizeBytes: fs.statSync(target).size, paragraphs: index };
}

function createLargeEpub() {
  const target = path.join(outputDirectory, 'reader-benchmark-large.epub');
  let body = '';
  let bodyBytes = 0;
  let index = 0;
  const paragraph = '这是用于 EPUB 性能测量的中文正文。它包含可读文本、标点符号与段落边界，用于观察目录索引、章节解压和首屏呈现。';
  while (bodyBytes < epubTargetBytes) {
    const row = `<p>第${String(index + 1).padStart(6, '0')}段：${paragraph}</p>`;
    body += row;
    bodyBytes += Buffer.byteLength(row);
    index += 1;
  }
  const container = '<?xml version="1.0" encoding="UTF-8"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/book.opf" media-type="application/oebps-package+xml"/></rootfiles></container>';
  const opf = '<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="book-id">reader-benchmark</dc:identifier><dc:title>Reader benchmark EPUB</dc:title><dc:language>zh-CN</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>';
  const chapter = `<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>性能测试章节</title></head><body><h1>性能测试章节</h1>${body}</body></html>`;
  const archive = zipSync({
    mimetype: strToU8('application/epub+zip'),
    'META-INF/container.xml': strToU8(container),
    'OEBPS/book.opf': strToU8(opf),
    'OEBPS/chapter.xhtml': strToU8(chapter),
  }, { level: 6 });
  fs.writeFileSync(target, archive);
  return { path: target, sizeBytes: archive.length, expandedChapterBytes: Buffer.byteLength(chapter), paragraphs: index };
}

async function sha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const input = fs.createReadStream(filePath);
    input.on('data', (chunk) => hash.update(chunk));
    input.on('error', reject);
    input.on('end', () => resolve(hash.digest('hex')));
  });
}

(async () => {
  const txt = await createLargeTxt();
  const epub = createLargeEpub();
  const manifest = {
    generatedAt: new Date().toISOString(),
    txt: { ...txt, sha256: await sha256(txt.path) },
    epub: { ...epub, sha256: await sha256(epub.path) },
  };
  fs.writeFileSync(path.join(outputDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(manifest, null, 2)}\n`);
})().catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
