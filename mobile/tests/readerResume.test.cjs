const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function harness({ streaming = false, scrollY = 1600, textOffset = 0, chapterIndex = 0 } = {}) {
  const slots = [], effects = [], timers = new Map(), writes = [], commands = [];
  const listeners = {}, cache = new Map();
  let cursor = 0, timerId = 0;
  const react = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }]; },
    useRef(current) { const i = cursor++; return slots[i] ??= { current }; },
    useMemo(fn, deps) { const i = cursor++, old = slots[i];
      if (!old || deps.some((dep, j) => dep !== old.deps[j])) slots[i] = { deps, value: fn() };
      return slots[i].value; },
    useCallback(fn, deps) { return react.useMemo(() => fn, deps); },
    useEffect(fn, deps) { const i = cursor++, old = slots[i];
      if (!old || deps.some((dep, j) => dep !== old.deps[j])) {
        slots[i] = { deps, cleanup: old?.cleanup };
        effects.push(() => { slots[i].cleanup?.(); slots[i].cleanup = fn(); });
      } },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  };
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const result = { exports: {} }; cache.set(name, result);
    vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', name), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
    }).outputText, { exports: result.exports, module: result, Date, Error, Math, Number, Promise,
      setTimeout(fn) { timers.set(++timerId, fn); return timerId; }, clearTimeout: (id) => timers.delete(id),
      setInterval: () => 0, clearInterval() {},
      require(id) {
        if (id === 'react') return { ...react, default: react, __esModule: true };
        if (id === 'react-native') return {
          ...Object.fromEntries(['ActivityIndicator', 'FlatList', 'Modal', 'Pressable', 'Text', 'View'].map((key) => [key, key])),
          Platform: { OS: 'android' }, StatusBar: {},
          Animated: { Value: class { setValue() {} }, View: 'Animated.View',
            timing: () => ({ start: (fn) => fn?.({ finished: true }) }) },
          AppState: { addEventListener: (_, fn) => { listeners.background = fn; return { remove() {} }; } },
          BackHandler: { addEventListener: (_, fn) => { listeners.back = fn; return { remove() {} }; } },
        };
        if (id === 'react-native-safe-area-context') return { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) };
        if (id === './libraryRepository') return {
          persistProgress: async (_id, progress) => writes.push({ ...progress }),
          loadBookmarks: async () => [],
          saveBookmark: async () => {},
          deleteBookmark: async () => {},
        };
        if (id === './appStyles') return { styles: {} };
        if (id === './readerBenchmark') return { readerBenchmark() {} };
        if (id === './useReaderHardware') return { useReaderHardware() {} };
        if (id === './ReaderDirectoryModal' || id === './ReaderSettingsModal' || id === './ReaderSearchModal') return { default: () => null };
        return load(id.replace('./', '') + '.ts');
      },
    });
    return result.exports;
  };
  const Reader = load('ReaderScreen.tsx').default;
  const props = {
    book: { id: 'resume', title: '测试' },
    reader: { chapters: [{ title: '第一章' }, { title: '第二章' }],
      loadChapter: async () => ({ title: '第一章', text: '短章正文。' }),
      ...(streaming ? { loadNextTextWindow: async () => ({ text: '', nextOffset: 10000, done: true }) } : {}) },
    initialChapter: { title: '第一章', text: '第一段。\n\n第二段。\n\n第三段。', startTextOffset: textOffset, textDone: true },
    initialProgress: { chapterIndex, scrollY, textOffset },
    initialPreferences: { fontSize: 18, lineSpacing: 1.9, darkMode: false, pageTurnMode: 'scroll' },
    onError(error) { throw new Error(error); }, onClose() {}, onPreferencesChange() {}, error: '',
  };
  const findList = (node) => node?.type === 'FlatList' ? node : (node?.children || []).flat(Infinity).map(findList).find(Boolean);
  return {
    writes, commands, props,
    render() { cursor = 0; const list = findList(Reader(props));
      list.props.ref.current = { scrollToOffset: (value) => commands.push(value.offset), scrollToEnd: () => commands.push('end') };
      effects.splice(0).forEach((fn) => fn()); return list.props; },
    timers() { const pending = [...timers.values()]; timers.clear(); pending.forEach((fn) => fn()); },
    background() { listeners.background('background'); },
    async close() { listeners.back(); await new Promise(setImmediate); },
    async settle() { await new Promise(setImmediate); },
  };
}

