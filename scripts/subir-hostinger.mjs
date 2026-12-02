#!/usr/bin/env node
/**
 * Sube dist/ a Hostinger por FTP (con TLS si el servidor lo admite).
 * Datos en .env.hostinger (git lo ignora; NUNCA en el código):
 *   FTP_HOST=     hPanel → Archivos → Cuentas FTP → IP de FTP (o ftp.tudominio.com)
 *   FTP_USER=     usuario FTP (p. ej. u123456789)
 *   FTP_PASSWORD= contraseña FTP
 *   FTP_DIR=      carpeta de la web vista desde la cuenta FTP (vacío = la raíz de la cuenta)
 *
 *   npm run build && node scripts/subir-hostinger.mjs
 * Sube primero los archivos nuevos y al final index.html, para que la web no
 * quede a medias. No borra nada del servidor. La contraseña no se imprime.
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const raiz = fileURLToPath(new URL('..', import.meta.url))
const archivo = join(raiz, '.env.hostinger')
if (!existsSync(archivo)) {
  console.log('✘ Falta .env.hostinger en la carpeta del proyecto (FTP_HOST, FTP_USER, FTP_PASSWORD, FTP_DIR).')
  process.exit(1)
}
const env = Object.fromEntries(
  readFileSync(archivo, 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\s*FTP_[A-Z]+\s*=/.test(l))
    .map((l) => {
      const i = l.indexOf('=')
      return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"(.*)"$/, '$1')]
    }),
)
const host = (env.FTP_HOST ?? '').replace(/^ftps?:\/\//, '').replace(/\/+$/, '')
// Carpeta de la web vista desde la cuenta FTP. Vacío = la raíz de la cuenta
// (una cuenta FTP creada sobre public_html ya empieza dentro de ella).
const dir = (env.FTP_DIR ?? '').replace(/^\/+|\/+$/g, '')
// Con una IP (dominios temporales *.hostingersite.com) el certificado TLS del
// servidor es *.hstgr.io: se conecta a la IP con ese nombre para poder verificarlo.
const esIp = /^\d{1,3}(\.\d{1,3}){3}$/.test(host)
const nombre = esIp ? env.FTP_TLS_NOMBRE || 'ftp.hstgr.io' : host
const resolver = esIp ? ['--resolve', `${nombre}:21:${host}`] : []
if (!host || !env.FTP_USER || !env.FTP_PASSWORD) {
  console.log('✘ Rellena FTP_HOST, FTP_USER y FTP_PASSWORD en .env.hostinger.')
  process.exit(1)
}

const dist = join(raiz, 'dist')
if (!existsSync(join(dist, 'index.html'))) {
  console.log('✘ No hay dist/: ejecuta antes npm run build.')
  process.exit(1)
}
const todos = []
const recorrer = (d) => {
  for (const n of readdirSync(d)) {
    const p = join(d, n)
    if (statSync(p).isDirectory()) recorrer(p)
    else todos.push(relative(dist, p).split('\\').join('/'))
  }
}
recorrer(dist)
// index.html al final; el resto (assets con hash) antes.
const orden = [...todos.filter((f) => f !== 'index.html'), 'index.html']

// Usuario y contraseña por stdin (-K -): no aparecen en la lista de procesos.
const credenciales = `user = "${env.FTP_USER.replace(/(["\\])/g, '\\$1')}:${env.FTP_PASSWORD.replace(/(["\\])/g, '\\$1')}"\n`
const subir = (f) =>
  spawnSync('curl', ['-sS', '--ssl-reqd', ...resolver, '--ftp-create-dirs', '--connect-timeout', '20', '-K', '-', '-T', join(dist, f), `ftp://${nombre}/${dir ? dir + '/' : ''}${f}`], { input: credenciales, encoding: 'utf8' })

console.log(`Subiendo ${orden.length} archivos a ${host}/${dir} (FTP con TLS) …`)
let errores = 0
for (const [i, f] of orden.entries()) {
  const r = subir(f)
  if (r.status !== 0) {
    errores++
    const msg = (r.stderr || '').trim().split('\n').pop()
    console.log(`  ✘ ${f}: ${msg}`)
    if (i === 0) {
      console.log('  (falla el primero: revisa host, usuario y contraseña FTP)')
      process.exit(1)
    }
  }
}
console.log(errores ? `✘ Terminado con ${errores} errores.` : `✔ Subidos ${orden.length} archivos.`)
process.exit(errores ? 1 : 0)
