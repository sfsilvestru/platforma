import { createZip } from './zip';

/** Interfața căsuței de e-mail (listă, detalii, compunere, foldere, agendă, setări). Datele vin doar din API-ul propriu. */

type Kind = 'parohie' | 'preot' | 'intern';
type Delivery = 'fara' | 'intern' | 'in_asteptare' | 'acceptat' | 'esuat' | 'incert';
type Channel = 'extern' | 'intern' | 'intern_extern' | 'anunt';
type RecipientType = 'cont' | 'email' | 'casuta' | 'toti';

interface Box {
  id: string;
  kind: Kind;
  label: string;
  address: string | null;
  isOwner: boolean;
  forwardEnabled: boolean;
  forwardAddress: string | null;
  forwardVerified: boolean;
  unread: number;
  canSendExternal: boolean;
  canBroadcast: boolean;
  relayAddress: string | null;
}

interface Row {
  id: string;
  folder: string;
  direction: 'primit' | 'trimis';
  channel: Channel;
  subject: string;
  party: string;
  has_attachments: boolean;
  size: number;
  read: boolean;
  delivery: Delivery;
  delivery_error: string | null;
  created_at: string;
}

interface Folder {
  id: string;
  name: string;
  custom: boolean;
  total: number;
  unread: number;
}

interface Attachment {
  index: number;
  filename: string;
  content_type: string;
  size: number;
  inline: boolean;
}

interface Target {
  type: RecipientType;
  value: string;
  label: string;
}

interface DraftSpec {
  type: RecipientType | '';
  value: string;
  label: string;
  delivery: 'intern' | 'extern' | 'ambele';
  reply_to: string | null;
}

interface Detail {
  message: {
    id: string;
    folder: string;
    direction: 'primit' | 'trimis';
    channel: Channel;
    subject: string;
    party: string;
    created_at: string;
    delivery: Delivery;
    delivery_error: string | null;
    can_retry: boolean;
  };
  from: string;
  to: string;
  text: string;
  attachments: Attachment[];
  reply: Target | null;
  draft: DraftSpec | null;
}

interface ComposeContext {
  kind: Kind;
  can_external: boolean;
  can_broadcast: boolean;
  internal: { mailbox_id: string; kind: string; label: string }[];
  templates: { id: string; name: string; subject: string; body: string }[];
}

interface Contact {
  id: string;
  email: string | null;
  name: string | null;
  account_id: number | null;
  status: 'activ' | 'blocat' | 'spam';
  categories: string[];
  events: { direction: 'primit' | 'trimis'; channel: Channel; created_at: string }[];
}

interface ComposeOptions {
  target?: Target | null;
  lockTarget?: boolean;
  subject?: string;
  body?: string;
  replyTo?: string | null;
  draft?: { id: string; attachments: Attachment[]; delivery?: DraftSpec['delivery'] };
}

const DELIVERY_LABELS: Record<Delivery, string> = {
  fara: '—',
  intern: 'Livrat în platformă',
  in_asteptare: 'În așteptare',
  acceptat: 'Acceptat de furnizor',
  esuat: 'Netrimis',
  incert: 'De verificat',
};
const CHANNEL_LABELS: Record<Channel, string> = { extern: 'E-mail', intern: 'Intern', intern_extern: 'Intern + e-mail', anunt: 'Anunț' };
const ATTENTION: readonly Delivery[] = ['in_asteptare', 'esuat', 'incert'];
const PREVIEW_TYPES = /^(image\/(png|jpeg|gif|webp|avif)|text\/plain|audio\/(mpeg|ogg|wav|webm)|video\/(mp4|webm))$/;
const MAX_FILES = 20;
const MAX_BYTES = 20_000_000;

const formatDate = (iso: string) =>
  new Date(iso).toLocaleString('ro-RO', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const formatSize = (bytes: number) =>
  bytes < 1024 * 1024 ? `${(bytes / 1024).toLocaleString('ro-RO', { maximumFractionDigits: 1 })} KB` : `${(bytes / 1024 / 1024).toLocaleString('ro-RO', { maximumFractionDigits: 1 })} MB`;
const errorText = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { cache: 'no-store', ...init });
  } catch {
    throw new Error('Conexiunea cu serverul a eșuat. Verificați rețeaua.');
  }
  const data = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(data.error || 'Operația nu a putut fi efectuată.');
  return data;
}

