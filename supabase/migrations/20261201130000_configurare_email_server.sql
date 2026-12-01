-- Configurația furnizorului de e-mail activ, pentru server. Trimiterea e-mailurilor este o acțiune a platformei
-- (invitații, notificări), autorizată de operația care o declanșează; configurația rămâne criptată cu cheia Workerului.

create function public.active_email_integration()
returns table (key text, encrypted_config text)
language sql
stable
security definer
set search_path = ''
as $$
  select c.key, c.encrypted_config
  from public.integration_configs c
  where c.key like 'email.%' and c.enabled and c.encrypted_config is not null
  order by c.updated_at desc
  limit 1;
$$;

revoke execute on function public.active_email_integration() from public, anon, authenticated;
grant execute on function public.active_email_integration() to service_role;
