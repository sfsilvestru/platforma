import { reveal, type PersonalDataCipher } from '../personal-data/cipher';

export interface CandidateRow {
  profile_id: string;
  display_name: string | null;
  last_name: string | null;
  first_name: string | null;
  account_id: number;
  /** Enoriaș cu duhovnicul ales la preotul curent (pus primul în listă). */
  assigned?: boolean;
}

export interface CandidateOption {
  accountId: number;
  /** „Nume vizual (Nume Prenume)”; doar pentru afișare. */
  label: string;
  assigned?: boolean;
}

/** Opțiunile listei de enoriași a gestionarului, decriptate doar pentru afișare și sortate după etichetă. */
export async function candidateOptions(cipher: PersonalDataCipher | null, rows: readonly CandidateRow[]): Promise<CandidateOption[]> {
  const options = await Promise.all(rows.map(async (row) => {
    const [displayName, lastName, firstName] = await Promise.all([
      reveal(cipher, 'display_name', row.display_name),
      reveal(cipher, 'last_name', row.last_name),
      reveal(cipher, 'first_name', row.first_name),
    ]);
    const fullName = [lastName, firstName].filter(Boolean).join(' ');
    const visible = displayName ?? `ID ${row.account_id}`;
    return {
      accountId: row.account_id,
      label: fullName && fullName !== visible ? `${visible} (${fullName})` : visible,
      ...(row.assigned === undefined ? {} : { assigned: row.assigned }),
    };
  }));
  return options.sort((a, b) => a.label.localeCompare(b.label, 'ro-RO'));
}
