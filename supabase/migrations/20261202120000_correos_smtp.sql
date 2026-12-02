-- ════════════════════════════════════════════════════════════════════════
-- Correos por SMTP de Hostinger: dos añadidos a 20261201120000_correos.sql
--
--   1. admin_correos_crear acepta también direcciones escritas a mano
--      (parámetro "direcciones", máximo 50 por envío, validadas aquí).
--   2. correos_enviados_24h(): cuántos correos aceptó el SMTP en las últimas
--      24 h, para que la función de envío respete el límite diario del buzón.
--
-- No borra ni modifica datos. Para deshacerlo:
-- supabase/rollback/20261202120000_correos_smtp.down.sql
-- ════════════════════════════════════════════════════════════════════════

drop function if exists public.admin_correos_crear(text, text, uuid[]);

create function public.admin_correos_crear(asunto text, cuerpo text, destinatarios uuid[] default '{}', direcciones text[] default '{}') returns uuid
language plpgsql security definer set search_path = '' as $$
declare cid uuid; n int; mala text;
begin
  if not public.is_admin() then
    raise exception 'Solo un administrador puede enviar correos' using errcode = '42501';
  end if;
  asunto := trim(coalesce(asunto, ''));
  cuerpo := trim(coalesce(cuerpo, ''));
  destinatarios := coalesce(destinatarios, '{}');
  direcciones := coalesce(direcciones, '{}');
  if asunto = '' or cuerpo = '' then
    raise exception 'Escribe el asunto y el mensaje' using errcode = '22023';
  end if;
  if char_length(asunto) > 150 then raise exception 'El asunto es demasiado largo (máximo 150 caracteres)' using errcode = '22023'; end if;
  if char_length(cuerpo) > 20000 then raise exception 'El mensaje es demasiado largo' using errcode = '22023'; end if;
  if cardinality(destinatarios) + cardinality(direcciones) = 0 then
    raise exception 'Elige al menos una persona o escribe una dirección' using errcode = '22023';
  end if;
  if cardinality(destinatarios) > 5000 then
    raise exception 'Como mucho 5.000 personas por envío' using errcode = '22023';
  end if;
  if cardinality(direcciones) > 50 then
    raise exception 'Como mucho 50 direcciones escritas a mano por envío' using errcode = '22023';
  end if;
  select d into mala from unnest(direcciones) d
  where char_length(trim(d)) > 254 or trim(d) !~* '^[^[:space:]@<>(),;:"]+@[^[:space:]@<>(),;:"]+\.[a-z]{2,}$'
  limit 1;
  if mala is not null then
    raise exception 'La dirección «%» no es válida', left(mala, 80) using errcode = '22023';
  end if;

  insert into privado.correos_campanas (asunto, cuerpo, creado_por)
  values (asunto, cuerpo, auth.uid()) returning id into cid;

  -- Una sola vez por dirección: si alguien está en la lista y además se escribe
  -- a mano, recibe un único correo (con su nombre si tiene cuenta).
  insert into privado.correos_envios (campana_id, usuario_id, email, nombre)
  select distinct on (x.email) cid, x.uid, x.email, x.nombre
  from (
    select p.id as uid, lower(trim(p.email)) as email, coalesce(nullif(trim(p.nombre), ''), '') as nombre, 0 as orden
    from public.profiles p
    where p.id = any(destinatarios) and coalesce(p.email, '') like '%@%'
    union all
    select q.id, lower(trim(d)), coalesce(nullif(trim(q.nombre), ''), ''), 1
    from unnest(direcciones) d
    left join lateral (
      select p.id, p.nombre from public.profiles p where lower(p.email) = lower(trim(d)) order by p.id limit 1
    ) q on true
  ) x
  order by x.email, x.orden, x.uid;

  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'Ninguna de esas personas tiene un correo válido' using errcode = '22023';
  end if;
  return cid;
end $$;

create function public.correos_enviados_24h() returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from privado.correos_envios
  where estado = 'enviado' and enviado_en > now() - interval '24 hours';
$$;

revoke execute on function public.admin_correos_crear(text, text, uuid[], text[]), public.correos_enviados_24h() from public, anon;
grant execute on function public.admin_correos_crear(text, text, uuid[], text[]) to authenticated;
revoke execute on function public.correos_enviados_24h() from authenticated;
grant execute on function public.correos_enviados_24h() to service_role;
