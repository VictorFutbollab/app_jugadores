-- Deshace supabase/migrations/20261201120000_correos.sql
-- OJO: borra el historial de correos enviados desde el panel.
drop function if exists public.correos_resultado(bigint, boolean, text);
drop function if exists public.correos_tomar_tanda(int);
drop function if exists public.admin_correos_accion(uuid, text);
drop function if exists public.admin_correos_errores(uuid);
drop function if exists public.admin_correos_estado();
drop function if exists public.admin_correos_crear(text, text, uuid[]);
drop function if exists public.admin_correos_destinatarios();
drop function if exists privado.correos_cerrar();
drop function if exists privado.correos_bloqueada(uuid);
drop function if exists privado.correos_tipo(uuid, text);
drop table if exists privado.correos_envios;
drop table if exists privado.correos_campanas;
