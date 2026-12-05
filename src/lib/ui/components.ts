import type { SupabaseClient } from '@supabase/supabase-js';
import { SECTIONS } from '../permissions/routes';

/**
 * Componente vizuale afișate sau ascunse global de developer (`public.ui_components`).
 * Ascunderea nu restricționează accesul: acesta rămâne la funcțiile din catalog.
 */
export interface UiComponent {
  key: string;
  title: string;
  group: string;
}

export function headerComponentKey(href: string): string {
  return `antet.${href.slice(1).replaceAll('-', '_').replaceAll('/', '.')}`;
}

export const IDLE_DIMMING_COMPONENT = 'spovedanie.estompare_inactivitate';

export const UI_COMPONENTS: readonly UiComponent[] = [
  ...SECTIONS.filter((s) => !s.hidden).map((s) => ({
    key: headerComponentKey(s.href),
    title: s.label,
    group: 'Capitol în antet',
  })),
  { key: 'nota_date.autentificare', title: 'Link pe pagina de autentificare', group: 'Nota de informare privind datele personale' },
  { key: 'nota_date.profil', title: 'Trimitere din profil („Datele mele”)', group: 'Nota de informare privind datele personale' },
  {
    key: IDLE_DIMMING_COMPONENT,
    title: 'Estomparea programatorului de spovedanie după 1 minut de inactivitate (pauza actualizărilor live)',
    group: 'Comportament',
  },
];

/** Cheile componentelor ascunse; la eroare toate rămân vizibile. */
export async function loadHiddenComponents(supabase: SupabaseClient): Promise<ReadonlySet<string>> {
  const { data, error } = await supabase.from('ui_components').select('key').eq('visible', false);
  if (error) {
    console.error('Componentele vizuale nu au putut fi încărcate', { code: error.code });
    return new Set();
  }
  return new Set((data as { key: string }[]).map((row) => row.key));
}
