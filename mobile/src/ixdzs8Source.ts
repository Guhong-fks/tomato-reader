import { nativeRequestText } from './nativeHttp';
import { elements, parseHtml, textContent, type HtmlNode } from './htmlTree';
import { sourceRef } from './sourceIdentity';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';

const BASE = 'https://ixdzs8.com';
const SOURCE = 'ixdzs8';
const NAME = '爱下电子书';
const DIGITS = /^[0-9]{1,12}$/;
const DAMAGED = /[\uE000-\uF8FF\uFFFD]/u;
const hasClass = (node: HtmlNode, name: string) => (node.attrs.class ?? '').split(/\s+/).includes(name);
const clean = (value: string) => value.replace(/\s+/g, ' ').trim();

function bookUrl(raw: string): string {
  if (!DIGITS.test(raw)) throw new Error('爱下电子书书籍 ID 无效');
  return `${BASE}/read/${raw}/`;
}
export function ixdzs8BookIdFromUrl(input: string): string | undefined {
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.hostname !== 'ixdzs8.com'
      || url.username || url.password || url.port || url.search || url.hash) return;
    return /^\/read\/([0-9]{1,12})\/$/.exec(url.pathname)?.[1];
  } catch { return; }
}
function bookLink(href: string): string | undefined {
  try { return ixdzs8BookIdFromUrl(new URL(href, BASE).href); } catch { return; }
}
function check(signal?: AbortSignal) { if (signal?.aborted) throw new Error('请求已取消'); }

