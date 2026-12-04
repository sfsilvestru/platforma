-- Conținut editabil din consola developer (tabul „Aspect și conținut”), în Markdown: deocamdată rugăciunile
-- dinainte și de după Sfânta Spovedanie din Spovedanie Live. Lista cheilor: src/lib/ui/content.ts.

insert into public.app_functions (key, kind) values
  ('dezvoltator.continut', 'dezvoltare');

create table public.app_content (
  key text primary key check (key ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),
  body text not null default '' check (char_length(body) <= 100000),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles (id) on delete set null
);

insert into public.app_content (key) values
  ('rugaciuni.inainte_spovedanie'),
  ('rugaciuni.dupa_spovedanie');

alter table public.app_content enable row level security;
revoke all on public.app_content from anon, authenticated;

-- Conținutul nu este confidențial; îl citește orice utilizator autentificat.
create function public.app_content_get(p_keys text[])
returns table (key text, body text, updated_at timestamptz)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if (select public.current_profile_id()) is null then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_keys is null or cardinality(p_keys) > 20 then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  return query
  select c.key, c.body, c.updated_at
  from public.app_content c
  where c.key = any(p_keys)
  order by c.key;
end;
$$;

create function public.set_app_content(p_key text, p_body text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('dezvoltator.continut') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_body is null or char_length(p_body) > 100000 then
    raise exception 'Conținut invalid' using errcode = '22023';
  end if;
  update public.app_content
  set body = p_body, updated_at = now(), updated_by = (select public.current_profile_id())
  where key = p_key;
  if not found then
    raise exception 'Conținut inexistent' using errcode = '22023';
  end if;
end;
$$;

revoke execute on function public.app_content_get(text[]), public.set_app_content(text, text)
from public, anon, authenticated;
grant execute on function public.app_content_get(text[]), public.set_app_content(text, text)
to authenticated;
