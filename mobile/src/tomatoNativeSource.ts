import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './fanqieHtml';
import { nativeRequestText } from './nativeHttp';
import { parseTomatoSearch, parseTomatoCatalog, parseTomatoChapter } from './tomatoNativeParser';

// Existing public upstream, now contacted by the phone. No self-hosted downloader required.
// This source retains legacy numeric identities and never embeds an operator API key.
export const TOMATO_PUBLIC_API = 'http://101.35.133.34:5000';

async function payload(path: string, key: string, value: string, signal?: AbortSignal): Promise<unknown> {
  const url = `${TOMATO_PUBLIC_API}${path}?${key}=${encodeURIComponent(value)}${path === '/api/search' ? '&offset=0' : ''}`;
  const text = await nativeRequestText(url, signal, 45000);
  try { return JSON.parse(text); } catch { throw new Error('番茄公共 API 返回无效 JSON'); }
}

function validId(id: string) {
  if (!/^[0-9]{1,30}$/.test(id)) throw new Error('番茄小说或章节 ID 无效');
}

export function tomatoIdFromUrl(input: string): string | undefined {
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || !['fanqienovel.com', 'www.fanqienovel.com'].includes(url.hostname)
      || url.username || url.password || url.port || url.search || url.hash) return;
    return /^\/page\/([0-9]{1,30})\/?$/.exec(url.pathname)?.[1];
  } catch { return; }
}

export async function tomatoNativeSearch(keyword: string): Promise<RemoteBook[]> {
  return parseTomatoSearch(await payload('/api/search', 'key', keyword));
}

export async function tomatoNativeCatalog(id: string, signal?: AbortSignal): Promise<RemoteCatalog> {
  validId(id);
  const [detail, directory] = await Promise.all([
    payload('/api/detail', 'book_id', id, signal), payload('/api/book', 'book_id', id, signal),
  ]);
  return parseTomatoCatalog(detail, directory);
}

export async function tomatoNativeChapter(bookId: string, chapterId: string, title: string, signal?: AbortSignal): Promise<DecodedReaderChapter> {
  validId(bookId); validId(chapterId);
  return parseTomatoChapter(await payload('/api/raw_full', 'item_id', chapterId, signal), title);
}