const layout = (list) => list.onLayout({ nativeEvent: { layout: { width: 360, height: 700 } } });
const scroll = (list, y) => list.onScroll({ nativeEvent: { contentOffset: { y } } });

test('delayed content layout restores saved position instead of overwriting it with startup zero', async () => {
  const h = harness(), list = h.render();
  h.timers(); // The scheduled 80ms restore runs before the native list is ready.
  scroll(list, 0);
  layout(list);
  list.onContentSizeChange(360, 4000);
  assert.equal(h.commands.at(-1), 1600, 'restore must be retried when native content becomes ready');
  h.background(); await h.settle();
  assert.equal(h.writes.at(-1).scrollY, 1600);
});

test('closing before restoration completes preserves the last durable position', async () => {
  const h = harness(), list = h.render();
  scroll(list, 0);
  await h.close();
  assert.equal(h.writes.at(-1).scrollY, 1600);
});

test('streaming startup viewability cannot replace the saved text anchor before restore', async () => {
  const h = harness({ streaming: true, scrollY: 0, textOffset: 2048 }), list = h.render();
  list.onViewableItemsChanged({ viewableItems: [{ isViewable: true, index: 0, item: { textOffset: 9000, text: '正文' } }] });
  await h.close();
  assert.equal(h.writes.at(-1).textOffset, 2048);
});

test('streaming viewability arriving after scroll still saves the newest visible anchor', async () => {
  const h = harness({ streaming: true, scrollY: 0 }), list = h.render();
  layout(list); list.onContentSizeChange(360, 4000); scroll(list, 0);
  scroll(list, 850);
  list.onViewableItemsChanged({ viewableItems: [{ isViewable: true, index: 1, item: { textOffset: 4096, text: '正文' } }] });
  h.timers(); await h.settle();
  assert.equal(h.writes.at(-1).textOffset, 4096);
});

test('restoration waits for viewport layout and retries after undersized content grows', async () => {
  const h = harness(), list = h.render();
  list.onContentSizeChange(360, 1000);
  assert.equal(h.commands.length, 0, 'content without a viewport is not ready');
  layout(list);
  scroll(list, 300); // Native clamp while only the first batch is measured.
  h.background(); await h.settle();
  assert.equal(h.writes.at(-1).scrollY, 1600);
  list.onContentSizeChange(360, 4000);
  assert.equal(h.commands.at(-1), 1600);
  scroll(list, 1600); // Native acknowledgement, then ordinary user scrolling.
  scroll(list, 1850);
  await h.close();
  assert.equal(h.writes.at(-1).scrollY, 1850);
});

test('a shortened chapter clamps a stale saved offset after its last block is laid out', async () => {
  const h = harness(), list = h.render();
  layout(list); list.onContentSizeChange(360, 1100);
  list.renderItem({ item: list.data.at(-1), index: list.data.length - 1 }).props.onLayout();
  assert.equal(h.commands.at(-1), 400);
  scroll(list, 400);
  await h.close();
  assert.equal(h.writes.at(-1).scrollY, 400);
});

test('paging backwards into a short chapter completes restoration even without a zero scroll event', async () => {
  const h = harness({ chapterIndex: 1, scrollY: 0 });
  let list = h.render(); layout(list); list.onContentSizeChange(360, 500);
  const tapLeft = () => {
    const touch = { nativeEvent: { pageX: 10, pageY: 200 } };
    list.onTouchStart(touch); list.onTouchEnd(touch);
  };
  tapLeft(); await h.settle();
  list = h.render(); layout(list); list.onContentSizeChange(360, 500);
  list.renderItem({ item: list.data.at(-1), index: list.data.length - 1 }).props.onLayout();
  // No native onScroll is emitted for an already-zero list. The next page turn
  // must still work, rather than staying disabled by a pending restore.
  h.timers(); await h.settle();
  list = h.render();
  const right = { nativeEvent: { pageX: 350, pageY: 200 } };
  list.onTouchStart(right); list.onTouchEnd(right);
  await h.settle(); h.render();
  await h.close();
  assert.equal(h.writes.at(-1).chapterIndex, 1);
});