// Follow only the site's own, single browser-verification navigation. Never execute page scripts.
async function publicHtml(url: string, referer: string, signal?: AbortSignal): Promise<string> {
  const options = { headers: { Referer: referer }, credentials: 'include' as const };
  let html = await nativeRequestText(url, signal, 18000, options);
  check(signal);
  if (/正在验证浏览器|正在進行安全驗證/.test(html)) {
    const token = /(?:let|var|const)\s+token\s*=\s*["']([A-Za-z0-9+/_=-]{1,1024})["']/.exec(html)?.[1];
    if (!token || !/window\.location\.href\s*=\s*location\.pathname\s*\+\s*["']\?challenge=["']\s*\+\s*encodeURIComponent\(token\)/.test(html)) {
      throw new Error('爱下电子书需要网站验证，请打开原网页或更换来源');
    }
    const challengeUrl = new URL(new URL(url).pathname, BASE);
    challengeUrl.searchParams.set('challenge', token);
    html = await nativeRequestText(challengeUrl.href, signal, 18000,
      { ...options, verificationReturnUrl: `${challengeUrl.origin}${challengeUrl.pathname}` });
    check(signal);
    if (/正在验证浏览器|正在進行安全驗證|captcha/i.test(html)) {
      throw new Error('爱下电子书验证未完成，请打开原网页或更换来源');
    }
    // The declared navigation drops the search query. Restore it after that single hop.
    if (new URL(url).search) {
      html = await nativeRequestText(url, signal, 18000, options);
      check(signal);
    }
  }
  if (/正在验证浏览器|正在進行安全驗證|captcha|连接数据库失败/i.test(html)) {
    throw new Error('爱下电子书验证未完成，请打开原网页或更换来源');
  }
  return html;
}

export function parseIxdzs8Search(html: string): RemoteBook[] {
  const root = parseHtml(html);
  const rows = elements(root, (node) => node.tag === 'li' && hasClass(node, 'burl'));
  if (!rows.length && !/搜索下载-爱下电子书/.test(html)) throw new Error('爱下电子书搜索页无效');
  const results: RemoteBook[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const heading = elements(row, (node) => hasClass(node, 'bname'))[0];
    const anchor = heading && elements(heading, (node) => node.tag === 'a')[0];
    const raw = anchor && bookLink(anchor.attrs.href ?? '');
    const title = anchor ? clean(textContent(anchor)) : '';
    const authorNode = elements(row, (node) => hasClass(node, 'bauthor'))[0];
    const author = authorNode ? clean(textContent(authorNode)) : '';
    if (!raw || !title || DAMAGED.test(title + author) || seen.has(raw)) continue;
    seen.add(raw);
    const description = elements(row, (node) => hasClass(node, 'l-p2'))[0];
    results.push({ id: sourceRef(SOURCE, raw), title, author,
      description: description ? clean(textContent(description)).slice(0, 500) : '', coverUrl: '',
      sourceId: SOURCE, sourceName: NAME, resourceUrl: bookUrl(raw) });
  }
  return results.slice(0, 40);
}
export async function ixdzs8Search(keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
  check(signal);
  if (!keyword.trim()) return [];
  return parseIxdzs8Search(await publicHtml(`${BASE}/bsearch?q=${encodeURIComponent(keyword.trim())}`, `${BASE}/`, signal));
}

export function parseIxdzs8Catalog(raw: string, info: string, payload: unknown): RemoteCatalog {
  bookUrl(raw);
  const root = parseHtml(info);
  const meta = (property: string) => elements(root, (node) => node.tag === 'meta' && node.attrs.property === property)[0]?.attrs.content ?? '';
  if (ixdzs8BookIdFromUrl(meta('og:novel:read_url')) !== raw) throw new Error('爱下电子书目录与书籍不一致');
  const title = clean(meta('og:novel:book_name'));
  const author = clean(meta('og:novel:author'));
  if (!title || DAMAGED.test(title + author)) throw new Error('爱下电子书书名或作者无效');
  const value = payload as { rs?: unknown; data?: unknown } | null;
  if (!value || typeof value !== 'object' || value.rs !== 200 || !Array.isArray(value.data) || value.data.length > 30000) {
    throw new Error('爱下电子书返回无效目录');
  }
  const chapters: RemoteCatalog['chapters'] = [];
  const seen = new Set<string>();
  for (const entry of value.data) {
    if (!entry || typeof entry !== 'object') throw new Error('爱下电子书目录条目无效');
    const row = entry as { ctype?: unknown; ordernum?: unknown; title?: unknown };
    if (row.ctype === '1') continue; // Volume headings are not readable chapters.
    if (row.ctype !== '0' || (typeof row.ordernum !== 'string' && typeof row.ordernum !== 'number')
      || !/^[1-9][0-9]{0,11}$/.test(String(row.ordernum)) || typeof row.title !== 'string'
      || !clean(row.title) || DAMAGED.test(row.title)) throw new Error('爱下电子书目录条目无效');
    const chapterId = sourceRef(SOURCE, `${raw}_p${row.ordernum}`);
    if (seen.has(chapterId)) throw new Error('爱下电子书目录章节重复');
    seen.add(chapterId);
    chapters.push({ id: chapterId, title: clean(row.title) });
  }
  if (!chapters.length) throw new Error('爱下电子书目录没有可读章节');
  return { title, author, sourceId: SOURCE, sourceName: NAME, chapters };
}
export async function ixdzs8Catalog(raw: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  const url = bookUrl(raw);
  const info = await publicHtml(url, `${BASE}/`, signal);
  const json = await nativeRequestText(`${BASE}/novel/clist/`, signal, 18000, {
    method: 'POST', body: `bid=${raw}`, credentials: 'include',
    headers: { Referer: url, Origin: BASE, 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8', 'X-Requested-With': 'XMLHttpRequest' },
  });
  check(signal);
  let payload: unknown;
  try { payload = JSON.parse(json); } catch { throw new Error('爱下电子书目录响应无效或需要验证'); }
  return parseIxdzs8Catalog(raw, info, payload);
}

export function parseIxdzs8Chapter(html: string, expectedTitle: string): DecodedReaderChapter {
  const root = parseHtml(html);
  const content = elements(root, (node) => node.tag === 'article' && hasClass(node, 'page-content'))[0];
  const header = elements(root, (node) => hasClass(node, 'page-d-top'))[0];
  const heading = header && elements(header, (node) => node.tag === 'h1')[0];
  const title = heading ? clean(textContent(heading)) : '';
  if (!content || !title || title !== clean(expectedTitle)) throw new Error('爱下电子书正文标题与目录不一致或正文缺失');
  const section = elements(content, (node) => node.tag === 'section')[0];
  if (!section) throw new Error('爱下电子书未返回正文段落');
  const paragraphs = elements(section, (node) => {
    if (node.tag !== 'p') return false;
    for (let ancestor: HtmlNode | undefined = node; ancestor && ancestor !== section; ancestor = ancestor.parent) {
      if (hasClass(ancestor, 'abg') || hasClass(ancestor, 'ad')) return false;
    }
    return true;
  });
  const text = paragraphs.map((node) => clean(textContent(node))).filter(Boolean).join('\n\n');
  if (text.length < 100 || DAMAGED.test(text) || /验证码|正在验证浏览器|连接数据库失败/.test(text)) throw new Error('爱下电子书正文无效或损坏');
  if (elements(root, (node) => node.tag === 'a' && /^(?:下一页|下页)$/.test(clean(textContent(node)))).length) {
    throw new Error('爱下电子书正文分页尚未支持，已停止保存');
  }
  return { title, text };
}
export async function ixdzs8Chapter(rawBookId: string, rawChapterId: string, fallbackTitle: string,
  signal?: AbortSignal): Promise<DecodedReaderChapter> {
  const match = /^([0-9]{1,12})_p([1-9][0-9]{0,11})$/.exec(rawChapterId);
  if (!match || match[1] !== rawBookId) throw new Error('爱下电子书章节不属于此书籍');
  const url = `${bookUrl(rawBookId)}p${match[2]}.html`;
  return parseIxdzs8Chapter(await publicHtml(url, bookUrl(rawBookId), signal), fallbackTitle);
}
