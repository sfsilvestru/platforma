-- Primirea din exterior pe fiecare adresă a domeniului (căsuțele parohiei și ale preoților, adresa platformei).
-- Adresele noi primesc implicit; o adresă oprită este respinsă de platformă chiar dacă Cloudflare o trimite Workerului
-- (ex. prin catch-all). Regulile Cloudflare (adresă → Worker) se creează sau se șterg din Worker, prin adaptorul de rutare.

alter table public.mailboxes add column receive_external boolean not null default true;
alter table public.mail_settings add column relay_receive boolean not null default true;

drop function public.mail_admin_settings();
create function public.mail_admin_settings()
returns table (
  domain text,
  relay_local text,
  inbound_enabled boolean,
  forward_mode text,
  storage_primary text,
  relay_receive boolean,
  updated_at timestamptz
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_developer();
  return query select s.domain, s.relay_local, s.inbound_enabled, s.forward_mode, s.storage_primary, s.relay_receive,
    s.updated_at
  from public.mail_settings s;
end;
$$;

drop function public.mail_inbound_settings();
create function public.mail_inbound_settings()
returns table (domain text, relay_local text, inbound_enabled boolean, forward_mode text, relay_receive boolean)
language sql
stable
security definer
set search_path = ''
as $$
  select s.domain, s.relay_local, s.inbound_enabled, s.forward_mode, s.relay_receive from public.mail_settings s;
$$;

drop function public.mail_admin_mailboxes();
create function public.mail_admin_mailboxes()
returns table (
  mailbox_id uuid,
  kind public.mailbox_kind,
  name text,
  local_part text,
  owner_account_id bigint,
  owner_name text,
  is_active boolean,
  receive_external boolean,
  forward_enabled boolean,
  forward_address text,
  forward_verified boolean,
  members jsonb
)
language plpgsql
stable
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  perform public.mail_assert_developer();
  return query
  select m.id, m.kind, m.name, m.local_part, p.account_id, p.display_name, m.is_active, m.receive_external,
    m.forward_enabled, m.forward_address, m.forward_verified,
    coalesce((
      select jsonb_agg(jsonb_build_object('account_id', mp.account_id, 'display_name', mp.display_name) order by mp.account_id)
      from public.mailbox_members mm join public.profiles mp on mp.id = mm.profile_id
      where mm.mailbox_id = m.id
    ), '[]'::jsonb)
  from public.mailboxes m
  left join public.profiles p on p.id = m.owner_profile_id
  where m.kind <> 'intern'
  order by m.kind, m.created_at;
end;
$$;

-- `p_mailbox` null: adresa platformei (redirecționare).
create function public.mail_admin_set_receive(p_mailbox uuid, p_enabled boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.mail_assert_developer();
  if p_enabled is null then
    raise exception 'Cerere invalidă' using errcode = '22023';
  end if;
  if p_mailbox is null then
    update public.mail_settings
    set relay_receive = p_enabled, updated_by = (select public.current_profile_id()), updated_at = now()
    where id;
  else
    update public.mailboxes set receive_external = p_enabled, updated_at = now()
    where id = p_mailbox and kind <> 'intern';
    if not found then
      raise exception 'Căsuță inexistentă' using errcode = '22023';
    end if;
  end if;
end;
$$;

create or replace function public.mail_inbound_route(p_local_lookup text, p_sender_lookup text)
returns table (
  mailbox_id uuid,
  kind public.mailbox_kind,
  forward_addresses text[],
  contact_status public.mail_contact_status
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.kind,
    case
      when m.kind = 'preot' then
        case when m.forward_enabled and m.forward_verified and not public.mail_forward_blocked(m.forward_lookup)
          then array[m.forward_address] else array[]::text[] end
      else coalesce((
        select array_agg(f.address order by f.created_at) from public.mailbox_forwards f
        where f.mailbox_id = m.id and f.verified and not public.mail_forward_blocked(f.address_lookup)
      ), array[]::text[])
    end,
    (select c.status from public.mail_contacts c
     where c.mailbox_id = m.id and c.profile_id is null and c.email_lookup = p_sender_lookup)
  from public.mailboxes m
  cross join public.mail_settings s
  where s.inbound_enabled and m.is_active and m.receive_external and m.kind <> 'intern'
    and m.local_lookup = p_local_lookup;
$$;

-- Configurația criptată a adaptorului de rutare activ, pentru server (ex. regula adresei alese de preot).
create function public.mail_routing_integration()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select c.encrypted_config from public.integration_configs c
  where c.key = 'mail_dns.cloudflare' and c.enabled and c.encrypted_config is not null;
$$;

revoke execute on function
  public.mail_admin_settings(),
  public.mail_inbound_settings(),
  public.mail_admin_mailboxes(),
  public.mail_admin_set_receive(uuid, boolean),
  public.mail_routing_integration()
from public, anon, authenticated;

grant execute on function
  public.mail_admin_settings(),
  public.mail_admin_mailboxes(),
  public.mail_admin_set_receive(uuid, boolean)
to authenticated;

grant execute on function
  public.mail_inbound_settings(),
  public.mail_routing_integration()
to service_role;
