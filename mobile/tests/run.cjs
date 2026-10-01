const fs = require('node:fs');
const path = require('node:path');
// Run in one process, including in environments which disallow child workers.
for (const name of fs.readdirSync(__dirname).filter((name) => name.endsWith('.test.cjs')).sort()) {
  require(path.join(__dirname, name));
}
