import { Directory, File, Paths } from 'expo-file-system';

import { splitSourceRef } from './sourceIdentity';

export type ReaderChapter = { title: string; text: string };
type CacheRecord = ReaderChapter & { version: 1; bookId: string; chapterId: string; parserRevision?: string };

const cacheDirectory = () => new Directory(Paths.document, 'chapter-cache');
const MAX_COLLISION_PROBES = 32;

function validRemoteId(value: string): boolean {
  if (/^[0-9]{1,30}$/.test(value)) return true;
  if (!/^(?:web~[A-Za-z0-9_-]{1,2048}|[a-z][a-z0-9_]{0,39}~[A-Za-z0-9_-]{1,240})$/.test(value)) return false;
  try { splitSourceRef(value); return true; } catch { return false; }
}

function validateIds(bookId: string, chapterId: string): void {
  if (!validRemoteId(bookId) || !validRemoteId(chapterId)) throw new Error('小说或章节 ID 无效');
}

function hasUnsupportedCharacters(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code === 0xfffd || (code >= 0xe000 && code <= 0xf8ff)
      || (code >= 0xf0000 && code <= 0xffffd) || (code >= 0x100000 && code <= 0x10fffd)) return true;
  }
  return false;
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !hasUnsupportedCharacters(value);
}

function validTitle(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && !hasUnsupportedCharacters(value);
}

function isReaderChapter(value: unknown): value is ReaderChapter {
  if (!value || typeof value !== 'object') return false;
  const chapter = value as Record<string, unknown>;
  return validTitle(chapter.title) && validText(chapter.text);
}

// Four seeded FNV-1a passes keep paths short and filesystem-safe. Stored IDs are
// compared on read, and colliding identities take the next free suffix.
function hashIdentity(identity: string): string {
  const hashes = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  for (let pass = 0; pass < hashes.length; pass += 1) {
    let hash = hashes[pass] >>> 0;
    for (let index = 0; index < identity.length; index += 1) {
      hash ^= identity.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    hashes[pass] = hash;
  }
  return hashes.map((hash) => hash.toString(16).padStart(8, '0')).join('');
}

function cacheError(action: string, error: unknown): Error {
  const detail = error instanceof Error && error.message ? `：${error.message}` : '';
  return new Error(`章节缓存${action}失败${detail}`);
}

function cancelled(): Error {
  return new Error('下载已取消');
}

function checkCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw cancelled();
}

async function findCache(bookId: string, chapterId: string, parserRevision?: string): Promise<{ file?: File; chapter?: ReaderChapter }> {
  const directory = cacheDirectory();
  const identity = `${bookId}\u0000${chapterId}`;
  const stem = hashIdentity(identity);
  try { directory.create({ idempotent: true, intermediates: true }); }
  catch (error) { throw cacheError('目录创建', error); }

  for (let suffix = 0; suffix < MAX_COLLISION_PROBES; suffix += 1) {
    const name = suffix === 0 ? `${stem}.json` : `${stem}-${suffix.toString(16)}.json`;
    const file = new File(directory, name);
    let exists: boolean;
    try { exists = file.exists; } catch (error) { throw cacheError('读取', error); }
    if (!exists) return { file };

    let raw: string;
    try { raw = await file.text(); } catch (error) { throw cacheError('读取', error); }
    let record: unknown;
    try { record = JSON.parse(raw); } catch {
      try { file.delete(); } catch (error) { throw cacheError('损坏记录清理', error); }
      return { file };
    }
    if (!record || typeof record !== 'object') {
      try { file.delete(); } catch (error) { throw cacheError('损坏记录清理', error); }
      return { file };
    }
    const value = record as Record<string, unknown>;
    if (value.bookId !== bookId || value.chapterId !== chapterId) continue;
    // Keep the previous record until a corrected parser has fetched a replacement.
    if (value.parserRevision !== parserRevision) return { file };
    if (value.version === 1 && isReaderChapter(value)) return { file, chapter: { title: value.title, text: value.text } };
    try { file.delete(); } catch (error) { throw cacheError('损坏记录清理', error); }
    return { file };
  }
  throw new Error('章节缓存身份冲突过多，已停止探测');
}

