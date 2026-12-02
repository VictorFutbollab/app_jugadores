-- ════════════════════════════════════════════════════════════════════════
-- Correos desde el panel de administración.
--
-- El admin escribe asunto y mensaje, elige a quién (todos, por tipo de cuenta
-- o persona a persona) y el servidor los envía en tandas de 20 por minuto
-- con Resend (función supabase/functions/jugadores-correos).
--
--   · Las tablas están en el esquema "privado": la API no las expone. Todo pasa
--     por funciones que comprueban is_admin() (cuenta admin + sesión con PIN).
--   · Solo service_role (la función de envío) puede tomar tandas y apuntar
--     resultados. Nunca la app.
--   · Las direcciones de correo se copian en el momento de crear el envío:
--     si alguien cambia de email después, no afecta a lo ya programado.
--
-- Cambio aditivo: no borra ni modifica datos existentes. Para deshacerlo:
-- supabase/rollback/20261201120000_correos.down.sql
-- ════════════════════════════════════════════════════════════════════════

create schema if not exists privado;
revoke all on schema privado from public;

create table privado.correos_campanas (
  id uuid primary key default gen_random_uuid(),
  asunto text not null check (char_length(asunto) between 1 and 150),
  cuerpo text not null check (char_length(cuerpo) between 1 and 20000),
  -- enviando: la función de envío la va procesando · pausado: no sale nada más
  -- terminado: no queda nada pendiente (puede tener errores) · cancelado: no se reanuda
  estado text not null default 'enviando' check (estado in ('enviando', 'pausado', 'terminado', 'cancelado')),
  creado_por uuid,
  creado_en timestamptz not null default now(),
  terminado_en timestamptz
);

create table privado.correos_envios (
  id bigint generated always as identity primary key,
  campana_id uuid not null references privado.correos_campanas(id) on delete cascade,
  usuario_id uuid,
  email text not null,
  nombre text not null default '',
  -- pendiente → en_curso (tomado por la función) → enviado | error
  estado text not null default 'pendiente' check (estado in ('pendiente', 'en_curso', 'enviado', 'error')),
  error text,
  intentos int not null default 0,
  tomado_en timestamptz,
  enviado_en timestamptz,
  unique (campana_id, email)
);
create index correos_envios_cola on privado.correos_envios (campana_id, estado);

-- ───────────── Tipo de cuenta de cada persona ─────────────
-- admin (rol del club) · anotador (tipo 'familia', registro como anotador o familia)
-- entrenador (tipo 'manager' o sin tipo: las cuentas antiguas de Jugadores eran de entrenadores).
-- tipos_cuenta es la tabla compartida con FutbolLab Informes; si no existiera, todos cuentan como entrenadores.
create function privado.correos_tipo(uid uuid, rol text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare t text;
begin
  if rol = 'admin' then return 'admin'; end if;
  begin
    execute 'select tipo from public.tipos_cuenta where usuario_id = $1' into t using uid;
  exception when undefined_table then t := null;
  end;
  return case when t = 'familia' then 'anotador' when t = 'admin' then 'admin' else 'entrenador' end;
end $$;

-- Cuenta bloqueada en Supabase Auth (Authentication → Users → Ban user).
create function privado.correos_bloqueada(uid uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
declare b boolean;
begin
  begin
    execute 'select coalesce(banned_until > now(), false) from auth.users where id = $1' into b using uid;
  exception when undefined_column then b := false;
  end;
  return coalesce(b, false);
end $$;

-- ───────────── Para el admin (con PIN) ─────────────

create function public.admin_correos_destinatarios()
returns table (id uuid, nombre text, email text, tipo text, bloqueada boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Solo un administrador puede ver los destinatarios' using errcode = '42501';
  end if;
  return query
    select p.id, coalesce(nullif(trim(p.nombre), ''), split_part(p.email, '@', 1)), p.email,
           privado.correos_tipo(p.id, p.role::text), privado.correos_bloqueada(p.id)
    from public.profiles p
    where coalesce(p.email, '') like '%@%'
    order by 2;
end $$;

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

create function public.admin_correos_estado() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Solo un administrador puede ver los envíos' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(x order by x.creado_en desc) from (
      select c.id, c.asunto, c.estado, c.creado_en, c.terminado_en,
             count(e.id)::int as total,
             count(e.id) filter (where e.estado = 'enviado')::int as enviados,
             count(e.id) filter (where e.estado in ('pendiente', 'en_curso'))::int as pendientes,
             count(e.id) filter (where e.estado = 'error')::int as errores
      from privado.correos_campanas c
      left join privado.correos_envios e on e.campana_id = c.id
      group by c.id
      order by c.creado_en desc
      limit 50
    ) x
  ), '[]'::jsonb);
end $$;

create function public.admin_correos_errores(campana uuid)
returns table (email text, nombre text, error text)
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_admin() then
    raise exception 'Solo un administrador puede ver los errores' using errcode = '42501';
  end if;
  return query
    select e.email, e.nombre, coalesce(e.error, 'Error desconocido')
    from privado.correos_envios e
    where e.campana_id = campana and e.estado = 'error'
    order by e.email;
end $$;

