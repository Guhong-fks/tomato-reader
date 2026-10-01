const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// Legacy source IDs match Python. The phone-only web source encodes canonical URLs.
export function sourceRef(site: string, raw: string): string {
  const validRaw = site === 'web' ? /^https?:\/\/[\x21-\x7e]{1,1528}$/.test(raw) && raw.length <= 1536
    : /^[A-Za-z0-9_-]{1,180}$/.test(raw);
  if (!/^[a-z][a-z0-9_]{0,39}$/.test(site) || !validRaw) throw new Error('书源 ID 无效');
  let bits = 0, value = 0, token = '';
  for (const char of raw) {
    value = (value << 8) | char.charCodeAt(0); bits += 8;
    while (bits >= 6) { bits -= 6; token += alphabet[(value >>> bits) & 63]; }
  }
  if (bits) token += alphabet[(value << (6 - bits)) & 63];
  return `${site}~${token}`;
}

export function splitSourceRef(ref: string): { site: string; raw: string } {
  const match = /^([a-z][a-z0-9_]{0,39})~([A-Za-z0-9_-]{1,2048})$/.exec(ref);
  if (!match) throw new Error('书源 ID 无效');
  let bits = 0, value = 0, raw = '';
  for (const char of match[2]) {
    value = (value << 6) | alphabet.indexOf(char); bits += 6;
    if (bits >= 8) { bits -= 8; raw += String.fromCharCode((value >>> bits) & 255); }
  }
  if (sourceRef(match[1], raw) !== ref) throw new Error('书源 ID 无效');
  return { site: match[1], raw };
}
