const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const appSource = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');
const stylesSource = fs.readFileSync(path.join(__dirname, '../src/appStyles.ts'), 'utf8');

test('reader screen hides the system status bar without hiding it on the shelf', () => {
  assert.match(appSource, /<StatusBar\b[^>]*\bhidden=\{screen\.kind === 'reader' \|\| screen\.kind === 'pdf-reader'\}/);
});

test('immersive reader does not keep the old status-bar top spacer', () => {
  assert.match(stylesSource, /reader:\s*\{\s*flex:\s*1,\s*paddingTop:\s*0,/);
});
