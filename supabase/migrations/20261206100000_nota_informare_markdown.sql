-- Nota de informare este administrată în Markdown din consola developer → Date personale.
insert into public.app_content (key, body) values
  ('nota_date.personal', $notice$
# Notă de informare privind prelucrarea datelor personale

**Proiect:** textul trebuie verificat și aprobat de Parohie înainte de utilizarea în producție. Informațiile marcate „[de completat]” nu sunt încă stabilite.

# 1. Operatorul

Parohia Sfântul Silvestru din București, [adresa, codul fiscal și adresa de e-mail pentru protecția datelor – de completat]. Persoana de contact pentru protecția datelor: [de completat].

# 2. Ce date prelucrăm

- Datele contului: ID-ul contului, numele vizual, e-mailul și telefonul (opționale), rolul și funcțiile primite.
- Programările la spovedanie (ziua, ora, preotul), inclusiv cele din sesiuni anulate de preot, păstrate până le ștergeți, duhovnicul ales, prezența consemnată de preot în timpul sesiunii și notificările schimbate cu preotul (întârziere, absență, sosire, chemare). Aceste date pot dezvălui convingeri religioase și sunt tratate ca o categorie specială de date.
- Apartenența la o familie sau la grupuri sociale de pe platformă și acordul dat pentru acestea.
- Cererile de ștergere a contului și invitațiile trimise prin e-mail.
- Date tehnice: cookie-uri de sesiune și o amprentă criptografică (HMAC) a adresei IP, folosită doar pentru blocarea temporară după încercări eșuate de autentificare; adresa IP nu se stochează.
- Dacă activați notificările: adresa de livrare a notificărilor primită de la browser (criptată). Notificările conțin doar textul „Aveți o notificare nouă.”, fără detalii.
- Dacă folosiți aplicația instalată cu deblocare: cheia publică generată de telefon pentru amprentă, față sau cod. Amprenta, fața și codul rămân pe telefon și nu ajung la platformă.

# 3. Scopuri și temei juridic

Datele sunt folosite pentru accesul la platformă, organizarea programărilor la spovedanie și a activităților parohiale și pentru securitatea platformei. Temei propus, de confirmat de Parohie: activitățile legitime ale unei organizații religioase față de membrii săi, fără divulgarea datelor în afara ei fără consimțământ (art. 9 alin. (2) lit. d) din Regulamentul (UE) 2016/679), respectiv interesul legitim pentru securitate (art. 6 alin. (1) lit. f). [de completat]

# 4. Cine are acces

- Fiecare utilizator își vede propriile date; ceilalți enoriași nu văd cine este programat la spovedanie.
- Preoții și persoanele delegate văd programările din calendarul pe care îl gestionează.
- Administratorii parohiei (preoți desemnați) văd lista utilizatorilor, aprobă grupurile și procesează cererile de ștergere.
- Administratorul unei familii sau al unui grup social vede membrii grupului și îi poate programa la spovedanie, doar după acordul lor (sau, pentru membrii creați fără acces propriu, în calitate de reprezentant).
- Developerul platformei are acces tehnic pentru administrare și mentenanță.

# 5. Furnizori (persoane împuternicite)

- Supabase – baza de date și autentificarea; regiunea de stocare: [de completat].
- Cloudflare – găzduirea aplicației (Cloudflare Workers).
- Brevo – trimiterea e-mailurilor platformei (invitații și notificări legate de cont).
- Cloudinary și Cloudflare R2 – doar dacă vor fi activate pentru imagini și fișiere.
- Serviciul de notificări al browserului (Google, Apple, Mozilla sau Microsoft) – doar dacă activați notificările; transmite mesaje criptate, pe care nu le poate citi.

Transferurile în afara Spațiului Economic European și garanțiile aplicabile: [de completat după verificarea contractelor cu furnizorii].

# 6. Securitate

Numele, e-mailurile, telefoanele și numele grupurilor sunt criptate în aplicație (AES-256-GCM) înainte de a fi salvate; baza de date nu deține cheia. Conexiunile sunt criptate (TLS), parolele sunt gestionate de furnizorul de autentificare, iar accesul pe roluri este verificat în baza de date.

# 7. Cât timp păstrăm datele

- Contul și programările: până la ștergerea contului [sau altă durată stabilită de Parohie – de completat].
- Invitațiile: cel mult 30 de zile după folosire, anulare sau expirare.
- Amprenta adresei IP pentru blocare: cel mult o zi după ultima încercare eșuată.
- Abonamentele la notificări și cheile de deblocare: până la dezactivare, până la ștergerea contului sau până când browserul le declară expirate; se păstrează cel mult 10 dispozitive pe cont.
- Copiile de siguranță ale furnizorului de bază de date: [de completat].

# 8. Drepturile dumneavoastră

Aveți dreptul de acces, rectificare, ștergere, restricționare, portabilitate și opoziție, precum și dreptul de a vă retrage acordul pentru apartenența la un grup. Din pagina **Profil** puteți descărca datele contului, cere ștergerea contului și părăsi un grup. Pentru rectificare sau alte cereri, contactați Parohia. Pentru membrii fără acces propriu, drepturile se exercită prin administratorul grupului sau prin Parohie. Aveți dreptul să depuneți o plângere la Autoritatea Națională de Supraveghere a Prelucrării Datelor cu Caracter Personal (ANSPDCP).

# 9. Minori

Conturile pentru copii se creează de părinte sau tutore, ca membri ai familiei. [Regulile Parohiei – de completat]

# 10. Cookie-uri

Platforma folosește doar cookie-uri strict necesare: sesiunea de autentificare, sesiunea de urgență a developerului, modul de blocare al aplicației instalate și deblocarea recentă (5 minute) și preferința de temă (închisă/deschisă). Nu se folosesc cookie-uri de analiză sau de marketing.
$notice$)
on conflict (key) do nothing;

create function public.privacy_notice_content()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select c.body
  from public.app_content c
  where c.key = 'nota_date.personal';
$$;

revoke execute on function public.privacy_notice_content() from public, anon, authenticated;
grant execute on function public.privacy_notice_content() to anon, authenticated;