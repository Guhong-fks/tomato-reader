import type { NativeSiteRule } from './nativeSourceEngine';

export const nativeSiteRules = {
  fsshu: {
    id: 'fsshu', name: '笔趣阁（fsshu）', origin: 'https://www.fsshu.com', hosts: ['www.fsshu.com'],
    bookIdPattern: /^[0-9]{1,12}_[0-9]{1,12}$/,
    bookPathPattern: /^\/biquge\/([0-9]{1,12}_[0-9]{1,12})\/$/,
    bookPath: (raw: string) => `/biquge/${raw}/`, invalidBookIdMessage: '笔趣阁（fsshu）书籍 ID 无效',
  },
  biquge345: {
    id: 'biquge345', name: '笔趣阁345', origin: 'https://www.xbiquge345.com',
    hosts: ['xbiquge345.com', 'www.xbiquge345.com'], bookIdPattern: /^[0-9]{1,12}$/,
    bookPathPattern: /^\/(?:book|shu)\/([0-9]{1,12})\/$/,
    bookPath: (raw: string) => `/book/${raw}/`, invalidBookIdMessage: '笔趣阁345书籍 ID 无效',
  },
  ixdzs8: {
    id: 'ixdzs8', name: '爱下电子书', origin: 'https://ixdzs8.com', hosts: ['ixdzs8.com'],
    bookIdPattern: /^[0-9]{1,12}$/,
    bookPathPattern: /^\/read\/([0-9]{1,12})\/$/,
    bookPath: (raw: string) => `/read/${raw}/`, invalidBookIdMessage: '爱下电子书书籍 ID 无效',
  },
  biquge5: {
    id: 'biquge5', name: '笔趣阁5', origin: 'https://www.biquge5.com',
    hosts: ['biquge5.com', 'www.biquge5.com'], bookIdPattern: /^\d+_\d+$/,
    bookPathPattern: /^\/(\d+_\d+)(?:\/|\/index_\d+\.html)$/,
    bookPath: (raw: string) => `/${raw}/`, invalidBookIdMessage: '笔趣阁书籍 ID 无效',
    includeResourceUrl: false,
    urlPolicy: { rejectDotSegments: true, rejectExplicitPort: true },
  },
  tianyabooks: {
    id: 'tianyabooks', name: '天涯书库（华文文学索引）', origin: 'https://www.tianyabooks.com',
    hosts: ['tianyabooks.com', 'www.tianyabooks.com'], bookIdPattern: /^[A-Za-z0-9_]+-[A-Za-z0-9_]+$/,
    bookPathPattern: /^\/([A-Za-z0-9_]+)\/([A-Za-z0-9_]+)\/$/,
    bookPath: (raw: string) => {
      const split = raw.indexOf('-');
      return `/${raw.slice(0, split)}/${raw.slice(split + 1)}/`;
    },
    invalidBookIdMessage: '无效的天涯书库书籍 ID',
    includeResourceUrl: false,
    urlPolicy: { rejectProtocolRelative: true, rejectWhitespace: true, rejectBackslashOrControl: true },
  },
  aaatxt: {
    id: 'aaatxt', name: '3A电子书', origin: 'http://www.aaatxt.com',
    hosts: ['aaatxt.com', 'www.aaatxt.com'], bookIdPattern: /^[0-9]{1,12}$/,
    bookPathPattern: /^\/shu\/([0-9]{1,12})\.html$/,
    bookPath: (raw: string) => `/shu/${raw}.html`, invalidBookIdMessage: '3A电子书书籍 ID 无效',
    urlPolicy: { rejectQuery: false, rejectHash: false, rejectProtocolRelative: true,
      rejectWhitespace: true, rejectBackslashOrControl: true },
  },
  shucheng51: {
    id: 'shucheng51', name: '无忧书城（51书城）', origin: 'https://www.51shucheng.net',
    hosts: ['51shucheng.net', 'www.51shucheng.net'],
    bookIdPattern: /^[a-z]{1,20}_[a-z0-9-]{1,40}$/,
    bookPathPattern: /^\/([a-z]{1,20})\/([a-z0-9-]{1,40})$/,
    bookPath: (raw: string) => {
      const split = raw.indexOf('_');
      return `/${raw.slice(0, split)}/${raw.slice(split + 1)}`;
    },
    invalidBookIdMessage: '无忧书城书籍 ID 无效',
    urlPolicy: { rejectProtocolRelative: true, rejectWhitespace: true, rejectBackslashOrControl: true },
  },
  diyizhan: {
    id: 'diyizhan', name: '第一站', origin: 'https://www.diyizhan.org',
    hosts: ['diyizhan.org', 'www.diyizhan.org'],
    bookIdPattern: /^[0-9]{1,12}$/,
    bookPathPattern: /^\/book\/([0-9]{1,12})\.html$/,
    bookPath: (raw: string) => `/book/${raw}.html`,
    invalidBookIdMessage: '第一站书籍 ID 无效',
    urlPolicy: { rejectProtocolRelative: true, rejectWhitespace: true, rejectBackslashOrControl: true },
  },
  washai: {
    id: 'washai', name: '书海阁', origin: 'https://book.washai.net',
    hosts: ['washai.net', 'book.washai.net'],
    bookIdPattern: /^[0-9]{15,20}$/,
    bookPathPattern: /^\/book\/([0-9]{15,20})\.html$/,
    bookPath: (raw: string) => `/book/${raw}.html`,
    invalidBookIdMessage: '书海阁书籍 ID 无效',
    urlPolicy: { rejectProtocolRelative: true, rejectWhitespace: true, rejectBackslashOrControl: true },
  },
} satisfies Record<string, NativeSiteRule>;

export type NativeSiteId = keyof typeof nativeSiteRules;
