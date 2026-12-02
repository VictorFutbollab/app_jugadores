#!/usr/bin/env node
/**
 * Prueba el SMTP de Hostinger desde tu ordenador, paso a paso, sin dependencias:
 *   1. conexión SSL con el servidor   2. autenticación del buzón
 *   3. (solo con --enviar) mensaje ACEPTADO por el servidor SMTP
 * "Aceptado" no significa "entregado": eso solo se ve en el buzón de destino.
 *
 * Lee SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASSWORD y MAIL_FROM del entorno o
 * de supabase/functions/jugadores-correos/.env (no se sube a git). No imprime la contraseña.
 *
 *   node scripts/probar-smtp.mjs                          → solo pasos 1 y 2
 *   node scripts/probar-smtp.mjs --enviar destino@x.com   → además envía el correo de prueba
 */
import { existsSync, readFileSync } from 'node:fs'
import tls from 'node:tls'

const ARCHIVO = new URL('../supabase/functions/jugadores-correos/.env', import.meta.url)
const deArchivo = existsSync(ARCHIVO)
  ? Object.fromEntries(
      readFileSync(ARCHIVO, 'utf8')
        .split(/\r?\n/)
        .filter((l) => /^\s*[A-Z_]+\s*=/.test(l))
        .map((l) => {
          const i = l.indexOf('=')
          return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"(.*)"$/, '$1')]
        }),
    )
  : {}
const v = (k) => (process.env[k] ?? deArchivo[k] ?? '').trim()

const host = v('SMTP_HOST') || 'smtp.hostinger.com'
const port = Number(v('SMTP_PORT') || 465)
const user = v('SMTP_USER')
const pass = v('SMTP_PASSWORD')
const from = v('MAIL_FROM') || user
const i = process.argv.indexOf('--enviar')
const destino = i > 0 ? process.argv[i + 1] : null

const ok = (t) => console.log(`  ✔ ${t}`)
const mal = (t) => {
  console.log(`  ✘ ${t}`)
  process.exit(1)
}
if (port !== 465) mal('Este script usa SSL directo: pon SMTP_PORT=465 (las Edge Functions de Supabase bloquean el 587).')
if (!user || !pass) mal('Faltan SMTP_USER o SMTP_PASSWORD (entorno o supabase/functions/jugadores-correos/.env).')
if (i > 0 && !/^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i.test(destino ?? '')) mal('Después de --enviar pon una dirección válida.')

console.log(`Probando ${host}:${port} con el buzón ${user}`)

const s = tls.connect({ host, port, servername: host, timeout: 15000 })
let buf = ''
const esperas = []
s.setEncoding('utf8')
s.on('data', (d) => {
  buf += d
  // Una respuesta termina en una línea "NNN texto" (sin guion tras el código).
  const m = buf.match(/(^|\r\n)(\d{3}) [^\r\n]*\r\n$/)
  if (m && esperas.length) {
    const r = buf
    buf = ''
    esperas.shift()({ code: Number(m[2]), text: r.trim() })
  }
})
s.on('timeout', () => mal('Conexión: el servidor no responde (tiempo agotado).'))
s.on('error', (e) => mal(`Conexión: ${e.code ?? e.message}`))
const leer = () => new Promise((r) => esperas.push(r))
const cmd = (c) => {
  s.write(c + '\r\n')
  return leer()
}

let r = await leer()
if (r.code !== 220) mal(`Conexión: saludo inesperado (${r.text})`)
ok(`Conexión SMTP establecida (SSL, certificado ${s.authorized ? 'válido' : 'NO válido'})`)
r = await cmd('EHLO probar-smtp.local')
if (r.code !== 250) mal(`EHLO rechazado (${r.text})`)
r = await cmd('AUTH PLAIN ' + Buffer.from(`\0${user}\0${pass}`).toString('base64'))
if (r.code !== 235) mal(`Autenticación fallida (${r.code}): revisa el usuario y la contraseña del BUZÓN.`)
ok('Autenticación correcta')

if (destino) {
  const dir = (from.match(/<([^>]+)>/)?.[1] ?? from).trim()
  r = await cmd(`MAIL FROM:<${dir}>`)
  if (r.code !== 250) mal(`Remitente rechazado (${r.text}): MAIL_FROM debe ser el mismo buzón.`)
  r = await cmd(`RCPT TO:<${destino}>`)
  if (r.code !== 250 && r.code !== 251) mal(`Destinatario rechazado (${r.text})`)
  r = await cmd('DATA')
  if (r.code !== 354) mal(`DATA rechazado (${r.text})`)
  const b64 = (t) => `=?UTF-8?B?${Buffer.from(t).toString('base64')}?=`
  const cuerpo = 'Hola,\r\n\r\nEste es un correo de prueba enviado desde el panel de administración de nuestra página web para comprobar la correcta integración del servicio SMTP de Hostinger.\r\n\r\nUn saludo.\r\n'
  const msg = [
    `From: ${from.includes('<') ? from.replace(/^([^<]*)</, (_, n) => `${n.trim() ? b64(n.trim()) + ' ' : ''}<`) : from}`,
    `To: <${destino}>`,
    `Subject: ${b64('Prueba de funcionamiento del sistema de correo')}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${Date.now()}.${Math.random().toString(36).slice(2)}@${dir.split('@')[1]}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(cuerpo).toString('base64').replace(/.{76}/g, '$&\r\n'),
    '.',
  ].join('\r\n')
  r = await cmd(msg)
  if (r.code !== 250) mal(`El servidor no aceptó el mensaje (${r.text})`)
  ok(`Mensaje ACEPTADO por el servidor SMTP (${r.text}). Comprueba en ${destino} si ha llegado (y la carpeta de spam).`)
}
await cmd('QUIT').catch(() => {})
s.end()
