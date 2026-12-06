/** Textele editabile din consola developer (tabul „Aspect și conținut”); cheile există în `public.app_content`. */
export const CONTENT_CHAPTERS = [
  {
    title: 'Pagina de bun venit',
    description: 'Textele afișate pe pagina de introducere și sub butonul de instalare.',
    items: [
      { key: 'bun_venit.descriere', title: 'Descrierea platformei' },
      { key: 'bun_venit.instalare', title: 'Textul despre instalare' },
    ],
  },
  {
    title: 'Spovedanie Live – rugăciuni',
    description: 'Pagini de carte glisabile în Spovedanie Live, la dreapta ecranului principal.',
    items: [
      { key: 'rugaciuni.inainte_spovedanie', title: 'Rugăciuni înainte de Sfânta Spovedanie' },
      { key: 'rugaciuni.dupa_spovedanie', title: 'Rugăciuni după Sfânta Spovedanie' },
    ],
  },
] as const;

export type ContentKey = (typeof CONTENT_CHAPTERS)[number]['items'][number]['key'];

export const CONTENT_KEYS: readonly string[] = CONTENT_CHAPTERS.flatMap((chapter) => chapter.items.map((item) => item.key));
export const PRIVACY_NOTICE_KEY = 'nota_date.personal' as const;
export const EDITABLE_CONTENT_KEYS: readonly string[] = [...CONTENT_KEYS, PRIVACY_NOTICE_KEY];

export const MAX_CONTENT_LENGTH = 100_000;
