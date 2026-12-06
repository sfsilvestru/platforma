function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeLink(href: string): boolean {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' || url.protocol === 'http:' || url.protocol === 'mailto:';
  } catch {
    return false;
  }
}

function inline(markdown: string): string {
  return escapeHtml(markdown)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|mailto:[^\s)]+)\)/g, (match, label: string, href: string) =>
      safeLink(href.replace(/&amp;/g, '&')) ? `<a href="${href}">${label}</a>` : match,
    )
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*(\S(?:.*?\S)?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(\S(?:.*?\S)?)\*/g, '<em>$1</em>');
}

/** Redă Markdown de bază; textul HTML propriu este întotdeauna afișat ca text. */
export function renderMarkdown(markdown: string): string {
  const output: string[] = [];
  let paragraph: string[] = [];
  let list: string[] = [];
  let listTag: 'ol' | 'ul' | null = null;

  const flush = () => {
    if (paragraph.length) output.push(`<p>${paragraph.map(inline).join(' ')}</p>`);
    if (list.length && listTag) output.push(`<${listTag}>${list.map((item) => `<li>${inline(item)}</li>`).join('')}</${listTag}>`);
    paragraph = [];
    list = [];
    listTag = null;
  };

  for (const raw of markdown.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    const heading = /^(#{1,3})\s+(.+)$/.exec(line);
    const unordered = /^[-*]\s+(.+)$/.exec(line);
    const ordered = /^\d+\.\s+(.+)$/.exec(line);
    const quote = /^>\s?(.*)$/.exec(line);

    if (!line) {
      flush();
    } else if (heading) {
      flush();
      const level = Math.min(heading[1].length + 1, 4);
      output.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (unordered || ordered) {
      const nextTag = ordered ? 'ol' : 'ul';
      if (paragraph.length || (listTag && listTag !== nextTag)) flush();
      listTag = nextTag;
      list.push((unordered ?? ordered)![1]);
    } else if (quote) {
      flush();
      output.push(`<blockquote><p>${inline(quote[1])}</p></blockquote>`);
    } else {
      if (list.length) flush();
      paragraph.push(line);
    }
  }
  flush();
  return output.join('\n');
}