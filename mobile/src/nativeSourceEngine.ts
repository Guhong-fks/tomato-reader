import { nativeRequestText } from './nativeHttp';
import type { RemoteBook, RemoteCatalog } from './tomatoApi';
import type { DecodedReaderChapter } from './readerContent';

export type SiteUrlPolicy = {
  rejectQuery?: boolean;
  rejectHash?: boolean;
  rejectProtocolRelative?: boolean;
  rejectWhitespace?: boolean;
  rejectBackslashOrControl?: boolean;
  rejectDotSegments?: boolean;
  rejectExplicitPort?: boolean;
};

export type NativeSiteRule = {
  id: string;
  name: string;
  origin: string;
  hosts: readonly string[];
  bookIdPattern: RegExp;
  bookPathPattern: RegExp;
  bookPath: (raw: string) => string;
  invalidBookIdMessage: string;
  includeResourceUrl?: boolean;
  urlPolicy?: SiteUrlPolicy;
  resolveBookId?: (input: string) => string | undefined;
};

type NativeRequestOptions = NonNullable<Parameters<typeof nativeRequestText>[3]>;

export type NativeSourceRule = NativeSiteRule & {
  search?: (keyword: string, signal?: AbortSignal) => Promise<RemoteBook[]>;
  catalog?: (rawBookId: string, signal?: AbortSignal) => Promise<RemoteCatalog>;
  chapter?: (rawBookId: string, rawChapterId: string, title: string,
    signal?: AbortSignal) => Promise<DecodedReaderChapter>;
};

function checkSignal(signal: AbortSignal | undefined, message: string): void {
  if (signal?.aborted) throw new Error(message);
}

export async function requestSourceText(url: string, signal?: AbortSignal, timeoutMs = 25000,
  options: NativeRequestOptions = {}, cancellationMessage = '请求已取消'): Promise<string> {
  checkSignal(signal, cancellationMessage);
  try {
    const text = await nativeRequestText(url, signal, timeoutMs, options);
    checkSignal(signal, cancellationMessage);
    return text;
  } catch (error) {
    if (signal?.aborted) throw new Error(cancellationMessage);
    throw error;
  }
}

function explicitPort(input: string): boolean {
  const authority = /^[a-z][a-z\d+.-]*:\/\/([^/?#]*)/i.exec(input)?.[1];
  return !!authority && authority.slice(authority.lastIndexOf('@') + 1).includes(':');
}

export function createSiteEngine(rule: NativeSiteRule) {
  const hosts = new Set(rule.hosts.map((host) => host.toLowerCase()));
  const origin = new URL(rule.origin).origin;

  function validBookId(raw: string): boolean {
    rule.bookIdPattern.lastIndex = 0;
    return rule.bookIdPattern.test(raw);
  }

  function strictUrl(input: string, base = rule.origin, overrides: SiteUrlPolicy = {}): URL | undefined {
    if (typeof input !== 'string' || !input) return undefined;
    const policy = { ...rule.urlPolicy, ...overrides };
    if ((policy.rejectWhitespace && input.trim() !== input)
      || (policy.rejectProtocolRelative && input.startsWith('//'))
      || (policy.rejectBackslashOrControl && /[\\\u0000-\u001f]/.test(input))
      || (policy.rejectDotSegments && /\/(?:\.|%2e){1,2}(?:\/|$)/i.test(input))
      || (policy.rejectExplicitPort && explicitPort(input))) return undefined;
    try {
      const url = new URL(input, base);
      if (!['http:', 'https:'].includes(url.protocol) || !hosts.has(url.hostname.toLowerCase())
        || url.username || url.password || url.port
        || (policy.rejectQuery !== false && !!url.search)
        || (policy.rejectHash !== false && !!url.hash)) return undefined;
      return url;
    } catch {
      return undefined;
    }
  }

  function bookIdFromUrl(input: string, base?: string): string | undefined {
    if (base === undefined) {
      try { new URL(input); } catch { return undefined; }
    }
    const url = strictUrl(input, base ?? rule.origin, { rejectQuery: true, rejectHash: true });
    if (!url) return undefined;
    rule.bookPathPattern.lastIndex = 0;
    const match = rule.bookPathPattern.exec(url.pathname);
    const raw = match?.[1];
    return raw && validBookId(raw) ? raw : undefined;
  }

  function bookUrl(raw: string): string {
    if (!validBookId(raw)) throw new Error(rule.invalidBookIdMessage);
    return `${origin}${rule.bookPath(raw)}`;
  }

  function check(signal?: AbortSignal, message = '请求已取消'): void {
    checkSignal(signal, message);
  }

  return { rule, origin, validBookId, strictUrl, bookIdFromUrl, bookUrl, check,
    requestText: requestSourceText };
}

export function createNativeSourceEngine(rules: readonly NativeSourceRule[]) {
  const byId = new Map(rules.map((rule) => [rule.id, rule]));
  if (byId.size !== rules.length) throw new Error('书源 ID 重复');
  const sites = new Map(rules.map((rule) => [rule.id, createSiteEngine(rule)]));
  const sourceList = rules.map(({ id, name, search }) => ({ id, name, searchable: !!search }));

  function requireRule(id: string, operation: 'search' | 'catalog' | 'chapter'): NativeSourceRule {
    const rule = byId.get(id);
    if (!rule || !rule[operation]) throw new Error(`此来源尚不支持手机${operation === 'search' ? '搜索' : operation === 'catalog' ? '目录' : '正文'}`);
    return rule;
  }

  function resolveBook(input: string): { site: string; raw: string; resourceUrl?: string } | undefined {
    for (const rule of rules) {
      const site = sites.get(rule.id)!;
      const raw = rule.resolveBookId ? rule.resolveBookId(input) : site.bookIdFromUrl(input);
      if (raw && site.validBookId(raw)) return { site: rule.id, raw,
        ...(rule.includeResourceUrl === false ? {} : { resourceUrl: site.bookUrl(raw) }) };
    }
    return undefined;
  }

  async function search(id: string, keyword: string, signal?: AbortSignal): Promise<RemoteBook[]> {
    const rule = requireRule(id, 'search');
    checkSignal(signal, '搜索已取消');
    const results = await rule.search!(keyword, signal);
    checkSignal(signal, '搜索已取消');
    return results;
  }

  async function catalog(id: string, rawBookId: string, signal?: AbortSignal): Promise<RemoteCatalog> {
    const rule = requireRule(id, 'catalog');
    checkSignal(signal, '下载已取消');
    const result = await rule.catalog!(rawBookId, signal);
    checkSignal(signal, '下载已取消');
    return result;
  }

  async function chapter(id: string, rawBookId: string, rawChapterId: string, title: string,
    signal?: AbortSignal): Promise<DecodedReaderChapter> {
    const rule = requireRule(id, 'chapter');
    checkSignal(signal, '下载已取消');
    const result = await rule.chapter!(rawBookId, rawChapterId, title, signal);
    checkSignal(signal, '下载已取消');
    return result;
  }

  return { rules, sourceList, resolveBook, search, catalog, chapter, site: (id: string) => sites.get(id) };
}
