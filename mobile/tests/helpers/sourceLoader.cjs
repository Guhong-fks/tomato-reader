const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

// Each test loader owns its module cache and network boundary.
function createSourceLoader(request, globals = {}) {
  const cache = new Map();
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const module = { exports: {} };
    cache.set(name, module);
    const code = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../../src', `${name}.ts`), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, {
      module, exports: module.exports, URL, Error, ...globals,
      require: (id) => id === './nativeHttp' ? { nativeRequestText: request } : load(id.slice(2)),
    });
    return module.exports;
  };
  return load;
}

module.exports = { createSourceLoader };
