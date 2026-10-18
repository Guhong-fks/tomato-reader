import { strFromU8 } from 'fflate';
import { GBK_TABLE } from './gbkTable';

// Decode UTF-8 and GBK locally without relying on TextDecoder encoding support.
export function decodeWebText(bytes: Uint8Array, contentType: string): string {
  const head = String.fromCharCode(...bytes.slice(0, 1024));
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]
    ?? /charset\s*=\s*["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  if (/^(utf-8|utf8)$/i.test(charset)) {
    const text = strFromU8(bytes);
    if (text.includes('\ufffd')) throw new Error('网页编码异常，已停止保存');
    return text;
  }
  if (!/^(gbk|gb2312|gb18030)$/i.test(charset)) throw new Error(`暂不支持网页编码：${charset}`);
  const result: string[] = [];
  for (let index = 0; index < bytes.length; index += 1) {
    const lead = bytes[index];
    if (lead < 0x80) { result.push(String.fromCharCode(lead)); continue; }
    if (lead === 0x80) { result.push('€'); continue; }
    const trail = bytes[++index];
    if (lead < 0x81 || lead > 0xfe || trail === undefined || trail < 0x40 || trail > 0xfe || trail === 0x7f) {
      throw new Error('网页含有无效或不支持的 GBK 字符，已停止保存');
    }
    const character = GBK_TABLE[(lead - 0x81) * 191 + trail - 0x40];
    if (!character || character === '\ufffd') throw new Error('网页含有未知 GBK 字符，已停止保存');
    result.push(character);
  }
  return result.join('');
}
