export type HtmlNode = {
  tag: string;
  attrs: Record<string, string>;
  parent?: HtmlNode;
  children: Array<HtmlNode | string>;
};

const VOID_TAGS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);
const DROP_TEXT_TAGS = new Set(['script', 'style', 'noscript', 'svg']);

function decodeEntities(value: string): string {
  return value.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (entity, code: string) => {
    const lower = code.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    if (lower === 'nbsp') return ' ';
    const number = lower.startsWith('#x') ? Number.parseInt(lower.slice(2), 16) : Number.parseInt(lower.slice(1), 10);
    try { return Number.isFinite(number) ? String.fromCodePoint(number) : entity; } catch { return entity; }
  });
}

export function parseHtml(html: string): HtmlNode {
  const root: HtmlNode = { tag: '#root', attrs: {}, children: [] };
  const stack = [root];
  const tokens = html.match(/<!--[\s\S]*?-->|<![^>]*>|<\/?[a-zA-Z][^>]*>|[^<]+|</g) ?? [];
  for (const token of tokens) {
    if (token.startsWith('<!--') || token.startsWith('<!')) continue;
    const close = token.match(/^<\/\s*([\w:-]+)/);
    if (close) {
      const tag = close[1].toLowerCase();
      for (let i = stack.length - 1; i > 0; i -= 1) {
        if (stack[i].tag === tag) { stack.length = i; break; }
      }
      continue;
    }
    const open = token.match(/^<\s*([\w:-]+)([\s\S]*?)\/?\s*>$/);
    if (open) {
      const tag = open[1].toLowerCase();
      const attrs: Record<string, string> = {};
      const attrText = open[2];
      const attrPattern = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let attr: RegExpExecArray | null;
      while ((attr = attrPattern.exec(attrText))) attrs[attr[1].toLowerCase()] = decodeEntities(attr[2] ?? attr[3] ?? attr[4] ?? '');
      const parent = stack[stack.length - 1];
      const node: HtmlNode = { tag, attrs, parent, children: [] };
      parent.children.push(node);
      if (!VOID_TAGS.has(tag) && !/\/\s*>$/.test(token)) stack.push(node);
      continue;
    }
    if (token) stack[stack.length - 1].children.push(decodeEntities(token));
  }
  return root;
}

export function elements(node: HtmlNode, predicate: (candidate: HtmlNode) => boolean): HtmlNode[] {
  const found: HtmlNode[] = [];
  const visit = (current: HtmlNode) => {
    if (predicate(current)) found.push(current);
    for (const child of current.children) if (typeof child !== 'string') visit(child);
  };
  visit(node);
  return found;
}

export function textContent(node: HtmlNode): string {
  const collect = (current: HtmlNode): string => {
    if (DROP_TEXT_TAGS.has(current.tag)) return '';
    return current.children.map((child) => typeof child === 'string' ? child : collect(child)).join('');
  };
  return collect(node).replace(/[\s\u00a0]+/g, ' ').trim();
}

export function paragraphText(node: HtmlNode): string {
  const collect = (current: HtmlNode): string => {
    if (DROP_TEXT_TAGS.has(current.tag)) return '';
    if (current.tag === 'br') return '\n';
    return current.children.map((child) => typeof child === 'string' ? child : collect(child)).join('');
  };
  return collect(node)
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

