export function targetUrlFromInput(input: string): string {
  const value = input.trim();
  if (!value) return 'https://www.engadget.com/';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^(?:localhost|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:\/|$)/i.test(value)) return `http://${value}`;
  if (/^[a-z0-9.-]+\.[a-z]{2,}(?::\d+)?(?:\/|$)/i.test(value)) return `https://${value}`;
  throw new Error('Enter a complete web address or domain, such as engadget.com');
}

export const PAGE_STATE_EXPRESSION = String.raw`
JSON.stringify((() => {
  const normalizeText = (value) => String(value || '')
    .replace(/([a-z)])([A-Z])/g, '$1 $2')
    .replace(/([a-z)])(\d)/g, '$1 $2')
    .replace(/(\d)([A-Z])/g, '$1 $2');
  const clean = (value) => String(value || '')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\u00a0/g, ' ')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cleanStructured = (value) => normalizeText(String(value || ''))
    .replace(/\[[^\]]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const abs = (href) => {
    try { return new URL(href, location.href).toString(); } catch (_err) { return ''; }
  };
  const content = document.querySelector('main, article, [role="main"], #mw-content-text .mw-parser-output, #mw-content-text, #content, .content') || document.body;
  const heading = cleanStructured(document.querySelector('#firstHeading')?.textContent || document.querySelector('h1')?.textContent || document.title);
  const lead = [...content.querySelectorAll('p')]
    .map((p) => cleanStructured(p.textContent))
    .filter((text) => text.length > 40)
    .slice(0, 4);
  const headings = [...content.querySelectorAll('h2, h3')]
    .map((node) => ({
      node: node.closest('.mw-heading') || node,
      title: cleanStructured(node.textContent).replace(/\s*edit\s*$/i, '')
    }))
    .filter((item) => item.title && !/^(contents|references|external links|see also|footnotes)$/i.test(item.title))
    .slice(0, 6);
  const sections = headings.map((item, index) => {
    const paragraphs = [];
    let cursor = item.node.nextElementSibling;
    while (cursor && !(cursor.matches('.mw-heading') || /^H[1-3]$/i.test(cursor.tagName)) && paragraphs.length < 2) {
        if (/^P$/i.test(cursor.tagName)) {
        const text = cleanStructured(cursor.textContent);
        if (text.length > 40) paragraphs.push(text);
      } else {
        for (const p of cursor.querySelectorAll(':scope > p')) {
          const text = cleanStructured(p.textContent);
          if (text.length > 40) paragraphs.push(text);
          if (paragraphs.length >= 2) break;
        }
      }
      cursor = cursor.nextElementSibling;
    }
    return {
      id: item.node.id || ('section-' + (index + 1)),
      title: item.title,
      paragraphs
    };
  }).filter((section) => section.paragraphs.length > 0);
  const links = [...content.querySelectorAll('a[href]')]
    .map((a) => ({ text: cleanStructured(a.textContent), rawHref: a.getAttribute('href') || '' }))
    .filter((link) => link.text.length > 1 && !/^\s*(?:javascript:|data:|mailto:|tel:|#)/i.test(link.rawHref))
    .map((link) => ({ text: link.text, href: abs(link.rawHref) }))
    .filter((link) => /^https?:\/\//i.test(link.href))
    .slice(0, 18);
  const tableFacts = [...document.querySelectorAll('.infobox tr, main table tr, article table tr')]
    .map((row) => ({
      label: cleanStructured(row.querySelector('th')?.textContent),
      value: cleanStructured(row.querySelector('td')?.textContent)
    }))
    .filter((row) => row.label && row.value);
  const definitionFacts = [...document.querySelectorAll('dl')].flatMap((list) => {
    const rows = [];
    for (const term of list.querySelectorAll(':scope > dt')) {
      const value = cleanStructured(term.nextElementSibling?.matches('dd') ? term.nextElementSibling.textContent : '');
      const label = cleanStructured(term.textContent);
      if (label && value) rows.push({ label, value });
    }
    return rows;
  });
  const infobox = [...tableFacts, ...definitionFacts].slice(0, 8);
  return {
    url: location.href,
    title: document.title,
    heading,
    description: cleanStructured(document.querySelector('meta[name="description"]')?.getAttribute('content')),
    lead,
    sections,
    links,
    infobox,
    extractedAt: new Date().toISOString(),
    source: 'unchained-webcmd'
  };
})())`;

export function parseToolText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const obj = value as { data?: unknown; result?: unknown; output?: unknown };
    if (typeof obj.data === 'string') return obj.data;
    if (typeof obj.result === 'string') return obj.result;
    if (typeof obj.output === 'string') return obj.output;
  }
  return JSON.stringify(value ?? '');
}
