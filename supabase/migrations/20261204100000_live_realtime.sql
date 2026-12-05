-- Actualizări live (Supabase Realtime, varianta C): orice modificare a programului unui preot trimite un semnal fără date
-- pe canalul privat `spovedanie:<preot>`; paginile recitesc apoi datele prin API-ul platformei (cu RLS).
-- Ascultarea cere un token de 10 minute emis de Worker (rol `anon`, revendicarea `canale`), verificat de politica de mai jos.

create function public.realtime_topic_allowed(p_topic text, p_claims jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    p_claims ->> 'role' = 'anon'
    and p_claims ->> 'iss' = 'platforma-sfantul-silvestru'
    and jsonb_typeof(p_claims -> 'canale') = 'array'
    and (p_claims -> 'canale') ? p_topic,
    false
  );
$$;

-- Un singur semnal pe canal și tranzacție; lipsa Realtime (teste, alte medii) sau o eroare nu blochează modificarea.
create function public.realtime_ping(p_topic text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_flag text := 'sfs_live.t' || md5(p_topic);
  v_tx text := txid_current()::text;
begin
  if p_topic is null or to_regprocedure('realtime.send(jsonb, text, text, boolean)') is null then
    return;
  end if;
  if current_setting(v_flag, true) = v_tx then
    return;
  end if;
  perform set_config(v_flag, v_tx, true);
  execute 'select realtime.send($1, $2, $3, true)' using '{}'::jsonb, 'schimbare', p_topic;
exception when others then
  raise warning 'Semnalul live nu a putut fi trimis';
end;
$$;

create function public.confession_slot_topic(p_slot uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select 'spovedanie:' || s.priest_key from public.confession_slots s where s.id = p_slot;
$$;

create function public.confession_realtime_slots()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') then
    perform public.realtime_ping('spovedanie:' || old.priest_key);
  end if;
  if tg_op in ('INSERT', 'UPDATE') then
    perform public.realtime_ping('spovedanie:' || new.priest_key);
  end if;
  return null;
end;
$$;

-- Programările și consemnările din Live sunt legate de sesiune (slot_id).
create function public.confession_realtime_by_slot()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.slot_id is not null then
    perform public.realtime_ping(public.confession_slot_topic(old.slot_id));
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.slot_id is not null then
    perform public.realtime_ping(public.confession_slot_topic(new.slot_id));
  end if;
  return null;
end;
$$;

create function public.confession_realtime_notices()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_booking uuid := case when tg_op = 'DELETE' then old.booking_id else new.booking_id end;
begin
  perform public.realtime_ping(public.confession_slot_topic(b.slot_id))
  from public.confession_bookings b
  where b.id = v_booking and b.slot_id is not null;
  return null;
end;
$$;

create trigger confession_slots_realtime
after insert or update or delete on public.confession_slots
for each row execute function public.confession_realtime_slots();

create trigger confession_bookings_realtime
after insert or update or delete on public.confession_bookings
for each row execute function public.confession_realtime_by_slot();

create trigger confession_attendance_realtime
after insert or update or delete on public.confession_attendance
for each row execute function public.confession_realtime_by_slot();

create trigger confession_notices_realtime
after insert or update or delete on public.confession_notices
for each row execute function public.confession_realtime_notices();

revoke execute on function
  public.realtime_ping(text),
  public.confession_slot_topic(uuid),
  public.confession_realtime_slots(),
  public.confession_realtime_by_slot(),
  public.confession_realtime_notices()
from public, anon, authenticated;

-- Politica este evaluată de Realtime cu revendicările tokenului; funcția nu citește tabele.
revoke execute on function public.realtime_topic_allowed(text, jsonb) from public;
grant execute on function public.realtime_topic_allowed(text, jsonb) to anon, authenticated;

do $$
begin
  if to_regclass('realtime.messages') is not null then
    execute $policy$
      create policy "platforma: ascultare canale permise de token"
      on realtime.messages
      for select
      to anon
      using (
        realtime.messages.extension = 'broadcast'
        and public.realtime_topic_allowed((select realtime.topic()), (select auth.jwt()))
      )
    $policy$;
  end if;
end;
$$;
