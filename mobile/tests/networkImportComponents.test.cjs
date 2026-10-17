const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const ts = require('typescript');

function loadComponent(filename) {
  const react = {
    Fragment: 'Fragment',
    createElement(type, props, ...children) { return { type, props: props || {}, children }; },
  };
  const native = Object.fromEntries(
    ['FlatList', 'Pressable', 'Text', 'TextInput', 'View'].map((name) => [name, name]),
  );
  const loaded = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src', filename), 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React },
  }).outputText;
  vm.runInNewContext(output, {
    exports: loaded.exports,
    module: loaded,
    require(id) {
      if (id === 'react') return { ...react, default: react, __esModule: true };
      if (id === 'react-native') return native;
      if (id === './appStyles') return { styles: {} };
      throw new Error(`Unexpected import: ${id}`);
    },
  });
  return loaded.exports.default;
}

function render(node) {
  if (Array.isArray(node)) return node.map(render);
  if (!node || typeof node !== 'object') return node;
  if (typeof node.type === 'function') return render(node.type(node.props));
  if (node.type === 'FlatList' && typeof node.props.renderItem === 'function') {
    const items = (node.props.data || []).map((item, index) => render(node.props.renderItem({ item, index })));
    const header = node.props.ListHeaderComponent ? render(node.props.ListHeaderComponent) : null;
    node.children = [...(header ? [header] : []), ...(node.children || []).map(render), ...items];
    return node;
  }
  node.children = (node.children || []).map(render);
  return node;
}

function nodes(tree) {
  const found = [];
  const visit = (node) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object') return;
    found.push(node);
    (node.children || []).forEach(visit);
  };
  visit(tree);
  return found;
}

function textContent(node) {
  if (Array.isArray(node)) return node.map(textContent).join('');
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || typeof node !== 'object') return '';
  return textContent(node.children || []);
}

test('search results preserve source labels and source-selection callbacks', () => {
  const NetworkSearchResults = loadComponent('NetworkSearchResults.tsx');
  const source = { id: 'source-book', title: '测试书', author: '作者', sourceName: '测试书源' };
  const selected = [];
  const tree = render(NetworkSearchResults({
    groups: [{ id: source.id, title: source.title, author: source.author, sources: [source] }],
    sourceResultCount: 1,
    busy: false,
    error: '',
    availability: {},
    onSelectSource: (book) => selected.push(book),
  }));
  const rendered = nodes(tree);
  assert.ok(rendered.some((node) => textContent(node) === '找到 1 本书 · 共 1 条匹配结果'));
  const sourceButton = rendered.find((node) => node.type === 'Pressable'
    && node.props.accessibilityLabel === '测试书源 未试读 · 点击检查');
  assert.ok(sourceButton);
  sourceButton.props.onPress();
  assert.equal(selected[0], source);
});

test('chapter range fields keep numeric-only input and disabled state', () => {
  const ChapterRangeSelector = loadComponent('ChapterRangeSelector.tsx');
  const changed = [];
  const tree = render(ChapterRangeSelector({
    chapterCount: 20,
    start: '1',
    end: '20',
    valid: true,
    editable: false,
    onChangeStart: (value) => changed.push(['start', value]),
    onChangeEnd: (value) => changed.push(['end', value]),
  }));
  const inputs = nodes(tree).filter((node) => node.type === 'TextInput');
  assert.equal(inputs.length, 2);
  assert.ok(inputs.every((input) => input.props.editable === false));
  inputs[0].props.onChangeText('4章');
  inputs[1].props.onChangeText('2x0');
  assert.deepEqual(changed, [['start', '4'], ['end', '20']]);
});

test('source details preserve web preview and online-reading actions', () => {
  const RemoteSourceDetails = loadComponent('RemoteSourceDetails.tsx');
  const opened = [];
  let readingStarted = 0;
  const book = {
    id: 'web-book', title: '网页测试书', author: '作者', sourceId: 'web',
    sourceName: '测试网页', resourceUrl: 'https://example.org/book',
  };
  const tree = render(RemoteSourceDetails({
    book,
    chapterCount: 8,
    busy: false,
    verified: true,
    preview: '试读正文片段',
    onOpenResource: (url) => opened.push(url),
    onStartOnlineReading: () => { readingStarted += 1; },
  }));
  const rendered = nodes(tree);
  assert.ok(rendered.some((node) => textContent(node) === '试读正文片段'));
  const buttons = rendered.filter((node) => node.type === 'Pressable');
  const resourceButton = buttons.find((button) => textContent(button).includes('打开原网页'));
  const readingButton = buttons.find((button) => button.props.accessibilityLabel === '进入在线阅读模式');
  assert.ok(resourceButton);
  assert.ok(readingButton);
  assert.equal(readingButton.props.disabled, false);
  resourceButton.props.onPress();
  readingButton.props.onPress();
  assert.deepEqual(opened, ['https://example.org/book']);
  assert.equal(readingStarted, 1);
});
