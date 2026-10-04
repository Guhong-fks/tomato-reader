import type { RemoteBook } from './tomatoApi';

export type BookSearchGroup = {
  /** Stable key taken from the first result in this group. */
  id: string;
  /** Display values from the first result, without normalization. */
  title: string;
  author: string;
  /** Original results in input order, preserving each source's book identity. */
  sources: RemoteBook[];
};

const UNKNOWN_AUTHORS = new Set(['未知', '作者未知', '未知作者', '佚名', '匿名', '不详', 'unknown', 'anonymous', 'n/a']);

function normalize(value: string): string {
  return value.normalize('NFKC').replace(/[《》]/g, '').replace(/[\s\p{P}\p{S}]/gu, '').toLocaleLowerCase();
}

function knownAuthor(author: string): string | undefined {
  const normalized = normalize(author);
  return normalized && !UNKNOWN_AUTHORS.has(normalized) ? normalized : undefined;
}

/** Groups equivalent search results while retaining each original source result. */
export function groupSearchBooks(books: RemoteBook[]): BookSearchGroup[] {
  const groups: BookSearchGroup[] = [];
  const seenIds = new Set<string>();

  for (const book of books) {
    if (seenIds.has(book.id)) continue;
    seenIds.add(book.id);

    const titleKey = normalize(book.title);
    const authorKey = knownAuthor(book.author);
    const sourceId = book.sourceId;
    const group = titleKey && authorKey && sourceId
      ? groups.find((candidate) => {
        if (normalize(candidate.title) !== titleKey || knownAuthor(candidate.author) !== authorKey) return false;
        return candidate.sources.some((source) => Boolean(source.sourceId));
      })
      : undefined;

    if (group) group.sources.push(book);
    else groups.push({ id: book.id, title: book.title, author: book.author, sources: [book] });
  }

  return groups;
}
