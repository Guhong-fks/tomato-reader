export type ReaderBlock = { text: string; paragraphEnd: boolean; textOffset: number };

const MAX_READER_BLOCK_LENGTH = 720;

/** Split streamed text into virtualized blocks with byte positions in the UTF-8 source. */
export function createReaderBlocks(text: string, textOffset = 0, crlfOffsets: readonly number[] = []): ReaderBlock[] {
  const blocks: ReaderBlock[] = [];
  let scanIndex = 0;
  let scannedBytes = 0;
  let crlfIndex = 0;
  let crlfBytes = 0;

  const byteOffsetAt = (index: number): number => {
    while (scanIndex < index) {
      const value = text.charCodeAt(scanIndex);
      if (value >= 0xd800 && value <= 0xdbff && scanIndex + 1 < text.length) {
        const next = text.charCodeAt(scanIndex + 1);
        if (next >= 0xdc00 && next <= 0xdfff) {
          scannedBytes += 4;
          scanIndex += 2;
          continue;
        }
      }
      scannedBytes += value <= 0x7f ? 1 : value <= 0x7ff ? 2 : 3;
      scanIndex += 1;
    }
    while (crlfIndex < crlfOffsets.length && crlfOffsets[crlfIndex] < index) {
      crlfBytes += 1;
      crlfIndex += 1;
    }
    return textOffset + scannedBytes + crlfBytes;
  };

  const addParagraph = (rawStart: number, rawEnd: number) => {
    let start = rawStart;
    while (start < rawEnd && isWhitespace(text.charCodeAt(start))) start += 1;
    let end = rawEnd;
    while (end > start && isWhitespace(text.charCodeAt(end - 1))) end -= 1;

    while (start < end) {
      let next = Math.min(start + MAX_READER_BLOCK_LENGTH, end);
      if (next < end) {
        const minimumBreak = start + Math.floor(MAX_READER_BLOCK_LENGTH / 2);
        const newline = text.lastIndexOf('\n', next - 1);
        if (newline >= minimumBreak) next = newline + 1;
        else {
          for (let index = next - 1; index >= minimumBreak; index -= 1) {
            if ('。！？；，、'.includes(text[index])) {
              next = index + 1;
              break;
            }
          }
        }
        const lastCodeUnit = text.charCodeAt(next - 1);
        if (lastCodeUnit >= 0xd800 && lastCodeUnit <= 0xdbff) next -= 1;
      }
      if (next <= start) next = Math.min(start + MAX_READER_BLOCK_LENGTH, end);
      blocks.push({ text: text.slice(start, next), paragraphEnd: next >= end, textOffset: byteOffsetAt(start) });
      start = next;
    }
  };

  const paragraphBreak = /\n{2,}/g;
  let paragraphStart = 0;
  let match: RegExpExecArray | null;
  while ((match = paragraphBreak.exec(text)) !== null) {
    addParagraph(paragraphStart, match.index);
    paragraphStart = paragraphBreak.lastIndex;
  }
  addParagraph(paragraphStart, text.length);

  return blocks.length ? blocks : [{ text, paragraphEnd: true, textOffset }];
}

function isWhitespace(code: number): boolean {
  return code === 0x09 || code === 0x0a || code === 0x0b || code === 0x0c || code === 0x0d
    || code === 0x20 || code === 0xa0 || code === 0x1680
    || (code >= 0x2000 && code <= 0x200a) || code === 0x2028 || code === 0x2029
    || code === 0x202f || code === 0x205f || code === 0x3000 || code === 0xfeff;
}
