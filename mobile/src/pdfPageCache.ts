import { Directory, File, Paths } from 'expo-file-system';

export const MAX_PDF_MEMORY_ENTRIES = 24;
export const MAX_PDF_BOOK_DISK_PAGES = 24;
export const MAX_PDF_TOTAL_DISK_BYTES = 64 * 1024 * 1024;

const PDF_PAGE_CACHE_ROOT = 'pdf-pages';

function assertSafeBookId(bookId: string): void {
  if (!/^[a-z0-9_-]{1,128}$/i.test(bookId)) {
    throw new Error('本地书籍 ID 无效');
  }
}

export function getPdfBookCacheDir(bookId: string): Directory {
  assertSafeBookId(bookId);
  return new Directory(Paths.cache, PDF_PAGE_CACHE_ROOT, bookId);
}

export function getPdfPageCacheFile(bookId: string, pageIndex: number, widthBucket: number): File {
  const dir = getPdfBookCacheDir(bookId);
  if (!dir.exists) {
    dir.create({ idempotent: true, intermediates: true });
  }
  return new File(dir, `p${pageIndex}_w${widthBucket}.jpg`);
}

export function deletePdfPageCache(bookId: string): void {
  if (!/^[a-z0-9_-]{1,128}$/i.test(bookId)) return;
  try {
    const dir = new Directory(Paths.cache, PDF_PAGE_CACHE_ROOT, bookId);
    if (dir.exists) {
      dir.delete();
    }
  } catch {
    /* Cache cleanup is best-effort. */
  }
}

export function prunePdfBookCache(bookId: string, keepPageIndex?: number): void {
  try {
    const dir = getPdfBookCacheDir(bookId);
    if (!dir.exists) return;
    const files = dir.list().filter((entry): entry is File => entry instanceof File && !entry.name.includes('.tmp.'));
    if (files.length <= MAX_PDF_BOOK_DISK_PAGES) return;

    const sorted = files
      .map((file) => ({ file, mtime: file.lastModified ?? 0 }))
      .sort((a, b) => a.mtime - b.mtime);

    let toRemove = sorted.length - MAX_PDF_BOOK_DISK_PAGES;
    for (const item of sorted) {
      if (toRemove <= 0) break;
      if (keepPageIndex !== undefined && item.file.name.startsWith(`p${keepPageIndex}_`)) {
        continue;
      }
      try {
        item.file.delete();
        toRemove -= 1;
      } catch {
        /* Ignore locked or already deleted cache files. */
      }
    }
  } catch {
    /* Ignore cache pruning errors. */
  }
}

export function pruneGlobalPdfCache(activeBookId?: string): void {
  try {
    const root = new Directory(Paths.cache, PDF_PAGE_CACHE_ROOT);
    if (!root.exists) return;
    const allFiles: Array<{ file: File; size: number; mtime: number; isActiveBook: boolean }> = [];
    let totalBytes = 0;

    for (const sub of root.list()) {
      if (!(sub instanceof Directory)) continue;
      const isActiveBook = activeBookId !== undefined && sub.name === activeBookId;
      for (const entry of sub.list()) {
        if (!(entry instanceof File) || entry.name.includes('.tmp.')) continue;
        const size = entry.size ?? 0;
        totalBytes += size;
        allFiles.push({
          file: entry,
          size,
          mtime: entry.lastModified ?? 0,
          isActiveBook,
        });
      }
    }

    if (totalBytes <= MAX_PDF_TOTAL_DISK_BYTES) return;

    // Prefer evicting other books' older cache entries first.
    allFiles.sort((a, b) => {
      if (a.isActiveBook !== b.isActiveBook) return a.isActiveBook ? 1 : -1;
      return a.mtime - b.mtime;
    });

    for (const item of allFiles) {
      if (totalBytes <= MAX_PDF_TOTAL_DISK_BYTES) break;
      try {
        item.file.delete();
        totalBytes -= item.size;
      } catch {
        /* Ignore individual delete failures. */
      }
    }
  } catch {
    /* Ignore global cache pruning errors. */
  }
}
