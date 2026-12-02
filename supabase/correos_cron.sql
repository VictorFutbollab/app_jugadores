-- ════════════════════════════════════════════════════════════════════════
-- Cron de los correos: llama cada minuto a la función jugadores-correos para
-- que mande la siguiente tanda de 20, aunque nadie tenga el panel abierto.
--
-- NO es una migración (lleva secretos). Se ejecuta UNA vez en el SQL Editor
-- de Supabase, después de desplegar la función y de poner sus secretos.
--
-- Antes: Database → Extensions → activa pg_cron y pg_net.
-- Sustituye los dos valores <...> (mismo CORREOS_SECRETO que en la función).
-- ════════════════════════════════════════════════════════════════════════

select vault.create_secret('https://<TU-PROYECTO>.supabase.co/functions/v1/jugadores-correos', 'correos_url');
select vault.create_secret('<EL-MISMO-CORREOS_SECRETO>', 'correos_secreto');

select cron.schedule(
  'jugadores-correos',
  '* * * * *',
  $$
  select net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'correos_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-correos-secreto', (select decrypted_secret from vault.decrypted_secrets where name = 'correos_secreto')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 55000
  )
  -- Solo si hay algo en cola: así el cron no despierta la función para nada.
  where exists (
    select 1 from privado.correos_envios e
    join privado.correos_campanas c on c.id = e.campana_id
    where c.estado = 'enviando' and e.estado in ('pendiente', 'en_curso')
  );
  $$
);

-- Para quitarlo: select cron.unschedule('jugadores-correos');
