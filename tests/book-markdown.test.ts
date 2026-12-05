import { describe, expect, it } from 'vitest';
import { renderBook, renderBookPage, splitPages } from '../src/lib/ui/book-markdown';

describe('Markdown pentru paginile de carte', () => {
  it('împarte paginile la liniile `---` și ignoră paginile goale', () => {
    expect(splitPages('Pagina unu\n---\n\n---\nPagina doi\r\n----\n')).toEqual(['Pagina unu', 'Pagina doi']);
  });

  it('redă titluri, paragrafe cu rânduri, indicații, liste și formatare', () => {
    expect(renderBookPage('# Titlu\nPrimul rând\nal doilea *cursiv* și **tare**\n\n> (de trei ori)\n- unu\n- doi')).toBe([
      '<h2>Titlu</h2>',
      '<p>Primul rând<br>al doilea <em>cursiv</em> și <strong>tare</strong></p>',
      '<p class="rubric">(de trei ori)</p>',
      '<ul><li>unu</li><li>doi</li></ul>',
    ].join('\n'));
  });

  it('escapează HTML-ul din conținut', () => {
    const [page] = renderBook('<script>alert(1)</script> <img src=x onerror="x">');
    expect(page).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;img src=x onerror=&quot;x&quot;&gt;</p>');
  });
});
