const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const readerSource = fs.readFileSync(path.join(__dirname, '../src/ReaderScreen.tsx'), 'utf8');
const stylesSource = fs.readFileSync(path.join(__dirname, '../src/appStyles.ts'), 'utf8');
const appSource = fs.readFileSync(path.join(__dirname, '../App.tsx'), 'utf8');

test('minimal chapter and clock chrome reserve space outside the scrolling text', () => {
  const headerIndex = readerSource.indexOf('style={styles.readerMinimalHeader}');
  const contentIndex = readerSource.indexOf('<Animated.View', headerIndex);
  const footerIndex = readerSource.indexOf('style={styles.readerMinimalFooter}', contentIndex);
  const chapterBadgeStyle = stylesSource.match(/readerChapterBadge:\s*\{[^}]+\}/)?.[0] ?? '';
  const clockBadgeStyle = stylesSource.match(/readerClockBadge:\s*\{[^}]+\}/)?.[0] ?? '';

  assert.ok(headerIndex >= 0 && headerIndex < contentIndex && contentIndex < footerIndex);
  assert.doesNotMatch(chapterBadgeStyle, /position:\s*'absolute'/);
  assert.doesNotMatch(clockBadgeStyle, /position:\s*'absolute'/);
});

test('reader content is inset from device cutouts and the bottom system bar', () => {
  assert.match(appSource, /<SafeAreaProvider style=\{styles\.root\}>/);
  assert.match(readerSource, /useSafeAreaInsets/);
  assert.match(readerSource, /Math\.max\(insets\.top, NativeStatusBar\.currentHeight \?\? 0\)/);
  assert.match(readerSource, /paddingTop:\s*safeTopInset/);
  assert.match(readerSource, /paddingBottom:\s*insets\.bottom/);
});
