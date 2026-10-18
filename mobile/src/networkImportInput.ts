import { canonicalWebUrl } from './webNovelParser';

export type NetworkImportInput =
  | { kind: 'links'; links: string[] }
  | { kind: 'keyword'; keyword: string }
  | { kind: 'error'; message: string };

const MAX_INPUT_LENGTH = 8000;
const LINK_PATTERN = /(?:https?:\/\/|www\.)[^\s<>"'“”‘’]+|(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?(?:\/[^\s<>"'“”‘’]*)?|(?:[\p{L}\d](?:[\p{L}\d-]*[\p{L}\d])?\.)+[\p{L}]{2,}(?::\d+)?(?:\/[^\s<>"'“”‘’]*)?/giu;
const TRAILING_PUNCTUATION = /[，。！？；：、,.!?;:]$/u;
const OPENERS: Record<string, string> = { ')': '(', ']': '[', '}': '{', '）': '（', '】': '【', '》': '《', '」': '「', '』': '『' };

function stripSharePunctuation(value: string): string {
  let result = value;
  while (result && (TRAILING_PUNCTUATION.test(result) || /[）】》」』]$/u.test(result))) result = result.slice(0, -1);
  // Strip closing parentheses/brackets only when they have no matching opener in the URL.
  let changed = true;
  while (changed && result) {
    changed = false;
    const closer = result.at(-1)!;
    const opener = OPENERS[closer];
    if (opener) {
      const openCount = [...result].filter((c) => c === opener).length;
      const closeCount = [...result].filter((c) => c === closer).length;
      if (closeCount > openCount) { result = result.slice(0, -1); changed = true; }
    }
  }
  return result;
}

/** Parse pasted share text into safe public links, a search keyword, or an explicit error. */
export function parseNetworkImportInput(raw: string): NetworkImportInput {
  if (typeof raw !== 'string') return { kind: 'error', message: '请输入有效内容' };
  if (raw.length > MAX_INPUT_LENGTH) return { kind: 'error', message: '输入内容过长，请控制在 8000 字以内' };
  const trimmed = raw.trim();
  if (!trimmed) return { kind: 'error', message: '请输入目录网址或书名' };
  // Inputs containing only 9+ digits are retired source IDs; shorter numbers remain searchable titles.
  if (/^\d{9,}$/.test(trimmed)) {
    return { kind: 'error', message: '数字 ID 来源已下线，请使用书名搜索或粘贴目录网址' };
  }

  // Reject unsafe schemes before extracting domains that happen to appear inside them.
  if (/\b(?:javascript|file|data):/i.test(trimmed)) return { kind: 'error', message: '不支持此类网址协议' };
  if (/\b(?!https?:\/\/)[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) {
    return { kind: 'error', message: '仅支持 HTTP(S) 网页地址' };
  }

  const candidates = [...trimmed.matchAll(LINK_PATTERN)].map((match) => stripSharePunctuation(match[0]));
  const links: string[] = [];
  for (const candidate of candidates) {
    const withScheme = /^www\./i.test(candidate) || !/^[a-z][a-z\d+.-]*:/i.test(candidate)
      ? `https://${candidate}` : candidate;
    let canonical: string;
    try { canonical = canonicalWebUrl(withScheme); }
    catch (error) { return { kind: 'error', message: error instanceof Error ? error.message : '网页地址无效' }; }
    if (!links.includes(canonical)) links.push(canonical);
  }
  if (links.length) return { kind: 'links', links };

  // Explicit schemes indicate an attempted URL. Do not reinterpret unsafe or malformed URLs as search text.
  if (/[a-z][a-z\d+.-]*:\/\//i.test(trimmed)) {
    try { canonicalWebUrl(trimmed); }
    catch (error) { return { kind: 'error', message: error instanceof Error ? error.message : '网页地址无效' }; }
    return { kind: 'error', message: '网页地址无效' };
  }
  return { kind: 'keyword', keyword: trimmed };
}
