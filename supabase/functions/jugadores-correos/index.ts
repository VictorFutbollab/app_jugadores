/**
 * Envío de los correos del panel de admin (Supabase Edge Function, Deno),
 * por SMTP con el buzón de Hostinger (Nodemailer, puerto 465 SSL).
 *
 * Cada llamada manda UNA tanda de como mucho 20 correos:
 *   · el cron de Supabase la llama cada minuto (supabase/correos_cron.sql), así
 *     el envío sigue aunque el admin cierre la página;
 *   · la app la llama justo al crear, reanudar o reintentar, para que la
 *     primera tanda salga en el momento.
 * Con { "accion": "comprobar" } solo prueba la conexión y la autenticación SMTP
 * (no envía nada).
 *
 * Quién puede llamarla: el cron (cabecera x-correos-secreto) o un admin que
 * haya entrado con el PIN (su sesión pasa is_admin() en la base de datos).
 *
 * Secretos (Supabase → Edge Functions → Secrets): ver smtp.ts, más
 *   CORREOS_SECRETO     texto largo aleatorio; el mismo que usa el cron
 *   CORREOS_RESPONDER_A (opcional) dirección a la que llegan las respuestas
 * SUPABASE_URL, SUPABASE_ANON_KEY y SUPABASE_SERVICE_ROLE_KEY los pone Supabase.
 */
import { createClient } from 'npm:@supabase/supabase-js@2'
import nodemailer from 'npm:nodemailer@6.9.16'
import { htmlCorreo, personalizar, textoCorreo } from './plantilla.ts'
import { clasificarErrorSmtp, leerConfigSmtp, type ConfigSmtp, type ErrorSmtp } from './smtp.ts'

const TANDA = 20
const PAUSA_MS = 600 // un poco de aire entre correos para no parecer spam

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-correos-secreto',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const json = (cuerpo: unknown, status = 200) => new Response(JSON.stringify(cuerpo), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))
const env = (k: string) => Deno.env.get(k) ?? ''

/** Comparación en tiempo constante (no da pistas del secreto por lo que tarda). */
function iguales(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}

async function autorizado(req: Request): Promise<boolean> {
  if (iguales(req.headers.get('x-correos-secreto') ?? '', env('CORREOS_SECRETO'))) return true
  const auth = req.headers.get('Authorization') ?? ''
  if (!auth.startsWith('Bearer ')) return false
  const comoUsuario = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { global: { headers: { Authorization: auth } }, auth: { persistSession: false } })
  const r = await comoUsuario.rpc('is_admin')
  return !r.error && r.data === true
}

function transporte(c: ConfigSmtp) {
  return nodemailer.createTransport({
    host: c.host,
    port: c.port,
    secure: c.secure, // 465 → SSL desde el principio
    requireTLS: !c.secure, // 587 → STARTTLS obligatorio
    auth: { user: c.user, pass: c.password },
    pool: true,
    maxConnections: 1,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  })
}

/** Error para el admin y para el registro de la función (nunca con la contraseña). */
function fallo(e: unknown, c: ConfigSmtp, donde: string): ErrorSmtp {
  const r = clasificarErrorSmtp(e, [c.password])
  const x = e as { code?: string; responseCode?: number; command?: string }
  console.error(`[correos] ${donde}: ${r.tipo}`, { code: x?.code, responseCode: x?.responseCode, command: x?.command })
  return r
}

type Envio = { envio_id: number; email: string; nombre: string; asunto: string; cuerpo: string }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Método no permitido' }, 405)
  if (!(await autorizado(req))) return json({ error: 'No autorizado' }, 401)

  const body = (await req.json().catch(() => ({}))) as { accion?: string }
  const leida = leerConfigSmtp(env)
  if (!leida.ok) {
    console.error('[correos] configuración incompleta')
    return json({ ok: false, tipo: leida.error.tipo, error: leida.error.mensaje }, 502)
  }
  const c = leida.config
  const smtp = transporte(c)

  try {
    // 1) Conexión + autenticación (verify hace las dos cosas sin mandar nada).
    try {
      await smtp.verify()
    } catch (e) {
      const r = fallo(e, c, 'verify')
      return json({ ok: false, tipo: r.tipo, error: r.mensaje, conexion: r.tipo !== 'conexion', autenticacion: false }, 502)
    }
    if (body.accion === 'comprobar') return json({ ok: true, conexion: true, autenticacion: true, servidor: `${c.host}:${c.port}` })

    // 2) Límite diario (los correos que no caben siguen en cola para mañana).
    const servidor = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } })
    const hoy = await servidor.rpc('correos_enviados_24h')
    if (hoy.error) return json({ ok: false, error: 'No se pudo leer la cola de correos' }, 500)
    const caben = Math.min(TANDA, c.limiteDia - Number(hoy.data ?? 0))
    if (caben <= 0) return json({ ok: true, enviados: 0, errores: 0, limite: true })

    const tanda = await servidor.rpc('correos_tomar_tanda', { n: caben })
    if (tanda.error) return json({ ok: false, error: 'No se pudo leer la cola de correos' }, 500)

    // 3) Envío. Si se cae la conexión o la autenticación a mitad, el resto de la
    //    tanda se marca con ese mismo error (se puede reintentar desde el panel).
    let enviados = 0
    let errores = 0
    let global: ErrorSmtp | null = null
    for (const [i, e] of ((tanda.data ?? []) as Envio[]).entries()) {
      let motivo: string | null = global?.mensaje ?? null
      if (!global) {
        if (i > 0) await esperar(PAUSA_MS)
        const asunto = personalizar(e.asunto, e.nombre)
        try {
          const info = await smtp.sendMail({
            from: c.from,
            to: e.email,
            replyTo: env('CORREOS_RESPONDER_A') || undefined,
            subject: asunto,
            html: htmlCorreo(asunto, e.cuerpo, e.nombre),
            text: textoCorreo(e.cuerpo, e.nombre),
          })
          // Aceptado por el SMTP solo si el destinatario no aparece como rechazado.
          if (info.rejected?.length) motivo = clasificarErrorSmtp({ code: 'EENVELOPE', response: info.response }, [c.password]).mensaje
        } catch (err) {
          const r = fallo(err, c, `envío ${e.envio_id}`)
          motivo = r.mensaje
          if (r.global) global = r
        }
      }
      if (motivo) errores++
      else enviados++
      const marca = await servidor.rpc('correos_resultado', { envio: e.envio_id, ok: !motivo, motivo })
      if (marca.error) console.error('[correos] no se pudo apuntar el resultado', e.envio_id)
    }
    return json({ ok: !global, enviados, errores, ...(global ? { tipo: global.tipo, error: global.mensaje } : {}) })
  } finally {
    smtp.close()
  }
})
