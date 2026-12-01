-- Componente vizuale ale interfeței (capitolele din antet, nota de informare privind datele personale),
-- afișate sau ascunse global de developer. Nu controlează accesul: acesta rămâne la public.app_functions.
-- Lista este sincronizată cu src/lib/ui/components.ts (verificat în tests/db/componente-vizuale.test.ts).

insert into public.app_functions (key, kind) values
  ('dezvoltator.componente', 'dezvoltare');

create table public.ui_components (
  key text primary key check (key ~ '^[a-z0-9_]+(\.[a-z0-9_]+)+$'),
  visible boolean not null default true,
  updated_at timestamptz not null default now()
);

insert into public.ui_components (key) values
  ('antet.avizier'),
  ('antet.spovedanie'),
  ('antet.cateheza_copii'),
  ('antet.cateheza_adulti'),
  ('antet.pomelnic'),
  ('antet.abonamente'),
  ('antet.corespondenta'),
  ('antet.grupuri'),
  ('antet.utilizatori'),
  ('nota_date.autentificare'),
  ('nota_date.profil');

create function public.set_ui_component_visible(p_key text, p_visible boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.has_function('dezvoltator.componente') then
    raise exception 'Neautorizat' using errcode = '42501';
  end if;
  if p_visible is null then
    raise exception 'Valoare invalidă' using errcode = '22023';
  end if;

  update public.ui_components set visible = p_visible, updated_at = now() where key = p_key;
  if not found then
    raise exception 'Componentă inexistentă' using errcode = '22023';
  end if;
end;
$$;

alter table public.ui_components enable row level security;

revoke all on public.ui_components from anon, authenticated;
-- Pagina de autentificare (anonimă) citește și ea starea notei de informare.
grant select on public.ui_components to anon, authenticated;

create policy ui_components_select on public.ui_components
for select to anon, authenticated
using (true);

revoke execute on function public.set_ui_component_visible(text, boolean) from public, anon, authenticated;
grant execute on function public.set_ui_component_visible(text, boolean) to authenticated;
