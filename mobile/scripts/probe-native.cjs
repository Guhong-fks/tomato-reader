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
  let id;
  if (site === 'biquge5') id = api.nativeResolveBook('https://www.biquge5.com/1_1346/').id;
  else {
    const books = await api.nativeSearchBooks(site === 'tomato' ? '三国演义' : '正红旗下', site);
    if (!books.length) throw Error('Live search did not find the expected book');
    id = books[0].id;
  }
  const catalog = await api.nativeBookCatalog(id);
  const chapter = catalog.chapters[site === 'tomato' ? 1 : 0];
  const body = await api.nativeReaderChapter(id, chapter.id, chapter.title);
  console.log(JSON.stringify({ mode: 'native', site, id, title: catalog.title,
    chapters: catalog.chapters.length, chapter: body.title,
    characters: body.text.length, paragraphs: body.text.split(/\n\s*\n/).length }));
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
