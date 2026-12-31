const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadLock() {
  const source = fs.readFileSync(path.join(__dirname, '../src/bookFileLock.ts'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(code, { exports: mod.exports, module: mod, Map, Promise, Math });
  return mod.exports;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('bookFileLock allows concurrent reads on the same book without blocking', async () => {
  const { withBookFileRead } = loadLock();
  const events = [];
  const d1 = deferred();
  const d2 = deferred();

  const p1 = withBookFileRead('book-1', async () => {
    events.push('r1-start');
    await d1.promise;
    events.push('r1-end');
    return 1;
  });
  const p2 = withBookFileRead('book-1', async () => {
    events.push('r2-start');
    await d2.promise;
    events.push('r2-end');
    return 2;
  });

  await Promise.resolve();
  assert.deepEqual(events, ['r1-start', 'r2-start']);
  d2.resolve();
  d1.resolve();
  assert.deepEqual(await Promise.all([p1, p2]), [1, 2]);
});

test('bookFileLock serializes atomic file commit against active and subsequent reads', async () => {
  const { withBookFileRead, withBookFileCommit } = loadLock();
  const events = [];
  const read1 = deferred();
  const commit = deferred();

  const r1 = withBookFileRead('book-1', async () => {
    events.push('r1-start');
    await read1.promise;
    events.push('r1-end');
  });

  const c1 = withBookFileCommit('book-1', async () => {
    events.push('commit-start');
    await commit.promise;
    events.push('commit-end');
  });

  // A read queued after commit must wait until commit finishes so it never sees the mid-swap gap.
  const r2 = withBookFileRead('book-1', async () => {
    events.push('r2-start');
  });

  await Promise.resolve();
  assert.deepEqual(events, ['r1-start']);

  read1.resolve();
  await r1;
  await Promise.resolve();
  assert.deepEqual(events, ['r1-start', 'r1-end', 'commit-start']);

  commit.resolve();
  await Promise.all([c1, r2]);
  assert.deepEqual(events, ['r1-start', 'r1-end', 'commit-start', 'commit-end', 'r2-start']);
});

test('bookFileLock isolates different books and recovers cleanly after commit errors', async () => {
  const { withBookFileRead, withBookFileCommit } = loadLock();
  const events = [];
  const commitA = deferred();

  const cA = withBookFileCommit('book-a', async () => {
    events.push('commitA-start');
    await commitA.promise;
    throw new Error('disk full');
  });

  // Book B read must not wait for Book A commit.
  await withBookFileRead('book-b', async () => {
    events.push('readB');
  });
  assert.deepEqual(events, ['commitA-start', 'readB']);

  commitA.resolve();
  await assert.rejects(cA, /disk full/);

  // Book A reads work normally after a failed commit.
  const value = await withBookFileRead('book-a', () => 'ok');
  assert.equal(value, 'ok');
});