-- accion: pausar · reanudar · reintentar (vuelve a poner en cola los que dieron error) · cancelar
create function public.admin_correos_accion(campana uuid, accion text) returns void
language plpgsql security definer set search_path = '' as $$
declare actual text;
begin
  if not public.is_admin() then
    raise exception 'Solo un administrador puede cambiar un envío' using errcode = '42501';
  end if;
  select estado into actual from privado.correos_campanas where id = campana for update;
  if actual is null then raise exception 'Ese envío no existe' using errcode = 'P0002'; end if;

  if accion = 'pausar' then
    if actual <> 'enviando' then raise exception 'Solo se puede pausar un envío en curso' using errcode = '22023'; end if;
    update privado.correos_campanas set estado = 'pausado' where id = campana;
  elsif accion = 'reanudar' then
    if actual <> 'pausado' then raise exception 'Solo se puede reanudar un envío pausado' using errcode = '22023'; end if;
    update privado.correos_campanas set estado = 'enviando' where id = campana;
  elsif accion = 'reintentar' then
    if actual = 'cancelado' then raise exception 'Ese envío está cancelado' using errcode = '22023'; end if;
    update privado.correos_envios set estado = 'pendiente', error = null where campana_id = campana and estado = 'error';
    if not found then raise exception 'No hay errores que reintentar' using errcode = '22023'; end if;
    update privado.correos_campanas set estado = 'enviando', terminado_en = null where id = campana;
  elsif accion = 'cancelar' then
    if actual not in ('enviando', 'pausado') then raise exception 'Ese envío ya ha terminado' using errcode = '22023'; end if;
    delete from privado.correos_envios where campana_id = campana and estado = 'pendiente';
    update privado.correos_campanas set estado = 'cancelado', terminado_en = now() where id = campana;
  else
    raise exception 'Acción desconocida' using errcode = '22023';
  end if;
end $$;

-- ───────────── Para la función de envío (solo service_role) ─────────────

-- Cierra los envíos que ya no tienen nada en cola.
create function privado.correos_cerrar() returns void
language sql security definer set search_path = '' as $$
  update privado.correos_campanas c set estado = 'terminado', terminado_en = now()
  where c.estado = 'enviando'
    and not exists (select 1 from privado.correos_envios e where e.campana_id = c.id and e.estado in ('pendiente', 'en_curso'));
$$;

-- Toma la siguiente tanda. Los que llevan más de 10 minutos "en curso" (la función
-- se cortó a medias) se marcan como error en vez de reenviarse: así nadie recibe
-- dos veces el mismo correo, y el admin puede reintentarlos si quiere.
create function public.correos_tomar_tanda(n int default 20)
returns table (envio_id bigint, email text, nombre text, asunto text, cuerpo text)
language plpgsql security definer set search_path = '' as $$
begin
  update privado.correos_envios
     set estado = 'error', error = 'El envío se interrumpió y no se pudo confirmar. Reinténtalo.'
   where estado = 'en_curso' and tomado_en < now() - interval '10 minutes';
  perform privado.correos_cerrar();

  return query
    with tanda as (
      select e.id from privado.correos_envios e
      join privado.correos_campanas c on c.id = e.campana_id
      where e.estado = 'pendiente' and c.estado = 'enviando'
      order by c.creado_en, e.id
      limit greatest(1, least(coalesce(n, 20), 100))
      for update of e skip locked
    )
    update privado.correos_envios e
       set estado = 'en_curso', tomado_en = now(), intentos = e.intentos + 1
      from tanda, privado.correos_campanas c
     where e.id = tanda.id and c.id = e.campana_id
    returning e.id, e.email, e.nombre, c.asunto, c.cuerpo;
end $$;

create function public.correos_resultado(envio bigint, ok boolean, motivo text default null) returns void
language plpgsql security definer set search_path = '' as $$
begin
  update privado.correos_envios
     set estado = case when ok then 'enviado' else 'error' end,
         error = case when ok then null else left(coalesce(motivo, 'Error desconocido'), 500) end,
         enviado_en = case when ok then now() else null end
   where id = envio and estado = 'en_curso';
  perform privado.correos_cerrar();
end $$;

-- ───────────── Permisos ─────────────
revoke all on all tables in schema privado from public, anon, authenticated;
revoke execute on function
  privado.correos_tipo(uuid, text), privado.correos_bloqueada(uuid), privado.correos_cerrar(),
  public.admin_correos_destinatarios(), public.admin_correos_crear(text, text, uuid[]), public.admin_correos_estado(),
  public.admin_correos_errores(uuid), public.admin_correos_accion(uuid, text),
  public.correos_tomar_tanda(int), public.correos_resultado(bigint, boolean, text)
  from public, anon;
grant execute on function
  public.admin_correos_destinatarios(), public.admin_correos_crear(text, text, uuid[]), public.admin_correos_estado(),
  public.admin_correos_errores(uuid), public.admin_correos_accion(uuid, text)
  to authenticated;
revoke execute on function public.correos_tomar_tanda(int), public.correos_resultado(bigint, boolean, text) from authenticated;
grant execute on function public.correos_tomar_tanda(int), public.correos_resultado(bigint, boolean, text) to service_role;
