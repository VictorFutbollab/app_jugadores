-- Deshace supabase/migrations/20261202120000_correos_smtp.sql
-- Vuelve a dejar admin_correos_crear como en 20261201120000_correos.sql
-- (sin direcciones escritas a mano). No borra datos.
drop function if exists public.correos_enviados_24h();
drop function if exists public.admin_correos_crear(text, text, uuid[], text[]);

create function public.admin_correos_crear(asunto text, cuerpo text, destinatarios uuid[]) returns uuid
language plpgsql security definer set search_path = '' as $$
declare cid uuid; n int;
begin
  if not public.is_admin() then
    raise exception 'Solo un administrador puede enviar correos' using errcode = '42501';
  end if;
  asunto := trim(coalesce(asunto, ''));
  cuerpo := trim(coalesce(cuerpo, ''));
  if asunto = '' or cuerpo = '' then
    raise exception 'Escribe el asunto y el mensaje' using errcode = '22023';
  end if;
  if char_length(asunto) > 150 then raise exception 'El asunto es demasiado largo (máximo 150 caracteres)' using errcode = '22023'; end if;
  if char_length(cuerpo) > 20000 then raise exception 'El mensaje es demasiado largo' using errcode = '22023'; end if;
  if coalesce(cardinality(destinatarios), 0) = 0 then
    raise exception 'Elige al menos una persona' using errcode = '22023';
  end if;
  if cardinality(destinatarios) > 5000 then
    raise exception 'Como mucho 5.000 personas por envío' using errcode = '22023';
  end if;

  insert into privado.correos_campanas (asunto, cuerpo, creado_por)
  values (asunto, cuerpo, auth.uid()) returning id into cid;

  insert into privado.correos_envios (campana_id, usuario_id, email, nombre)
  select distinct on (lower(p.email)) cid, p.id, lower(trim(p.email)), coalesce(nullif(trim(p.nombre), ''), '')
  from public.profiles p
  where p.id = any(destinatarios) and coalesce(p.email, '') like '%@%'
  order by lower(p.email), p.id;

  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'Ninguna de esas personas tiene un correo válido' using errcode = '22023';
  end if;
  return cid;
end $$;

revoke execute on function public.admin_correos_crear(text, text, uuid[]) from public, anon;
grant execute on function public.admin_correos_crear(text, text, uuid[]) to authenticated;
