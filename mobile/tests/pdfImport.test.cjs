const assert = require('node:assert/strict');
const test = require('node:test');

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];

function hasPdfHeader(chunk) {
  const limit = Math.min(chunk.length, 1024) - PDF_MAGIC.length;
  for (let offset = 0; offset <= limit; offset += 1) {
    let matched = true;
    for (let i = 0; i < PDF_MAGIC.length; i += 1) {
      if (chunk[offset + i] !== PDF_MAGIC[i]) {
        matched = false;
        break;
      }
    }
    if (matched) return true;
  }
  return false;
}

test('PDF magic header check accepts valid PDF headers and rejects non-PDF bytes', () => {
  assert.equal(hasPdfHeader(Buffer.from('%PDF-1.7\n...')), true);
  assert.equal(hasPdfHeader(Buffer.concat([Buffer.alloc(128, 0x20), Buffer.from('%PDF-2.0\n')])), true);
  assert.equal(hasPdfHeader(Buffer.from('PK\x03\x04')), false);
  assert.equal(hasPdfHeader(Buffer.from('<html><body>not a pdf</body></html>')), false);
  assert.equal(hasPdfHeader(Buffer.alloc(0)), false);
});