export async function isChapterCached(
  bookId: string,
  chapterId: string,
  parserRevision?: string,
): Promise<boolean> {
  validateIds(bookId, chapterId);
  try {
    const found = await findCache(bookId, chapterId, parserRevision);
    return Boolean(found.chapter);
  } catch {
    return false;
  }
}

export async function deleteCachedChapter(bookId: string, chapterId: string): Promise<void> {
  if (!validRemoteId(bookId) || !validRemoteId(chapterId)) return;
  const directory = cacheDirectory();
  const stem = hashIdentity(`${bookId}\u0000${chapterId}`);
  for (let suffix = 0; suffix < MAX_COLLISION_PROBES; suffix += 1) {
    const name = suffix === 0 ? `${stem}.json` : `${stem}-${suffix.toString(16)}.json`;
    const file = new File(directory, name);
    let exists: boolean;
    try { exists = file.exists; } catch { return; }
    if (!exists) return;
    let raw: string;
    try { raw = await file.text(); } catch { continue; }
    try {
      const record: unknown = JSON.parse(raw);
      if (record && typeof record === 'object') {
        const value = record as Record<string, unknown>;
        if (value.bookId === bookId && value.chapterId === chapterId) {
          file.delete();
          return;
        }
      }
    } catch {
      try { file.delete(); } catch { /* Ignore cleanup error for corrupt entry. */ }
      return;
    }
  }
}

export async function deleteCachedChapters(bookId: string, chapterIds: readonly string[]): Promise<void> {
  for (const chapterId of chapterIds) {
    await deleteCachedChapter(bookId, chapterId);
  }
}

export async function cachedReaderChapter(
  bookId: string,
  chapterId: string,
  fallbackTitle: string,
  signal: AbortSignal | undefined,
  fetchChapter: () => Promise<ReaderChapter>,
  parserRevision?: string,
): Promise<ReaderChapter> {
  validateIds(bookId, chapterId);
  checkCancelled(signal);

  const found = await findCache(bookId, chapterId, parserRevision);
  checkCancelled(signal);
  if (found.chapter) return found.chapter;

  checkCancelled(signal);
  const fetched = await fetchChapter();
  checkCancelled(signal);
  let chapter: ReaderChapter | undefined;
  if (fetched && typeof fetched === 'object' && validText(fetched.text)) {
    const fetchedTitle: unknown = fetched.title;
    if (typeof fetchedTitle === 'string' && fetchedTitle.trim() && hasUnsupportedCharacters(fetchedTitle)) {
      throw new Error('来源返回的章节标题包含无效字符');
    }
    if (fetchedTitle !== undefined && typeof fetchedTitle !== 'string') {
      throw new Error('来源返回的章节标题无效');
    }
    if (typeof fetchedTitle === 'string' && fetchedTitle.trim()) {
      if (!validTitle(fetchedTitle)) throw new Error('来源返回的章节标题无效');
      chapter = { title: fetchedTitle, text: fetched.text };
    } else if (validTitle(fallbackTitle)) chapter = { title: fallbackTitle, text: fetched.text };
  }
  if (!chapter) throw new Error('来源返回的章节正文为空或包含无效字符');

  const record: CacheRecord = { version: 1, bookId, chapterId, parserRevision, title: chapter.title, text: chapter.text };
  const target = found.file!;
  const directory = cacheDirectory();
  const temporary = new File(directory, `${target.name}.${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}.tmp`);
  try {
    checkCancelled(signal);
    temporary.create({ intermediates: true, overwrite: true });
    temporary.write(JSON.stringify(record));
    checkCancelled(signal);
    temporary.moveSync(target, { overwrite: true });
  } catch (error) {
    try { if (temporary.exists) temporary.delete(); } catch { /* Preserve the original save error. */ }
    if (signal?.aborted) throw cancelled();
    throw cacheError('保存', error);
  }
  return chapter;
}
