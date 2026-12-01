export const DEVELOPER_TABS = [
  { id: 'privilegii', label: 'Utilizatori și privilegii' },
  { id: 'creare', label: 'Creare utilizatori' },
  { id: 'functii', label: 'Funcții platformă' },
  { id: 'integrari', label: 'Integrări' },
  { id: 'corespondenta', label: 'Corespondență' },
  { id: 'date', label: 'Date personale' },
  { id: 'ghiduri', label: 'Ghiduri' },
] as const;

export type DeveloperTab = (typeof DEVELOPER_TABS)[number]['id'];

export function developerTab(value: string | null): DeveloperTab {
  return DEVELOPER_TABS.find((t) => t.id === value)?.id ?? 'privilegii';
}
