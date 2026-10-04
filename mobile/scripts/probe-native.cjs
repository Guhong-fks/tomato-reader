// Optional live probe: execute the exact phone source code without a Python service.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const cache = new Map();
function load(name) {
  if (cache.has(name)) return cache.get(name).exports;
  const result = { exports: {} }; cache.set(name, result);
  const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', name + '.ts'), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  vm.runInNewContext(code, { exports: result.exports, module: result, require: (id) => id.startsWith('./') ? load(id.slice(2)) : require(id),
    fetch, URL, AbortController, Uint8Array, setTimeout, clearTimeout, Error, TypeError });
  return result.exports;
}
(async () => {
  const api = load('nativeSources');
  const site = process.argv[2] || 'biquge5';
  const sampleUrls = {
    fsshu: 'https://www.fsshu.com/biquge/1_1346/',
    biquge345: 'https://www.xbiquge345.com/book/9655/',
    biquge5: 'https://www.biquge5.com/1_1346/',
    ixdzs8: 'https://ixdzs8.com/read/1241/',
    aaatxt: 'http://www.aaatxt.com/shu/5197.html',
  };
  let id;
  if (sampleUrls[site]) id = api.nativeResolveBook(sampleUrls[site]).id;
  else {
    const books = await api.nativeSearchBooks('正红旗下', site);
    if (!books.length) throw Error('Live search did not find the expected book');
    id = books[0].id;
  }
  const catalog = await api.nativeBookCatalog(id);
  const chapter = catalog.chapters.find(item => item.accessible !== false);
  if (!chapter) throw Error('Live catalog has no accessible chapter');
  const body = await api.nativeReaderChapter(id, chapter.id, chapter.title);
  console.log(JSON.stringify({ mode: 'native', site, id, title: catalog.title,
    chapters: catalog.chapters.length, chapter: body.title,
    characters: body.text.length, paragraphs: body.text.split(/\n\s*\n/).length }));
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