const post = <T>(path: string, body: unknown) =>
  api<T>(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export function initMailbox(root: HTMLElement) {
  const $ = <T extends Element = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const boxes = JSON.parse(root.dataset.mailboxes ?? '[]') as Box[];
  let box = boxes.find((item) => item.id === root.dataset.initial) ?? boxes[0];
  if (!box) return;

  const iconTemplate = $<HTMLTemplateElement>('[data-mb-icons]');
  const icon = (name: string) =>
    (iconTemplate.content.querySelector(`[data-icon="${name}"] svg`)?.cloneNode(true) as SVGElement | undefined) ?? document.createElement('span');

  const list = $('[data-mb-list]');
  const status = $('[data-mb-status]');
  const scroll = $('[data-mb-scroll]');
  const folderSelect = $<HTMLSelectElement>('[data-mb-folder]');
  const search = $<HTMLInputElement>('[data-mb-search]');
  const filter = $<HTMLSelectElement>('[data-mb-filter]');
  const selectAll = $<HTMLInputElement>('[data-mb-select-all]');
  const more = $<HTMLButtonElement>('[data-mb-more]');
  const detail = $<HTMLDialogElement>('[data-mb-detail]');
  const detailStatus = $('[data-mb-detail-status]');
  const detailBody = $('[data-mb-detail-body]');
  const detailActions = $('[data-mb-detail-actions]');
  const fileDialog = $<HTMLDialogElement>('[data-mb-file]');
  const composeDialog = $<HTMLDialogElement>('[data-mb-compose-dialog]');
  const composeForm = $<HTMLFormElement>('[data-mb-compose-form]');
  const composeStatus = $('[data-mb-compose-status]');
  const contactsDialog = $<HTMLDialogElement>('[data-mb-contacts-dialog]');

  let folders: Folder[] = [];
  let items: Row[] = [];
  let next: { before_at: string; before_id: string } | null = null;
  let loading = false;
  let version = 0;
  let busy = false;
  let detailVersion = 0;
  let activeId = '';
  let searchTimer: ReturnType<typeof setTimeout> | undefined;
  const selected = new Map<string, Row>();
  const objectUrls: string[] = [];
  const composeContexts = new Map<string, Promise<ComposeContext>>();

  // ---------------------------------------------------------------------------------------------- elemente comune

  function iconButton(name: string, label: string, action: () => void | Promise<void>, mutation = false) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'mb-icon';
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(name));
    if (mutation) {
      button.dataset.mbMutation = '';
      button.disabled = busy;
    }
    button.addEventListener('click', () => void action());
    return button;
  }

  function badge(row: { direction: string; delivery: Delivery }) {
    const span = document.createElement('span');
    const state = row.delivery;
    span.className = `mb-state ${ATTENTION.includes(state) ? 'mb-state-error' : state === 'acceptat' || state === 'intern' ? 'mb-state-ok' : 'mb-state-neutral'}`;
    span.textContent = row.direction === 'primit' ? '—' : DELIVERY_LABELS[state];
    return span;
  }

  function setBusy(value: boolean) {
    busy = value;
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-mb-mutation]')) button.disabled = value;
    updateSelection();
  }

  // ---------------------------------------------------------------------------------------------- căsuța curentă

  function showBox() {
    $('[data-mb-title]').textContent = box.label;
    $('[data-mb-address]').textContent = box.address
      ?? (box.kind === 'intern' ? 'Mesaje interne cu preoții și parohia, doar în platformă' : 'Fără adresă externă (domeniul nu este configurat)');
    $('[data-mb-settings]').hidden = !((box.kind === 'preot' && box.isOwner) || box.kind === 'parohie');
    $('[data-mb-contacts]').hidden = box.kind === 'intern';
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-mb-box]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mbBox === box.id));
    }
  }

  function setUnread(count: number) {
    box.unread = count;
    const badgeElement = root.querySelector<HTMLElement>(`[data-mb-unread="${box.id}"]`);
    if (badgeElement) {
      badgeElement.textContent = String(count);
      badgeElement.hidden = count === 0;
    }
  }

  async function loadFolders(selectId?: string) {
    const data = await api<{ folders: Folder[] }>(`/api/corespondenta/foldere?mailbox=${box.id}`);
    folders = data.folders;
    const current = selectId ?? folderSelect.value ?? 'inbox';
    renderFolderOptions();
    folderSelect.value = folders.some((folder) => folder.id === current) ? current : 'inbox';
    $('[data-mb-folder-delete]').hidden = !folders.find((folder) => folder.id === folderSelect.value)?.custom;
  }

  function renderFolderOptions() {
    const current = folderSelect.value;
    folderSelect.replaceChildren(...folders.map((folder) => new Option(folder.unread ? `${folder.name} (${folder.unread})` : folder.name, folder.id)));
    if (current) folderSelect.value = current;
  }

  // ---------------------------------------------------------------------------------------------- listă

  function visible(row: Row) {
    if (filter.value === 'unread') return !row.read;
    if (filter.value === 'attention') return row.direction === 'trimis' && ATTENTION.includes(row.delivery);
    if (filter.value === 'files') return row.has_attachments;
    return true;
  }

  const restoreFolder = (row: Pick<Row, 'direction'>) => (row.direction === 'primit' ? 'inbox' : 'sent');

  function rowButtons(row: Row): HTMLElement[] {
    const read = iconButton(row.read ? 'Mail' : 'MailOpen', row.read ? 'Marchează necitit' : 'Marchează citit', () => setRead([row.id], !row.read));
    const remove = iconButton('Trash2', row.folder === 'draft' ? 'Șterge ciorna' : 'Mută în Șterse', () =>
      row.folder === 'draft' ? purge([row.id], 'Ștergeți definitiv ciorna?') : move([row.id], 'deleted'), true);
    if (row.folder === 'draft') return [iconButton('SquarePen', 'Editează ciorna', () => editDraft(row.id), true), remove];
    if (row.folder === 'deleted') {
      return [
        read,
        iconButton('ArchiveRestore', 'Restaurează', () => move([row.id], restoreFolder(row)), true),
        iconButton('Trash2', 'Șterge definitiv', () => purge([row.id], 'Ștergeți definitiv mesajul și originalul .eml? Operația nu poate fi anulată.'), true),
      ];
    }
    const archived = row.folder === 'archive';
    const archive = iconButton(archived ? 'ArchiveRestore' : 'Archive', archived ? 'Scoate din arhivă' : 'Arhivează', () => move([row.id], archived ? restoreFolder(row) : 'archive'), true);
    const selector = document.createElement('select');
    selector.className = 'input mb-select';
    selector.setAttribute('aria-label', 'Mută în folder');
    selector.append(new Option('Mută în…', ''));
    for (const folder of folders.filter((item) => !['draft', 'deleted', row.folder].includes(item.id))) selector.append(new Option(folder.name, folder.id));
    selector.addEventListener('change', () => {
      if (selector.value) void move([row.id], selector.value);
    });
    return [read, archive, selector, remove];
  }

  function render() {
    list.replaceChildren();
    const rows = items.filter(visible);
    for (const row of rows) {
      const tr = document.createElement('tr');
      tr.dataset.unread = String(!row.read);
      tr.dataset.selected = String(selected.has(row.id));

      const check = document.createElement('td');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selected.has(row.id);
      checkbox.disabled = busy;
      checkbox.setAttribute('aria-label', `Selectează ${row.subject}`);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selected.set(row.id, row);
        else selected.delete(row.id);
        tr.dataset.selected = String(checkbox.checked);
        updateSelection();
      });
      check.append(checkbox);

      const contact = document.createElement('td');
      const party = document.createElement('span');
      party.className = 'mb-party';
      party.textContent = row.party;
      const subject = document.createElement('button');
      subject.type = 'button';
      subject.className = 'mb-subject';
      subject.textContent = row.subject;
      subject.addEventListener('click', () => void (row.folder === 'draft' ? editDraft(row.id) : openMessage(row.id)));
      const meta = document.createElement('span');
      meta.className = 'mb-meta';
      meta.textContent = row.read ? 'Citit' : 'Necitit';
      if (row.has_attachments) {
        const clip = icon('Paperclip');
        clip.setAttribute('aria-label', 'Are atașamente');
        clip.setAttribute('width', '12');
        clip.setAttribute('height', '12');
        meta.append(clip);
      }
      contact.append(party, subject, meta);

      const kind = document.createElement('td');
      kind.className = 'mb-col-kind';
      kind.textContent = row.folder === 'draft' ? 'Ciornă' : row.direction === 'primit' ? 'Primit' : 'Trimis';
      const channel = document.createElement('td');
      channel.className = 'mb-col-channel';
      channel.textContent = CHANNEL_LABELS[row.channel];
      const deliveryCell = document.createElement('td');
      deliveryCell.append(badge(row));
      const date = document.createElement('td');
      date.className = 'mb-date';
      date.textContent = formatDate(row.created_at);
      const actions = document.createElement('td');
      const toolbar = document.createElement('div');
      toolbar.className = 'mb-actions';
      toolbar.append(iconButton('Eye', 'Deschide mesajul', () => (row.folder === 'draft' ? editDraft(row.id) : openMessage(row.id))), ...rowButtons(row));
      actions.append(toolbar);

      tr.append(check, contact, kind, channel, deliveryCell, date, actions);
      list.append(tr);
    }
    const total = folders.find((folder) => folder.id === folderSelect.value)?.total ?? items.length;
    $('[data-mb-count]').textContent = `${total} ${total === 1 ? 'mesaj' : 'mesaje'}`;
    $('[data-mb-page]').textContent = `${items.length} / ${search.value.trim() ? items.length : total}`;
    if (!loading) status.textContent = rows.length ? '' : items.length ? 'Niciun mesaj pentru filtrul ales.' : 'Nu există mesaje în acest folder.';
    more.hidden = !next;
    more.disabled = loading || busy;
    updateSelection();
  }

  function updateSelection() {
    const rows = items.filter(visible);
    const count = rows.filter((row) => selected.has(row.id)).length;
    $('[data-mb-selected]').textContent = `${selected.size} ${selected.size === 1 ? 'selectat' : 'selectate'}`;
    for (const button of root.querySelectorAll<HTMLButtonElement>('[data-mb-bulk]')) button.disabled = busy || selected.size === 0;
    selectAll.checked = rows.length > 0 && count === rows.length;
    selectAll.indeterminate = count > 0 && count < rows.length;
    selectAll.disabled = busy || rows.length === 0;
  }

  function clearSelection() {
    selected.clear();
    updateSelection();
  }

  async function load(append = false) {
    if (append && (loading || !next || busy)) return;
    const current = ++version;
    loading = true;
    status.textContent = 'Se încarcă…';
    more.disabled = true;
    try {
      const params = new URLSearchParams({ mailbox: box.id, folder: folderSelect.value || 'inbox' });
      const term = search.value.trim();
      if (term) params.set('search', term);
      if (append && next) {
        params.set('before_at', next.before_at);
        params.set('before_id', next.before_id);
      }
      const data = await api<{ messages: Row[]; counts: Record<string, { total: number; unread: number }>; next: typeof next }>(`/api/corespondenta/mesaje?${params}`);
      if (current !== version) return;
      if (append) {
        const known = new Set(items.map((item) => item.id));
        items.push(...data.messages.filter((item) => !known.has(item.id)));
      } else {
        items = data.messages;
        scroll.scrollTop = 0;
      }
      next = data.next;
      for (const folder of folders) {
        folder.total = data.counts[folder.id]?.total ?? 0;
        folder.unread = data.counts[folder.id]?.unread ?? 0;
      }
      renderFolderOptions();
      setUnread(data.counts.inbox?.unread ?? 0);
      loading = false;
      render();
    } catch (error) {
      if (current === version) status.textContent = errorText(error, 'Mesajele nu pot fi încărcate.');
    } finally {
      if (current === version) {
        loading = false;
        more.disabled = busy;
      }
    }
  }

  async function setRead(ids: string[], read: boolean) {
    try {
      for (let offset = 0; offset < ids.length; offset += 100) {
        const data = await post<{ messages: { id: string; read_at: string | null }[] }>('/api/corespondenta/mesaje', {
          action: read ? 'read' : 'unread',
          ids: ids.slice(offset, offset + 100),
        });
        for (const saved of data.messages) {
          const row = items.find((item) => item.id === saved.id);
          if (row) row.read = saved.read_at !== null;
        }
      }
      render();
      void loadFolders();
    } catch (error) {
      (detail.open ? detailStatus : status).textContent = errorText(error, 'Starea nu a putut fi salvată.');
    }
  }

  async function move(ids: string[], folder: string) {
    if (busy) return;
    setBusy(true);
    try {
      await post('/api/corespondenta/mesaje', { action: 'move', ids, folder });
      for (const id of ids) selected.delete(id);
      if (ids.includes(activeId)) detail.close();
      await loadFolders();
      await load();
    } catch (error) {
      (detail.open ? detailStatus : status).textContent = errorText(error, 'Mesajul nu a putut fi mutat.');
    } finally {
      setBusy(false);
    }
  }

  async function purge(ids: string[], question: string) {
    if (busy || !window.confirm(question)) return;
    setBusy(true);
    try {
      await post('/api/corespondenta/mesaje', { action: 'purge', ids });
      for (const id of ids) selected.delete(id);
      if (ids.includes(activeId)) detail.close();
      await loadFolders();
      await load();
    } catch (error) {
      (detail.open ? detailStatus : status).textContent = errorText(error, 'Mesajul nu a putut fi șters.');
    } finally {
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------------------------------------- detalii

  function releaseObjectUrls() {
    for (const url of objectUrls.splice(0)) URL.revokeObjectURL(url);
  }

  async function fetchBlob(path: string): Promise<Blob> {
    const response = await fetch(path, { cache: 'no-store' });
    if (!response.ok) throw new Error('Fișierul nu poate fi descărcat.');
    return response.blob();
  }

  async function previewFile(messageId: string, file: Attachment) {
    const content = $('[data-mb-file-content]');
    const fileStatus = $('[data-mb-file-status]');
    $('[data-mb-file-title]').textContent = file.filename;
    $<HTMLAnchorElement>('[data-mb-file-download]').href = `/api/corespondenta/fisier?id=${messageId}&index=${file.index}`;
    $<HTMLAnchorElement>('[data-mb-file-download]').download = file.filename;
    content.replaceChildren();
    fileDialog.showModal();
    if (!PREVIEW_TYPES.test(file.content_type)) {
      fileStatus.textContent = 'Previzualizarea nu este disponibilă pentru acest tip de fișier. Folosiți descărcarea.';
      return;
    }
    fileStatus.textContent = 'Se încarcă…';
    try {
      const blob = await fetchBlob(`/api/corespondenta/fisier?id=${messageId}&index=${file.index}&preview=1`);
      if (file.content_type === 'text/plain') {
        const pre = document.createElement('pre');
        pre.textContent = (await blob.text()).slice(0, 500_000);
        content.append(pre);
      } else {
        const url = URL.createObjectURL(blob);
        objectUrls.push(url);
        const element = file.content_type.startsWith('image/')
          ? Object.assign(new Image(), { src: url, alt: file.filename })
          : Object.assign(document.createElement(file.content_type.startsWith('audio/') ? 'audio' : 'video'), { src: url, controls: true });
        content.append(element);
      }
      fileStatus.textContent = '';
    } catch (error) {
      fileStatus.textContent = errorText(error, 'Fișierul nu poate fi afișat.');
    }
  }

  function attachmentCard(messageId: string, file: Attachment) {
    const card = document.createElement('div');
    card.className = 'mb-file';
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'mb-file-open';
    open.setAttribute('aria-label', `Deschide ${file.filename}`);
    const preview = document.createElement('span');
    preview.className = 'mb-file-preview';
    preview.setAttribute('aria-hidden', 'true');
    preview.append(icon('FileText'), document.createTextNode(file.filename.split('.').pop()?.slice(0, 8).toUpperCase() || 'FIȘIER'));
    const caption = document.createElement('span');
    caption.className = 'mb-file-name';
    caption.textContent = file.filename;
    const meta = document.createElement('span');
    meta.className = 'mb-file-meta';
    meta.textContent = `${file.inline ? 'În text · ' : ''}${formatSize(file.size)}`;
    caption.append(meta);
    open.append(preview, caption);
    open.addEventListener('click', () => void previewFile(messageId, file));
    const download = document.createElement('a');
    download.className = 'mb-icon mb-file-download';
    download.href = `/api/corespondenta/fisier?id=${messageId}&index=${file.index}`;
    download.download = file.filename;
    download.title = `Descarcă ${file.filename}`;
    download.setAttribute('aria-label', `Descarcă ${file.filename}`);
    download.append(icon('Download'));
    card.append(open, download);
    if (file.content_type.startsWith('image/') && PREVIEW_TYPES.test(file.content_type) && file.size <= 5_000_000) {
      const current = detailVersion;
      void fetchBlob(`/api/corespondenta/fisier?id=${messageId}&index=${file.index}&preview=1`).then((blob) => {
        if (current !== detailVersion) return;
        const url = URL.createObjectURL(blob);
        objectUrls.push(url);
        preview.replaceChildren(Object.assign(new Image(), { src: url, alt: '' }));
      }).catch(() => undefined);
    }
    return card;
  }

  async function openMessage(id: string) {
    releaseObjectUrls();
    activeId = id;
    const current = ++detailVersion;
    $('[data-mb-detail-title]').textContent = 'Mesaj';
    $('[data-mb-detail-party]').textContent = '';
    detailActions.replaceChildren();
    detailBody.replaceChildren();
    detailStatus.textContent = 'Se încarcă…';
    if (!detail.open) detail.showModal();
    try {
      const data = await api<Detail>(`/api/corespondenta/mesaj?id=${id}`);
      if (current !== detailVersion) return;
      const message = data.message;
      $('[data-mb-detail-title]').textContent = message.subject;
      $('[data-mb-detail-party]').textContent = `${message.direction === 'primit' ? 'De la' : 'Către'}: ${message.party} · ${CHANNEL_LABELS[message.channel]}`;
      detailStatus.textContent = '';

      const row: Row = items.find((item) => item.id === id) ?? {
        id, folder: message.folder, direction: message.direction, channel: message.channel, subject: message.subject, party: message.party,
        has_attachments: data.attachments.length > 0, size: 0, read: true, delivery: message.delivery, delivery_error: message.delivery_error, created_at: message.created_at,
      };
      row.read = true;
      const actions: HTMLElement[] = [];
      if (data.reply && message.folder !== 'deleted') {
        const reply = data.reply;
        const replyButton = iconButton('Reply', 'Răspunde', () => {
          detail.close();
          composeFor({ target: reply, lockTarget: true, subject: /^re:/i.test(message.subject) ? message.subject : `Re: ${message.subject}`, replyTo: id });
        }, true);
        actions.push(replyButton);
      }
      const eml = document.createElement('a');
      eml.className = 'mb-icon';
      eml.href = `/api/corespondenta/fisier?id=${id}&eml=1`;
      eml.download = `${message.created_at.slice(0, 10)}-${id}.eml`;
      eml.title = 'Descarcă originalul (.eml)';
      eml.setAttribute('aria-label', 'Descarcă originalul (.eml)');
      eml.append(icon('Download'));
      actions.push(eml);
      if (message.can_retry) {
        actions.push(iconButton('RotateCw', 'Retrimite prin e-mail', () => retry(id), true));
      }
      actions.push(...rowButtons(row));
      detailActions.replaceChildren(...actions);

      const headers = document.createElement('dl');
      headers.className = 'mb-headers';
      for (const [label, value] of [['De la', data.from], ['Către', data.to], ['Data', new Date(message.created_at).toLocaleString('ro-RO')]] as const) {
        if (!value) continue;
        const line = document.createElement('div');
        const term = document.createElement('dt');
        term.textContent = label;
        const definition = document.createElement('dd');
        definition.textContent = value;
        line.append(term, definition);
        headers.append(line);
      }
      const body = document.createElement('p');
      body.className = 'mb-body';
      body.textContent = data.text || '(Fără text)';
      detailBody.append(headers, body);

      if (data.attachments.length) {
        const grid = document.createElement('div');
        grid.className = 'mb-files';
        grid.append(...data.attachments.map((file) => attachmentCard(id, file)));
        detailBody.append(grid);
      }
      if (message.direction === 'trimis' && message.delivery !== 'fara' && message.delivery !== 'intern') {
        const info = document.createElement('p');
        info.className = 'mb-delivery-info';
        info.textContent = `Livrare prin e-mail: ${DELIVERY_LABELS[message.delivery]}.${message.delivery_error ? ` ${message.delivery_error}` : ''}${message.delivery === 'acceptat' ? ' Acceptarea de către furnizor nu confirmă primirea.' : ''}`;
        detailBody.append(info);
      }
      render();
      void loadFolders();
    } catch (error) {
      if (current === detailVersion) detailStatus.textContent = errorText(error, 'Mesajul nu poate fi deschis.');
    }
  }

  async function retry(id: string) {
    if (busy || !window.confirm('Retrimiteți mesajul? Dacă livrarea anterioară era incertă, destinatarul îl poate primi de două ori.')) return;
    setBusy(true);
    try {
      const result = await post<{ delivery: Delivery; error: string | null }>('/api/corespondenta/mesaj', { action: 'retry', id });
      detailStatus.textContent = result.delivery === 'acceptat' ? 'Mesaj acceptat de furnizor.' : `Trimiterea nu este confirmată. ${result.error ?? ''}`;
      await load();
    } catch (error) {
      detailStatus.textContent = errorText(error, 'Retrimiterea a eșuat.');
    } finally {
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------------------------------------- compunere

  const typeSelect = composeForm.elements.namedItem('recipient_type') as HTMLSelectElement;
  const valueInput = composeForm.elements.namedItem('recipient') as HTMLInputElement;
  const boxSelect = $<HTMLSelectElement>('[data-mb-recipient-box]');
  const templateSelect = $<HTMLSelectElement>('[data-mb-template]');
  const retainedField = $<HTMLFieldSetElement>('[data-mb-retained]');
  let composeState: { replyTo: string | null; draftId: string | null; locked: Target | null; context: ComposeContext | null } = {
    replyTo: null, draftId: null, locked: null, context: null,
  };
  let suggestTimer: ReturnType<typeof setTimeout> | undefined;

  function composeContext(): Promise<ComposeContext> {
    let context = composeContexts.get(box.id);
    if (!context) {
      context = api<ComposeContext>(`/api/corespondenta/destinatari?mailbox=${box.id}`);
      context.catch(() => composeContexts.delete(box.id));
      composeContexts.set(box.id, context);
    }
    return context;
  }

  function deliveryValue(): 'intern' | 'extern' | 'ambele' {
    return ((composeForm.querySelector<HTMLInputElement>('input[name="delivery"]:checked')?.value) ?? 'ambele') as 'intern' | 'extern' | 'ambele';
  }

  function setDelivery(value: 'intern' | 'extern' | 'ambele') {
    const input = composeForm.querySelector<HTMLInputElement>(`input[name="delivery"][value="${value}"]`);
    if (input) input.checked = true;
  }

  function updateRecipientFields() {
    const context = composeState.context;
    const internalOnly = box.kind === 'intern';
    const type = (internalOnly ? 'casuta' : typeSelect.value) as RecipientType;
    const locked = composeState.locked;
    $('[data-mb-recipient-type-field]').hidden = internalOnly || Boolean(locked);
    $('[data-mb-recipient-value-field]').hidden = Boolean(locked) || type === 'casuta' || type === 'toti';
    $('[data-mb-recipient-box-field]').hidden = Boolean(locked) || type !== 'casuta';
    const lockedText = $('[data-mb-recipient-locked]');
    lockedText.hidden = !locked;
    lockedText.textContent = locked ? `${locked.label}${locked.type === 'cont' ? ` (ID ${locked.value})` : ''}` : '';
    $('[data-mb-recipient-value-label]').textContent = type === 'cont' ? 'ID cont (6 cifre)' : 'Adresă de e-mail';
    valueInput.inputMode = type === 'cont' ? 'numeric' : 'email';
    const effective = locked?.type ?? type;
    const showDelivery = Boolean(context?.can_external) && (effective === 'cont' || effective === 'toti');
    $('[data-mb-delivery]').hidden = !showDelivery;
    $('[data-mb-delivery-external]').hidden = effective !== 'cont';
    if (!showDelivery) setDelivery(effective === 'email' ? 'extern' : 'intern');
    else if (effective !== 'cont' && deliveryValue() === 'extern') setDelivery('ambele');
  }

  async function composeFor(options: ComposeOptions = {}) {
    if (busy) return;
    composeForm.reset();
    composeStatus.textContent = '';
    retainedField.replaceChildren(Object.assign(document.createElement('legend'), { textContent: 'Atașamente păstrate din ciornă' }));
    retainedField.hidden = true;
    composeState = { replyTo: options.replyTo ?? null, draftId: options.draft?.id ?? null, locked: options.lockTarget ? (options.target ?? null) : null, context: null };
    $('[data-mb-compose-title]').textContent = options.draft ? 'Editează ciorna' : options.replyTo ? 'Răspuns' : 'Mesaj nou';
    (composeForm.elements.namedItem('subject') as HTMLInputElement).value = options.subject ?? '';
    (composeForm.elements.namedItem('body') as HTMLTextAreaElement).value = options.body ?? '';
    for (const file of options.draft?.attachments ?? []) {
      const label = document.createElement('label');
      label.className = 'mb-check';
      const checkbox = Object.assign(document.createElement('input'), { type: 'checkbox', name: 'retain', value: String(file.index), checked: true });
      label.append(checkbox, document.createTextNode(`${file.filename} (${formatSize(file.size)})`));
      retainedField.append(label);
      retainedField.hidden = false;
    }
    composeDialog.showModal();
    try {
      const context = await composeContext();
      composeState.context = context;
      for (const option of typeSelect.options) {
        option.hidden = (option.value === 'email' && !context.can_external)
          || (option.value === 'toti' && !context.can_broadcast)
          || (option.value === 'casuta' && context.internal.length === 0);
      }
      boxSelect.replaceChildren(new Option('Alegeți destinatarul…', ''), ...context.internal.map((item) => new Option(item.kind === 'parohie' ? `${item.label} (parohia)` : item.label, item.mailbox_id)));
      templateSelect.replaceChildren(new Option('Fără șablon', ''), ...context.templates.map((item) => new Option(item.name, item.id)));
      $('[data-mb-template-field]').hidden = context.templates.length === 0;
      const target = options.target;
      if (target && !composeState.locked) {
        if (target.type === 'casuta') boxSelect.value = target.value;
        else valueInput.value = target.type === 'toti' ? '' : target.value;
        if (target.type) typeSelect.value = target.type;
      } else if (!composeState.locked) {
        typeSelect.value = box.kind === 'intern' ? 'casuta' : 'cont';
      }
      if (options.draft?.delivery) setDelivery(options.draft.delivery);
      updateRecipientFields();
    } catch (error) {
      composeStatus.textContent = errorText(error, 'Destinatarii nu pot fi încărcați.');
    }
  }

  async function editDraft(id: string) {
    if (busy) return;
    try {
      const data = await api<Detail>(`/api/corespondenta/mesaj?id=${id}`);
      if (data.message.folder !== 'draft') throw new Error('Ciorna nu mai este editabilă.');
      if (detail.open) detail.close();
      const spec = data.draft;
      await composeFor({
        target: spec?.type ? { type: spec.type, value: spec.value, label: spec.label } : null,
        lockTarget: Boolean(spec?.reply_to && spec.type),
        subject: data.message.subject === '(Fără subiect)' ? '' : data.message.subject,
        body: data.text,
        replyTo: spec?.reply_to ?? null,
        draft: { id, attachments: data.attachments, delivery: spec?.delivery },
      });
    } catch (error) {
      status.textContent = errorText(error, 'Ciorna nu poate fi deschisă.');
    }
  }

  async function loadSuggestions() {
    const type = typeSelect.value;
    if (box.kind === 'intern' || (type !== 'cont' && type !== 'email')) return;
    const term = valueInput.value.trim();
    try {
      const data = await api<{ suggestions: { type: string; value: string | null; label: string }[] }>(
        `/api/corespondenta/contacte?mailbox=${box.id}&suggest=1&search=${encodeURIComponent(term)}`,
      );
      if (term !== valueInput.value.trim()) return;
      const options = $('[data-mb-recipient-options]');
      options.replaceChildren(...data.suggestions.filter((item) => item.type === type && item.value).map((item) => {
        const option = document.createElement('option');
        option.value = item.value!;
        option.label = item.label;
        return option;
      }));
    } catch {
      // Sugestiile sunt opționale.
    }
  }

  typeSelect.addEventListener('change', updateRecipientFields);
  valueInput.addEventListener('input', () => {
    clearTimeout(suggestTimer);
    suggestTimer = setTimeout(() => void loadSuggestions(), 200);
  });
  templateSelect.addEventListener('change', () => {
    const template = composeState.context?.templates.find((item) => item.id === templateSelect.value);
    if (!template) return;
    const body = composeForm.elements.namedItem('body') as HTMLTextAreaElement;
    const subject = composeForm.elements.namedItem('subject') as HTMLInputElement;
    if (body.value.trim() && !window.confirm('Înlocuiți textul mesajului cu șablonul ales?')) return;
    body.value = template.body;
    if (template.subject && !composeState.replyTo) subject.value = template.subject;
  });
  composeDialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
  });

  composeForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const draft = (event.submitter as HTMLButtonElement | null)?.value === 'draft';
    const form = new FormData();
    const locked = composeState.locked;
    const type = locked?.type ?? (box.kind === 'intern' ? 'casuta' : (typeSelect.value as RecipientType));
    const value = locked?.value ?? (type === 'casuta' ? boxSelect.value : type === 'toti' ? 'toti' : valueInput.value.trim());
    const files = [...((composeForm.elements.namedItem('attachments') as HTMLInputElement).files ?? [])];
    const retained = [...retainedField.querySelectorAll<HTMLInputElement>('input[name="retain"]:checked')].map((input) => Number(input.value));
    const body = (composeForm.elements.namedItem('body') as HTMLTextAreaElement).value;

    if (!draft && !value) {
      composeStatus.textContent = 'Alegeți destinatarul.';
      return;
    }
    if (!draft && !body.trim() && !files.length && !retained.length) {
      composeStatus.textContent = 'Scrieți un mesaj sau adăugați un atașament.';
      return;
    }
    if (files.length + retained.length > MAX_FILES || files.reduce((total, file) => total + file.size, 0) * 1.37 > MAX_BYTES) {
      composeStatus.textContent = 'Cel mult 20 de atașamente și 20 MB pentru mesajul complet (inclusiv codificarea).';
      return;
    }
    if (type === 'toti' && !draft && !window.confirm('Trimiteți anunțul către toți enoriașii?')) return;

    form.set('mailbox', box.id);
    form.set('action', draft ? 'draft' : 'send');
    form.set('recipient_type', value ? type : '');
    form.set('recipient', value);
    form.set('delivery', deliveryValue());
    form.set('subject', (composeForm.elements.namedItem('subject') as HTMLInputElement).value);
    form.set('body', body);
    if (composeState.replyTo) form.set('reply_to', composeState.replyTo);
    if (composeState.draftId) {
      form.set('draft_id', composeState.draftId);
      form.set('retained', JSON.stringify(retained));
    }
    for (const file of files) form.append('attachments', file);

    setBusy(true);
    composeStatus.textContent = draft ? 'Se salvează…' : 'Se trimite…';
    try {
      const result = await api<{ status: string; error?: string | null; recipients?: number; external_recipients?: number; internal?: boolean }>(
        '/api/corespondenta/compune',
        { method: 'POST', body: form },
      );
      composeDialog.close();
      status.textContent = result.status === 'draft'
        ? 'Ciorna a fost salvată.'
        : result.status === 'anunt'
          ? `Anunț livrat în platformă către ${result.recipients ?? 0} conturi${result.external_recipients ? `; ${result.external_recipients} e-mailuri se trimit automat în fundal` : ''}.`
          : result.status === 'intern'
            ? 'Mesaj livrat în platformă.'
            : result.status === 'acceptat'
              ? `Mesaj acceptat de furnizor pentru livrare${result.internal ? ' și livrat în platformă' : ''}.`
              : `Mesajul a fost salvat, dar trimiterea prin e-mail nu este confirmată. ${result.error ?? ''}`;
      await loadFolders();
      await load();
    } catch (error) {
      composeStatus.textContent = errorText(error, 'Mesajul nu a putut fi trimis.');
    } finally {
      setBusy(false);
    }
  });

  // ---------------------------------------------------------------------------------------------- foldere

  const folderDialog = $<HTMLDialogElement>('[data-mb-folder-dialog]');
  const folderForm = $<HTMLFormElement>('[data-mb-folder-form]');
  $('[data-mb-folder-create]').addEventListener('click', () => {
    folderForm.reset();
    $('[data-mb-folder-status]').textContent = '';
    folderDialog.showModal();
  });
  folderForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const name = (folderForm.elements.namedItem('name') as HTMLInputElement).value;
    try {
      const data = await post<{ id: string }>('/api/corespondenta/foldere', { mailbox: box.id, name });
      folderDialog.close();
      await loadFolders(data.id);
      await load();
    } catch (error) {
      $('[data-mb-folder-status]').textContent = errorText(error, 'Folderul nu a putut fi creat.');
    }
  });
  $('[data-mb-folder-delete]').addEventListener('click', async () => {
    const folder = folders.find((item) => item.id === folderSelect.value);
    if (!folder?.custom || !window.confirm(`Ștergeți folderul „${folder.name}”? Mesajele din el revin în Primite.`)) return;
    try {
      await post('/api/corespondenta/foldere', { mailbox: box.id, action: 'delete', folder: folder.id });
      await loadFolders('inbox');
      await load();
    } catch (error) {
      status.textContent = errorText(error, 'Folderul nu a putut fi șters.');
    }
  });

  // ---------------------------------------------------------------------------------------------- agendă

  let contactPage = 0;
  let contactVersion = 0;
  let contactsExpanded = false;
  let contactTimer: ReturnType<typeof setTimeout> | undefined;
  const expandedContacts = new Set<string>();
  const contactSearch = $<HTMLInputElement>('[data-mb-contact-search]');
  const contactCategory = $<HTMLSelectElement>('[data-mb-contact-category]');
  const contactList = $('[data-mb-contact-list]');
  const contactStatus = $('[data-mb-contact-status]');
  const toggleAll = $<HTMLButtonElement>('[data-mb-contacts-toggle]');

  function updateContactExpansion() {
    for (const item of contactList.querySelectorAll<HTMLElement>('[data-contact]')) {
      const expanded = contactsExpanded || expandedContacts.has(item.dataset.contact!);
      item.classList.toggle('is-collapsed', !expanded);
      item.querySelector('.mb-contact-main')?.setAttribute('aria-expanded', String(expanded));
    }
    toggleAll.setAttribute('aria-pressed', String(contactsExpanded));
    toggleAll.replaceChildren(icon(contactsExpanded ? 'ChevronUp' : 'ChevronDown'), Object.assign(document.createElement('span'), { textContent: contactsExpanded ? 'Restrânge toate' : 'Extinde toate' }));
  }

  function contactButton(iconName: string, label: string, style: string, action: () => void | Promise<void>) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `mb-contact-button ${style}`;
    button.title = label;
    button.setAttribute('aria-label', label);
    button.append(icon(iconName), Object.assign(document.createElement('span'), { textContent: label }));
    button.addEventListener('click', () => void action());
    return button;
  }

  async function updateContact(contact: Contact, action: string, categories?: string[]) {
    try {
      await post('/api/corespondenta/contacte', { contact: contact.id, action, categories });
      await loadContacts();
    } catch (error) {
      contactStatus.textContent = errorText(error, 'Contactul nu a putut fi actualizat.');
    }
  }

  async function loadContacts() {
    const current = ++contactVersion;
    contactStatus.textContent = 'Se încarcă…';
    try {
      const params = new URLSearchParams({ mailbox: box.id, page: String(contactPage), search: contactSearch.value.trim(), category: contactCategory.value });
      const data = await api<{ total: number; categories: string[]; contacts: Contact[] }>(`/api/corespondenta/contacte?${params}`);
      if (current !== contactVersion) return;
      const chosen = contactCategory.value;
      contactCategory.replaceChildren(new Option('Toate categoriile', ''), new Option('Fără categorie', '__fara'), ...data.categories.map((item) => new Option(item, item)));
      contactCategory.value = chosen;
      contactList.replaceChildren(...data.contacts.map((contact) => contactItem(contact, data.categories)));
      updateContactExpansion();
      contactStatus.textContent = data.total ? `${data.total} ${data.total === 1 ? 'contact' : 'contacte'}` : 'Niciun contact găsit.';
      const pages = Math.max(1, Math.ceil(data.total / 50));
      $('[data-mb-contact-page]').textContent = `${contactPage + 1} / ${pages}`;
      $<HTMLButtonElement>('[data-mb-contact-prev]').disabled = contactPage === 0;
      $<HTMLButtonElement>('[data-mb-contact-next]').disabled = contactPage + 1 >= pages;
    } catch (error) {
      if (current === contactVersion) contactStatus.textContent = errorText(error, 'Agenda nu este disponibilă.');
    }
  }

  function contactItem(contact: Contact, allCategories: string[]) {
    const key = contact.id;
    const item = document.createElement('li');
    item.className = 'mb-contact is-collapsed';
    item.dataset.contact = key;
    const main = document.createElement('div');
    main.className = 'mb-contact-main';
    main.tabIndex = 0;
    main.setAttribute('role', 'button');
    main.setAttribute('aria-expanded', 'false');
    const label = contact.name ?? contact.email ?? `ID ${contact.account_id}`;
    main.setAttribute('aria-label', `Detalii contact ${label}`);

    const info = document.createElement('div');
    info.className = 'mb-contact-info';
    const name = Object.assign(document.createElement('span'), { className: 'mb-contact-name', textContent: label });
    const address = Object.assign(document.createElement('span'), {
      className: 'mb-contact-email',
      textContent: [contact.account_id ? `ID ${contact.account_id}` : '', contact.email ?? ''].filter(Boolean).join(' · '),
    });
    info.append(name, address);
    if (contact.status !== 'activ') {
      info.append(Object.assign(document.createElement('span'), { className: 'mb-contact-state', textContent: contact.status === 'spam' ? 'SPAM · SUSPENDAT' : 'ADRESĂ BLOCATĂ' }));
    }
    const tags = document.createElement('span');
    tags.className = 'mb-tags';
    if (!contact.categories.length) tags.append(Object.assign(document.createElement('span'), { className: 'mb-tag', textContent: 'Fără categorie' }));
    for (const category of contact.categories) {
      const tag = Object.assign(document.createElement('span'), { className: 'mb-tag', textContent: category });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.title = `Elimină categoria ${category}`;
      remove.setAttribute('aria-label', `Elimină categoria ${category}`);
      remove.append(icon('X'));
      remove.addEventListener('click', () => void updateContact(contact, 'categorii', contact.categories.filter((value) => value !== category)));
      tag.append(remove);
      tags.append(tag);
    }
    info.append(tags);

    const activity = document.createElement('div');
    activity.className = 'mb-contact-activity';
    const events = document.createElement('ol');
    events.setAttribute('aria-label', `Activitate recentă ${label}`);
    for (const event of contact.events) {
      const entry = document.createElement('li');
      const time = document.createElement('time');
      time.dateTime = event.created_at;
      time.textContent = new Date(event.created_at).toLocaleString('ro-RO', { dateStyle: 'short', timeStyle: 'short' });
      entry.append(document.createTextNode(`${event.direction === 'primit' ? 'Primit' : 'Trimis'} · ${CHANNEL_LABELS[event.channel]}`), time);
      events.append(entry);
    }
    if (!contact.events.length) events.append(Object.assign(document.createElement('li'), { textContent: 'Fără mesaje înregistrate' }));
    activity.append(events);
    main.append(info, activity);

    if (contact.status === 'activ') {
      const compose = contactButton('SquarePen', 'Compune', 'is-primary mb-contact-compose', () => {
        contactsDialog.close();
        void composeFor({ target: contact.account_id ? { type: 'cont', value: String(contact.account_id), label } : { type: 'email', value: contact.email ?? '', label } });
      });
      main.append(compose);
    }
    const toggle = () => {
      if (contactsExpanded) {
        contactsExpanded = false;
        for (const other of contactList.querySelectorAll<HTMLElement>('[data-contact]')) expandedContacts.add(other.dataset.contact!);
      }
      if (expandedContacts.has(key)) expandedContacts.delete(key);
      else expandedContacts.add(key);
      updateContactExpansion();
    };
    main.addEventListener('click', (event) => {
      if (!(event.target instanceof Element && event.target.closest('button, select, input, a'))) toggle();
    });
    main.addEventListener('keydown', (event) => {
      if (event.target === main && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        toggle();
      }
    });

    const footer = document.createElement('div');
    footer.className = 'mb-contact-footer';
    const categoryControl = document.createElement('div');
    categoryControl.className = 'mb-category';
    const categoryInput = Object.assign(document.createElement('input'), { className: 'input', maxLength: 64, placeholder: 'Categorie…' });
    categoryInput.setAttribute('aria-label', `Adaugă o categorie pentru ${label}`);
    const datalistId = `mb-categories-${key}`;
    const datalist = Object.assign(document.createElement('datalist'), { id: datalistId });
    datalist.append(...allCategories.filter((value) => !contact.categories.includes(value)).map((value) => new Option(value, value)));
    categoryInput.setAttribute('list', datalistId);
    const addCategory = contactButton('SquarePen', 'Adaugă', '', () => {
      const value = categoryInput.value.replace(/\s+/g, ' ').trim();
      if (value && !contact.categories.includes(value)) void updateContact(contact, 'categorii', [...contact.categories, value]);
    });
    categoryControl.append(categoryInput, datalist, addCategory);
    const actions = document.createElement('div');
    actions.className = 'mb-contact-actions';
    if (contact.status === 'activ') {
      actions.append(
        contactButton('Ban', 'Blochează', '', () => {
          if (window.confirm(`Blocați ${label}? Mesajele de la și către acest contact vor fi oprite.`)) void updateContact(contact, 'blocheaza');
        }),
        contactButton('ShieldAlert', 'Spam', 'is-danger', () => {
          if (window.confirm(`Marcați ${label} ca spam? Mesajele primite vor merge direct în Șterse.`)) void updateContact(contact, 'spam');
        }),
      );
    } else {
      actions.append(contactButton('ShieldCheck', 'Deblochează', '', () => updateContact(contact, 'deblocheaza')));
    }
    actions.append(contactButton('Trash2', 'Șterge', 'is-danger', () => {
      if (window.confirm(`Ștergeți ${label} din agendă? Mesajele existente nu se șterg.`)) void updateContact(contact, 'sterge');
    }));
    footer.append(categoryControl, actions);
    item.append(main, footer);
    return item;
  }

  $('[data-mb-contacts]').addEventListener('click', () => {
    contactPage = 0;
    contactsDialog.showModal();
    void loadContacts();
  });
  toggleAll.addEventListener('click', () => {
    contactsExpanded = !contactsExpanded;
    expandedContacts.clear();
    updateContactExpansion();
  });
  contactSearch.addEventListener('input', () => {
    clearTimeout(contactTimer);
    contactTimer = setTimeout(() => {
      contactPage = 0;
      void loadContacts();
    }, 250);
  });
  contactCategory.addEventListener('change', () => {
    contactPage = 0;
    void loadContacts();
  });
  $('[data-mb-contact-prev]').addEventListener('click', () => {
    contactPage = Math.max(0, contactPage - 1);
    void loadContacts();
  });
  $('[data-mb-contact-next]').addEventListener('click', () => {
    contactPage++;
    void loadContacts();
  });

  // ---------------------------------------------------------------------------------------------- setări

  const settingsDialog = $<HTMLDialogElement>('[data-mb-settings-dialog]');
  const settingsForm = $<HTMLFormElement>('[data-mb-settings-form]');
  const forwardsPanel = $('[data-mb-forwards]');
  const forwardList = $('[data-mb-forward-list]');
  const forwardForm = $<HTMLFormElement>('[data-mb-forward-form]');
  const forwardStatus = $('[data-mb-forward-status]');

  async function loadForwards() {
    forwardStatus.textContent = 'Se încarcă…';
    try {
      const data = await api<{ forwards: { id: string; address: string; verified: boolean }[] }>(`/api/corespondenta/setari?mailbox=${box.id}`);
      forwardList.replaceChildren(...data.forwards.map((item) => {
        const entry = document.createElement('li');
        const label = Object.assign(document.createElement('span'), { textContent: `${item.address}${item.verified ? '' : ' (așteaptă confirmarea)'}` });
        const remove = Object.assign(document.createElement('button'), { type: 'button', className: 'btn', textContent: 'Elimină' });
        remove.addEventListener('click', async () => {
          if (!window.confirm(`Eliminați ${item.address}?`)) return;
          try {
            await post('/api/corespondenta/setari', { action: 'forward_remove', forward: item.id });
            await loadForwards();
          } catch (error) {
            forwardStatus.textContent = errorText(error, 'Adresa nu a putut fi eliminată.');
          }
        });
        entry.append(label, remove);
        return entry;
      }));
      forwardStatus.textContent = data.forwards.length ? '' : 'Nicio adresă de redirecționare.';
    } catch (error) {
      forwardStatus.textContent = errorText(error, 'Adresele nu pot fi încărcate.');
    }
  }

  forwardForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const input = forwardForm.elements.namedItem('address') as HTMLInputElement;
    try {
      await post('/api/corespondenta/setari', { action: 'forward_add', mailbox: box.id, address: input.value.trim() });
      input.value = '';
      await loadForwards();
    } catch (error) {
      forwardStatus.textContent = errorText(error, 'Adresa nu a putut fi adăugată.');
    }
  });

  $('[data-mb-settings]').addEventListener('click', () => {
    const parish = box.kind === 'parohie';
    settingsForm.hidden = parish;
    forwardsPanel.hidden = !parish;
    if (parish) {
      forwardList.replaceChildren();
      forwardForm.reset();
      settingsDialog.showModal();
      void loadForwards();
      return;
    }
    (settingsForm.elements.namedItem('forward_address') as HTMLInputElement).value = box.forwardAddress ?? '';
    (settingsForm.elements.namedItem('forward_enabled') as HTMLInputElement).checked = box.forwardEnabled;
    $('[data-mb-settings-verified]').textContent = box.forwardAddress
      ? box.forwardVerified ? 'Adresa este confirmată de developer.' : 'Adresa așteaptă confirmarea developerului.'
      : '';
    $('[data-mb-settings-relay]').textContent = box.relayAddress
      ? `Din căsuța privată confirmată puteți scrie în numele acestei căsuțe la ${box.relayAddress}, cu destinatarul la începutul subiectului: [ID cont], [ID cont intern] sau [adresa@exemplu.ro]. Mesajul ajunge și în Trimise.`
      : '';
    $('[data-mb-settings-status]').textContent = '';
    settingsDialog.showModal();
  });
  settingsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const address = (settingsForm.elements.namedItem('forward_address') as HTMLInputElement).value.trim();
    const enabled = (settingsForm.elements.namedItem('forward_enabled') as HTMLInputElement).checked;
    try {
      await post('/api/corespondenta/setari', { mailbox: box.id, forward_enabled: enabled, forward_address: address });
      const changed = (box.forwardAddress ?? '') !== address;
      box.forwardAddress = address || null;
      box.forwardEnabled = enabled;
      if (changed) box.forwardVerified = false;
      settingsDialog.close();
      status.textContent = changed && address ? 'Setările au fost salvate. Developerul trebuie să confirme noua adresă.' : 'Setările au fost salvate.';
    } catch (error) {
      $('[data-mb-settings-status]').textContent = errorText(error, 'Setările nu au putut fi salvate.');
    }
  });

  // ---------------------------------------------------------------------------------------------- acțiuni în lot

  async function bulk(action: string) {
    const rows = [...selected.values()];
    if (busy || !rows.length) return;
    if (action === 'read' || action === 'unread') {
      setBusy(true);
      await setRead(rows.map((row) => row.id), action === 'read');
      status.textContent = `${rows.length} mesaje marcate ${action === 'read' ? 'citite' : 'necitite'}.`;
      setBusy(false);
      return;
    }
    if (action === 'delete') {
      if (folderSelect.value === 'deleted') {
        await purge(rows.map((row) => row.id), `Ștergeți definitiv ${rows.length} mesaje? Operația nu poate fi anulată.`);
      } else {
        await move(rows.map((row) => row.id), 'deleted');
      }
      return;
    }
    setBusy(true);
    status.textContent = 'Se pregătește descărcarea…';
    try {
      const files: { name: string; data: Uint8Array }[] = [];
      for (const row of rows) {
        const blob = await fetchBlob(`/api/corespondenta/fisier?id=${row.id}&eml=1`);
        files.push({ name: `${row.created_at.slice(0, 10)}-${row.id}.eml`, data: new Uint8Array(await blob.arrayBuffer()) });
      }
      if (files.length === 1) saveBlob(new Blob([files[0].data.slice().buffer], { type: 'message/rfc822' }), files[0].name);
      else saveBlob(createZip(files), 'mesaje-selectate.zip');
      status.textContent = `${files.length} mesaje pregătite pentru descărcare.`;
    } catch (error) {
      status.textContent = errorText(error, 'Descărcarea a eșuat.');
    } finally {
      setBusy(false);
    }
  }

  // ---------------------------------------------------------------------------------------------- evenimente

  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-mb-bulk]')) {
    button.addEventListener('click', () => void bulk(button.dataset.mbBulk!));
  }
  selectAll.addEventListener('change', () => {
    for (const row of items.filter(visible)) {
      if (selectAll.checked) selected.set(row.id, row);
      else selected.delete(row.id);
    }
    render();
  });
  folderSelect.addEventListener('change', () => {
    clearSelection();
    $('[data-mb-folder-delete]').hidden = !folders.find((folder) => folder.id === folderSelect.value)?.custom;
    void load();
  });
  filter.addEventListener('change', () => {
    clearSelection();
    render();
  });
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      clearSelection();
      void load();
    }, 300);
  });
  more.addEventListener('click', () => void load(true));
  scroll.addEventListener('scroll', () => {
    if (scroll.scrollHeight - scroll.clientHeight - scroll.scrollTop < 180) void load(true);
  }, { passive: true });
  $('[data-mb-compose]').addEventListener('click', () => void composeFor());
  $('[data-mb-refresh]').addEventListener('click', async () => {
    clearSelection();
    await loadFolders();
    await load();
  });
  detail.addEventListener('close', () => {
    releaseObjectUrls();
    activeId = '';
    ++detailVersion;
  });
  fileDialog.addEventListener('close', () => $('[data-mb-file-content]').replaceChildren());
  for (const button of root.querySelectorAll<HTMLButtonElement>('[data-mb-box]')) {
    button.addEventListener('click', async () => {
      const chosen = boxes.find((item) => item.id === button.dataset.mbBox);
      if (!chosen || chosen.id === box.id || busy) return;
      box = chosen;
      const url = new URL(window.location.href);
      url.searchParams.set('casuta', box.id);
      history.replaceState(null, '', url);
      clearSelection();
      search.value = '';
      showBox();
      await loadFolders('inbox');
      await load();
    });
  }

  const anyDialogOpen = () => [...root.querySelectorAll('dialog')].some((dialog) => dialog.open);
  const refreshVisible = () => {
    if (!document.hidden && !busy && !loading && selected.size === 0 && scroll.scrollTop < 16 && !anyDialogOpen()) void load();
  };
  window.setInterval(refreshVisible, 60_000);
  document.addEventListener('visibilitychange', refreshVisible);

  showBox();
  void loadFolders('inbox').then(() => load()).catch((error: unknown) => {
    status.textContent = errorText(error, 'Corespondența nu este disponibilă.');
  });
}
