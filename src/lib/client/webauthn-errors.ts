import { postJson } from './post-json';

/** Mesaje clare pentru erorile WebAuthn (codurile din @simplewebauthn/browser sau numele erorii browserului). */
export function webauthnErrorMessage(error: unknown): { message: string; code: string } {
  const details = error as { code?: unknown; name?: unknown; cause?: { name?: unknown } } | null;
  const code = typeof details?.code === 'string' ? details.code : '';
  const name = typeof details?.cause?.name === 'string' ? details.cause.name : typeof details?.name === 'string' ? details.name : 'Error';
  const label = code || name;
  if (code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' || name === 'InvalidStateError') {
    return { code: label, message: 'Telefonul are deja o cheie de deblocare pentru acest cont.' };
  }
  if (code === 'ERROR_CEREMONY_ABORTED' || name === 'AbortError') {
    return { code: label, message: 'Verificarea a fost întreruptă. Puteți reîncerca.' };
  }
  if (name === 'NotAllowedError') {
    return {
      code: label,
      message: 'Telefonul nu a finalizat verificarea (anulată, expirată sau refuzată de managerul de parole). Puteți reîncerca.',
    };
  }
  if (code === 'ERROR_INVALID_DOMAIN' || code === 'ERROR_INVALID_RP_ID' || name === 'SecurityError') {
    return { code: label, message: 'Adresa aplicației nu permite deblocarea cu telefonul.' };
  }
  return { code: label, message: 'Telefonul nu a putut crea cheia de deblocare.' };
}

/** Jurnalizează pe server doar codul erorii (fără date personale), pentru diagnosticare. */
export function reportWebauthnError(stage: 'inregistrare' | 'deblocare', code: string, message: unknown): void {
  const text = message instanceof Error ? message.message : '';
  void postJson('/api/deblocare/inregistrare', { mod: 'eroare', etapa: stage, cod: code.slice(0, 80), mesaj: text.slice(0, 200) });
}
