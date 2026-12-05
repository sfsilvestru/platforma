/**
 * Markdown restrâns pentru textele editabile afișate ca pagini de carte: titluri (`#`, `##`, `###`), paragrafe
 * (rând nou = rând nou în pagină), `**îngroșat**`, `*cursiv*`, liste (`- `), indicații tipiconale (`> `) și
 * separatorul de pagină (o linie doar cu `---`). Tot textul este escapat; HTML-ul propriu nu este permis.
 */

const PAGE_BREAK = /^\s*-{3,}\s*$/;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function inline(text: string): string {
  return escapeHtml(text)
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(\S(?:.*?\S)?)\*/g, '<em>$1</em>');
}

export function splitPages(markdown: string): string[] {
  const pages: string[][] = [[]];
  for (const line of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    if (PAGE_BREAK.test(line)) pages.push([]);
    else pages[pages.length - 1].push(line);
  }
  return pages.map((lines) => lines.join('\n').trim()).filter(Boolean);
}

export function renderBookPage(markdown: string): string {
  const html: string[] = [];
  let paragraph: string[] = [];
  let rubric: string[] = [];
  let list: string[] = [];
  const flush = () => {
    if (paragraph.length) html.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
    if (rubric.length) html.push(`<p class="rubric">${rubric.map(inline).join('<br>')}</p>`);
    if (list.length) html.push(`<ul>${list.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`);
    paragraph = [];
    rubric = [];
    list = [];
  };

  for (const raw of markdown.split('\n')) {
    const line = raw.trimEnd();
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);
    const item = /^[-*]\s+(.+)$/.exec(line);
    if (!line.trim()) {
      flush();
    } else if (heading) {
      flush();
      const level = heading[1].length + 1;
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (quote) {
      if (paragraph.length || list.length) flush();
      rubric.push(quote[1]);
    } else if (item) {
      if (paragraph.length || rubric.length) flush();
      list.push(item[1]);
    } else {
      if (rubric.length || list.length) flush();
      paragraph.push(line.trim());
    }
  }
  flush();
  return html.join('\n');
}

export function renderBook(markdown: string): string[] {
  return splitPages(markdown).map(renderBookPage);
}
