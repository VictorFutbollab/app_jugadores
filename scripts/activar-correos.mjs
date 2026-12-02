#!/usr/bin/env node
/**
 * Activa el envío real de correos del panel en Supabase, de una vez:
 *   1. aplica la migración 20261202120000_correos_smtp.sql (si falta)
 *   2. pone los secretos SMTP de la función
 *   3. despliega la función jugadores-correos
 *   4. programa el cron de cada minuto (pg_cron + pg_net)
 *   5. comprueba conexión y autenticación SMTP desde el servidor
 *
 * Necesita (archivos que git ignora; nada se imprime):
 *   .env.supabase                                SUPABASE_ACCESS_TOKEN=sbp_…  (supabase.com → Account → Access Tokens)
 *   supabase/functions/jugadores-correos/.env    SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASSWORD, MAIL_FROM
 * Sin datos SMTP hace los pasos 1, 3 y 4 y avisa de lo que falta.
 *
 *   node scripts/activar-correos.mjs
 */
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const REF = 'njgcsobupzuvseyemhmx'
const raiz = fileURLToPath(new URL('..', import.meta.url))
const leer = (rel) =>
  existsSync(raiz + rel)
    ? Object.fromEntries(
        readFileSync(raiz + rel, 'utf8')
          .split(/\r?\n/)
          .filter((l) => /^\s*[A-Z_]+\s*=/.test(l))
          .map((l) => {
            const i = l.indexOf('=')
            return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"(.*)"$/, '$1')]
          }),
      )
    : {}
const ok = (t) => console.log(`  ✔ ${t}`)
const aviso = (t) => console.log(`  ⚠ ${t}`)
const fin = (t) => {
  console.log(`  ✘ ${t}`)
  process.exit(1)
}

const token = process.env.SUPABASE_ACCESS_TOKEN || leer('.env.supabase').SUPABASE_ACCESS_TOKEN
if (!token) fin('Falta SUPABASE_ACCESS_TOKEN en .env.supabase')
const ENV_FN = 'supabase/functions/jugadores-correos/.env'
const fn = leer(ENV_FN)

const api = async (metodo, ruta, cuerpo) => {
  const r = await fetch(`https://api.supabase.com/v1/projects/${REF}${ruta}`, {
    method: metodo,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: cuerpo === undefined ? undefined : JSON.stringify(cuerpo),
  })
  const texto = await r.text()
  if (!r.ok) throw new Error(`${r.status} ${texto.slice(0, 300)}`)
  return texto ? JSON.parse(texto) : null
}
const sql = (query) => api('POST', '/database/query', { query })

console.log('Activando el envío de correos en Supabase…')

// 0) Token válido
try {
  await api('GET', '')
  ok('Token de Supabase válido')
} catch (e) {
  fin(`El token de Supabase no vale (${e.message.slice(0, 80)}). Crea uno nuevo en supabase.com → Account → Access Tokens.`)
}

// 1) Migración
const hay = await sql(`select count(*)::int as n from pg_proc where proname = 'correos_enviados_24h'`)
if (hay[0].n > 0) ok('Base de datos: la migración SMTP ya estaba aplicada')
else {
  await sql(readFileSync(raiz + 'supabase/migrations/20261202120000_correos_smtp.sql', 'utf8'))
  ok('Base de datos: migración 20261202120000_correos_smtp aplicada')
}

// 2) Secretos (el CORREOS_SECRETO se genera una vez y se guarda en el .env local)
let secreto = fn.CORREOS_SECRETO
if (!secreto) {
  secreto = randomBytes(32).toString('hex')
  appendFileSync(raiz + ENV_FN, `\nCORREOS_SECRETO=${secreto}\n`)
}
const claves = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_SECURE', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM', 'SMTP_LIMITE_DIA', 'CORREOS_RESPONDER_A']
const secretos = [{ name: 'CORREOS_SECRETO', value: secreto }, ...claves.filter((k) => fn[k]).map((k) => ({ name: k, value: fn[k] }))]
await api('POST', '/secrets', secretos)
const faltan = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'].filter((k) => !fn[k])
ok(`Secretos de la función guardados (${secretos.map((s) => s.name).join(', ')})`)
if (faltan.length) aviso(`Faltan datos del buzón en ${ENV_FN}: ${faltan.join(', ')}`)

// 3) Despliegue de la función (el CLI usa el mismo token; se empaqueta en Supabase, sin Docker)
const d = spawnSync('npx', ['-y', 'supabase@latest', 'functions', 'deploy', 'jugadores-correos', '--no-verify-jwt', '--use-api', '--remote=' + REF, '--yes'], {
  cwd: raiz,
  env: { ...process.env, SUPABASE_ACCESS_TOKEN: token },
  encoding: 'utf8',
  shell: process.platform === 'win32',
})
if (d.status !== 0) fin(`No se pudo desplegar la función: ${(d.stderr || d.stdout || '').trim().split('\n').slice(-3).join(' ')}`)
ok('Función jugadores-correos desplegada')

// 4) Cron de cada minuto
await sql(`create extension if not exists pg_cron; create extension if not exists pg_net;`)
const url = `https://${REF}.supabase.co/functions/v1/jugadores-correos`
const lit = (s) => `'${String(s).replace(/'/g, "''")}'`
await sql(`
  delete from vault.secrets where name in ('correos_url', 'correos_secreto');
  select vault.create_secret(${lit(url)}, 'correos_url');
  select vault.create_secret(${lit(secreto)}, 'correos_secreto');
  select cron.unschedule(jobid) from cron.job where jobname = 'jugadores-correos';
`)
const cron = readFileSync(raiz + 'supabase/correos_cron.sql', 'utf8')
const desde = cron.indexOf('select cron.schedule(')
const programar = cron.slice(desde, cron.indexOf('\n);', desde) + 3)
await sql(programar)
ok('Cron de cada minuto programado')

// 5) Comprobación real desde el servidor
const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-correos-secreto': secreto }, body: JSON.stringify({ accion: 'comprobar' }) })
const res = await r.json().catch(() => ({}))
if (res.ok) ok(`SMTP: conexión y autenticación correctas con ${res.servidor}. El panel ya envía de verdad.`)
else aviso(`SMTP todavía no funciona: ${res.error ?? `HTTP ${r.status}`}`)
