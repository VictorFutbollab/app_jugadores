/**
 * Configuración y errores del SMTP de Hostinger.
 * Sin dependencias ni Deno: lo usan la función de envío y las pruebas (vitest).
 *
 * Variables (Supabase → Edge Functions → Secrets; NUNCA en el código ni en VITE_*):
 *   SMTP_HOST       smtp.hostinger.com
 *   SMTP_PORT       465 (SSL). 587 + STARTTLS también vale fuera de Supabase,
 *                   pero las Edge Functions de Supabase bloquean el 587 y el 25.
 *   SMTP_SECURE     true con 465 · false con 587
 *   SMTP_USER       dirección completa del buzón de Hostinger
 *   SMTP_PASSWORD   contraseña del BUZÓN (no la de la cuenta de Hostinger)
 *   MAIL_FROM       p. ej. "FutbolLab Jugadores <jugadores@tudominio.com>" (el mismo buzón)
 *   SMTP_LIMITE_DIA (opcional) máximo de correos en 24 h; por defecto 300
 */

export interface ConfigSmtp {
  host: string
  port: number
  secure: boolean
  user: string
  password: string
  from: string
  limiteDia: number
}

export type TipoErrorSmtp = 'configuracion' | 'conexion' | 'autenticacion' | 'destinatario' | 'rechazo'

export interface ErrorSmtp {
  tipo: TipoErrorSmtp
  /** true si afecta a todo el envío (no tiene sentido seguir probando con los demás destinatarios). */
  global: boolean
  /** Texto para el admin. Nunca lleva la contraseña. */
  mensaje: string
}

export const LIMITE_DIA_POR_DEFECTO = 300

const EMAIL = /^[^\s@<>(),;:"]+@[^\s@<>(),;:"]+\.[a-z]{2,}$/i

/** Dirección de correo razonable (la misma regla que usa la base de datos). */
export function emailValido(s: string): boolean {
  const t = s.trim()
  return t.length <= 254 && EMAIL.test(t)
}

/** "Nombre <a@b.com>" o "a@b.com" → "a@b.com" */
export function direccionDe(from: string): string {
  const m = from.match(/<([^>]+)>/)
  return (m ? m[1] : from).trim()
}

/** Lee y valida la configuración. Si falta algo, dice qué (sin enseñar ningún valor). */
export function leerConfigSmtp(env: (k: string) => string | undefined): { ok: true; config: ConfigSmtp } | { ok: false; error: ErrorSmtp } {
  const v = (k: string) => (env(k) ?? '').trim()
  const faltan = ['SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASSWORD', 'MAIL_FROM'].filter((k) => !v(k))
  if (faltan.length) return { ok: false, error: { tipo: 'configuracion', global: true, mensaje: `Falta configurar en el servidor: ${faltan.join(', ')}` } }

  const port = Number(v('SMTP_PORT'))
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: { tipo: 'configuracion', global: true, mensaje: 'SMTP_PORT no es un puerto válido (usa 465)' } }
  const s = v('SMTP_SECURE').toLowerCase()
  const secure = s ? s === 'true' || s === '1' : port === 465
  if (!emailValido(v('SMTP_USER'))) return { ok: false, error: { tipo: 'configuracion', global: true, mensaje: 'SMTP_USER debe ser la dirección completa del buzón' } }
  if (!emailValido(direccionDe(v('MAIL_FROM')))) return { ok: false, error: { tipo: 'configuracion', global: true, mensaje: 'MAIL_FROM no tiene una dirección válida' } }
  const lim = Number(v('SMTP_LIMITE_DIA') || LIMITE_DIA_POR_DEFECTO)
  const limiteDia = Number.isInteger(lim) && lim > 0 ? lim : LIMITE_DIA_POR_DEFECTO

  return { ok: true, config: { host: v('SMTP_HOST'), port, secure, user: v('SMTP_USER'), password: v('SMTP_PASSWORD'), from: v('MAIL_FROM'), limiteDia } }
}

const CONEXION = new Set(['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ECONNREFUSED', 'ECONNRESET', 'ETLS', 'EPROTOCOL', 'ENOTFOUND', 'EHOSTUNREACH'])

/** Quita del detalle cualquier cosa que no deba verse (por si acaso) y lo acorta. */
function limpiar(detalle: string, secretos: string[]): string {
  let d = detalle.replace(/\s+/g, ' ').trim()
  for (const s of secretos) if (s) d = d.split(s).join('***')
  return d.slice(0, 300)
}

/**
 * Traduce un error de Nodemailer a algo que el admin entienda.
 * `secretos`: valores que jamás deben aparecer en el texto (la contraseña).
 */
export function clasificarErrorSmtp(e: unknown, secretos: string[] = []): ErrorSmtp {
  const x = (e ?? {}) as { code?: string; responseCode?: number; command?: string; message?: string; response?: string }
  const code = String(x.code ?? '').toUpperCase()
  const rc = Number(x.responseCode ?? 0)
  const cmd = String(x.command ?? '').toUpperCase()
  const detalle = limpiar(x.response || x.message || 'sin detalle', secretos)

  if (code === 'EAUTH' || cmd.startsWith('AUTH') || rc === 535 || rc === 534 || rc === 530)
    return { tipo: 'autenticacion', global: true, mensaje: `Autenticación SMTP fallida: revisa SMTP_USER y la contraseña del buzón (${detalle})` }
  if (CONEXION.has(code) || cmd === 'CONN' || rc === 421)
    return { tipo: 'conexion', global: true, mensaje: `No se pudo conectar con el servidor SMTP (${detalle})` }
  if (cmd.startsWith('MAIL FROM'))
    return { tipo: 'configuracion', global: true, mensaje: `El servidor no acepta el remitente: MAIL_FROM debe ser el mismo buzón que SMTP_USER (${detalle})` }
  if (code === 'EENVELOPE' || (cmd.startsWith('RCPT') && rc >= 500))
    return { tipo: 'destinatario', global: false, mensaje: `El servidor rechazó la dirección del destinatario (${detalle})` }
  return { tipo: 'rechazo', global: false, mensaje: `El servidor SMTP rechazó el mensaje${rc ? ` (${rc})` : ''}: ${detalle}` }
}
