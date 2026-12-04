// Read data-only Flight text and JSON records. Module references, instructions
// and unsupported encodings never execute or become document text.
type Fields = Record<string, unknown>;
const fields = (value: unknown): Fields | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Fields : undefined;

function records(chunks: string[]) {
  const bytes = Buffer.from(chunks.join(''));
  const texts = new Map<string, string>();
  const models: unknown[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const colon = bytes.indexOf(58, offset);
    if (colon < offset || colon - offset > 8) return;
    const id = bytes.toString('ascii', offset, colon);
    if (!/^[0-9a-f]*$/.test(id)) return;
    offset = colon + 1;
    if (bytes[offset] === 84) {
      const comma = bytes.indexOf(44, offset);
      if (comma < 0 || comma - offset > 9) return;
      const size = bytes.toString('ascii', offset + 1, comma);
      if (!/^[0-9a-f]+$/.test(size)) return;
      offset = comma + 1;
      const end = offset + parseInt(size, 16);
      if (end > bytes.length || texts.has(id)) return;
      texts.set(id, bytes.toString('utf8', offset, end));
      offset = end;
    } else {
      const end = bytes.indexOf(10, offset);
      if (end < 0) return;
      if ([91, 123].includes(bytes[offset])) {
        try { models.push(JSON.parse(bytes.toString('utf8', offset, end))); } catch { return; }
      }
      offset = end + 1;
    }
  }
  return { texts, models };
}

const tags: Record<string, string> = {root:'section', paragraph:'p', quote:'blockquote', list:'ul',
  listitem:'li', table:'table', tablerow:'tr', tablecell:'td', heading:'h4', 'heading-with-anchorId':'h4',
  link:'span', autolink:'span'};

export function publishedContent(chunks: string[], headings: Map<string, string>, url: string, title: string) {
  const data = records(chunks);
  if (!data) return;
  const resolveText = (s: unknown) => typeof s !== 'string' ? undefined :
    /^\$[0-9a-f]+$/.test(s) ? data.texts.get(s.slice(1)) : s;
  const escape = (s: string) => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
  // Bound recursion and reference expansion independently of the input size.
  let budget = 2_097_152;
  function rich(node: unknown, depth: number): string | undefined {
    const n = fields(node);
    if (!n || depth > 64 || typeof n.type !== 'string' || (budget -= 16) < 0) return;
    if (n.type === 'linebreak') return '<br>';
    if (n.type === 'text') {
      const text = resolveText(n.text);
      if (text === undefined || (budget -= text.length) < 0) return;
      return escape(text);
    }
    const tag = Object.hasOwn(tags,n.type) ? tags[n.type] : undefined;
    if (!tag || !Array.isArray(n.children)) return;
    const parts = n.children.map(child => rich(child, depth + 1));
    if (parts.some(part => part === undefined)) return;
    return '<'+tag+'>'+parts.join('')+'</'+tag+'>';
  }

  const stack = [...data.models];
  let document: string | undefined;
  let panels: Map<string,string> | undefined;
  while (stack.length) {
    const value = stack.pop();
    if (Array.isArray(value)) { for (const child of value) stack.push(child); continue; }
    const f = fields(value);
    if (!f) continue;
    // Match every accordion heading, in DOM order, before filling any panel.
    if (!panels && headings.size >= 2 && Array.isArray(f.sections) && f.sections.length === headings.size) {
      const ids = [...headings.keys()];
      const sections = f.sections.map(fields);
      if (sections.every((s,i) => s && s.sectionAnchorId === ids[i] && typeof s.title === 'string' && s.title.trim() === headings.get(ids[i]))) {
        const result = new Map<string,string>();
        for (const [i,s] of sections.entries()) {
          const body = rich(fields(s!.body)?.root, 0);
          if (!body) break;
          result.set(ids[i], body);
        }
        if (result.size === headings.size) panels = result;
      }
    }
    // A CMS may include multiple pages and out-of-order components. Use only
    // the current canonical page's designated, explicitly ordered content.
    if (f.canonicalUrl === url && typeof f.title === 'string' && f.title && title.includes(f.title)) {
      const content = fields(fields(f[':items'])?.content);
      const order = content?.[':itemsOrder'];
      const items = fields(content?.[':items']);
      if (Array.isArray(order) && order.length && items && new Set(order).size === order.length &&
          order.length === Object.keys(items).length) {
        const blocks = order.map(key => typeof key === 'string' && Object.hasOwn(items,key) ?
          resolveText(fields(items[key])?.text) : undefined);
        if (blocks.every((s): s is string => !!s && /^\s*<(?:h[1-6]|p)\b/i.test(s) && !/<(?:script|iframe|form|template)\b/i.test(s)) &&
            blocks.reduce((n,s) => n+s.length,0) <= 2_097_152) {
          const candidate = blocks.join('\n');
          if (document && document !== candidate) return;
          document = candidate;
        }
      }
    }
    for (const child of Object.values(f)) if (child && typeof child === 'object') stack.push(child);
  }
  return { panels, document };
}
