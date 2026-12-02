/**
 * Acceso a los datos en Supabase.
 *
 * Esta capa NO decide permisos: cada consulta va con el token del usuario y la
 * base de datos aplica las políticas RLS (supabase/migrations). Si el usuario no
 * puede ver o tocar algo, el servidor devuelve 0 filas o un error, aunque alguien
 * manipule este código desde el navegador.
 */
import { MODO_LOCAL, errorLegible, supabase } from './supabase'
import { esErrorDeRed } from './offline'
import { crearDatosEjemplo, prefijarIds, type Dataset } from '../data/seed'
import { ITEMS_POR_DEFECTO } from '../data/items'
import type { Consentimiento, Cuenta, Equipo, Genero, MiembroEquipo, RolApp, Usuario } from '../model/types'
import type { Campana, Destinatario, ErrorEnvio } from '../logic/correos'

type Fila = Record<string, unknown> & { id?: string; data?: Record<string, unknown> }

/** Tablas con datos de un jugador concreto (el servidor fija su equipo_id). */
const POR_JUGADOR = ['estados', 'evaluaciones', 'pruebas', 'notas', 'asistencias', 'participaciones', 'cargas'] as const
type TablaJugador = (typeof POR_JUGADOR)[number]
export type TablaDatos = 'equipos' | 'jugadores' | 'eventos' | 'items' | TablaJugador

const ok = <T>(r: { data: T; error: unknown }): T => {
  if (r.error) throw errorLegible(r.error)
  return r.data
}

/** Lee todas las filas visibles (PostgREST devuelve como mucho 1000 por petición). */
async function todas(tabla: string, columnas = '*'): Promise<Fila[]> {
  const out: Fila[] = []
  for (let desde = 0; ; desde += 1000) {
    const lote = ok(await supabase.from(tabla).select(columnas).range(desde, desde + 999)) as unknown as Fila[]
    out.push(...lote)
    if (lote.length < 1000) return out
  }
}

// ───────────── Perfiles y sesión ─────────────

interface FilaPerfil {
  id: string
  nombre: string
  usuario: string
  email: string
  telefono: string
  foto: string | null
  entidad: string
  categoria: string
  equipo: string
  genero: Genero
  acepta_privacidad_en: string | null
  role: RolApp
  creado_en: string
  actualizado_en: string
}

const aCuenta = (p: FilaPerfil): Cuenta => ({
  id: p.id,
  nombre: p.nombre,
  usuario: p.usuario,
  email: p.email,
  telefono: p.telefono,
  foto: p.foto,
  entidad: p.entidad,
  categoria: p.categoria,
  equipo: p.equipo,
  genero: p.genero,
  aceptaPrivacidadEn: p.acepta_privacidad_en,
  role: p.role,
  creadoEn: p.creado_en,
  actualizadoEn: p.actualizado_en,
})

/**
 * Perfil (y rol) del usuario con sesión, comprobado contra el servidor:
 * getUser() valida el token con Supabase Auth y el rol se lee de la base de datos.
 * Devuelve null si no hay sesión válida.
 */
export async function perfilActual(): Promise<Cuenta | null> {
  const { data, error } = await supabase.auth.getUser()
  // Sin señal no es "sin sesión": se lanza para que la app abra con la copia local.
  if (error && esErrorDeRed(error)) throw error
  if (error || !data.user) return null
  const r = await supabase.from('profiles').select('*').eq('id', data.user.id).maybeSingle()
  if (r.error) throw errorLegible(r.error)
  return r.data ? aCuenta(r.data as FilaPerfil) : null
}

/** Perfiles visibles: el propio y el cuerpo técnico de tus equipos; el admin, todos. */
export async function listarPerfiles(): Promise<Cuenta[]> {
  return (await todas('profiles')).map((p) => aCuenta(p as unknown as FilaPerfil))
}

/** Guarda los datos editables del propio perfil (el rol no se puede escribir desde aquí). */
export async function guardarPerfil(c: Cuenta) {
  ok(
    await supabase
      .from('profiles')
      .update({ nombre: c.nombre, usuario: c.usuario, telefono: c.telefono, foto: c.foto ?? null, entidad: c.entidad, categoria: c.categoria, equipo: c.equipo, genero: c.genero })
      .eq('id', c.id),
  )
}

export async function usuarioDisponible(u: string) {
  return !!ok(await supabase.rpc('usuario_disponible', { u }))
}

// ───────────── Datos ─────────────

const conId = (f: Fila) => ({ ...(f.data ?? {}), id: f.id })

/** Todo lo que el usuario puede ver, en el formato de la app. */
export async function cargarTodo(): Promise<Dataset> {
  const [equipos, miembros, jugadores, basicos, eventos, items, perfiles, ...porJugador] = await Promise.all([
    todas('equipos'),
    todas('miembros'),
    todas('jugadores'),
    supabase.rpc('jugadores_basicos').then((r) => (ok(r) as Fila[]) ?? []),
    todas('eventos'),
    todas('items'),
    todas('profiles', 'id, nombre, email, usuario, telefono, foto'),
    ...POR_JUGADOR.map((t) => todas(t)),
  ])
  const ds = Object.fromEntries(POR_JUGADOR.map((t, i) => [t, porJugador[i].map((f) => ({ ...conId(f), jugadorId: f.jugador_id, ...(t === 'notas' ? { visibilidad: f.visibilidad, autorId: f.autor_id } : {}) }))]))

  // Sin permiso de ver la ficha, el servidor solo da nombre y dorsal (jugadores_basicos).
  const completos = new Map<string | undefined, Record<string, unknown>>(jugadores.map((f) => [f.id, { ...conId(f), equipoId: f.equipo_id }]))
  for (const b of basicos) if (!completos.has(b.id)) completos.set(b.id, { ...conId(b), equipoId: b.equipo_id, consentimiento: null })

  return {
    ...ds,
    equipos: equipos.map(conId),
    miembros: miembros.map((m) => ({ equipoId: m.equipo_id, usuarioId: m.usuario_id, rol: m.rol, permisos: m.permisos })),
    jugadores: [...completos.values()],
    eventos: eventos.map((f) => ({ ...conId(f), equipoId: f.equipo_id })),
    items: [...ITEMS_POR_DEFECTO, ...items.map((f) => ({ ...conId(f), equipoId: f.equipo_id ?? null }))],
    usuarios: perfiles as unknown as Usuario[],
  } as unknown as Dataset
}

/** Fila de base de datos para un objeto de la app. */
function aFila(tabla: TablaDatos, o: Record<string, unknown>): Record<string, unknown> {
  const data = { ...o }
  switch (tabla) {
    case 'equipos':
      return { id: o.id, data }
    case 'jugadores':
    case 'eventos':
      return { id: o.id, equipo_id: o.equipoId, data }
    case 'items':
      return { id: o.id, equipo_id: o.equipoId ?? null, data }
    case 'notas':
      // equipo_id lo pone el servidor a partir del jugador (no se puede falsear)
      return { id: o.id, equipo_id: '', jugador_id: o.jugadorId, visibilidad: o.visibilidad, autor_id: o.autorId, data }
    default:
      return { id: o.id, equipo_id: '', jugador_id: o.jugadorId, data }
  }
}

/**
 * Equipos y jugadores se guardan con las funciones compartidas de FutbolLab (las mismas que usa Informes):
 * permiten crear y editar al entrenador (cuenta manager) y al admin, fusionan los datos sin borrar lo que
 * guardan otras apps y nunca tocan el consentimiento (solo jugador_registrar_consentimiento).
 */
async function guardarCompartido(tabla: 'equipos' | 'jugadores', o: Record<string, unknown>) {
  if (tabla === 'equipos') ok(await supabase.rpc('inf_guardar_equipo', { p_id: o.id, p_cambios: o }))
  else ok(await supabase.rpc('inf_guardar_jugadores', { p_equipo: o.equipoId, p_jugadores: [{ id: o.id, data: o }] }))
}

export async function guardar(tabla: TablaDatos, o: object) {
  if (tabla === 'equipos' || tabla === 'jugadores') return guardarCompartido(tabla, o as Record<string, unknown>)
  ok(await supabase.from(tabla).upsert(aFila(tabla, o as Record<string, unknown>), { onConflict: 'id' }))
}

export async function guardarVarios(tabla: TablaDatos, filas: object[]) {
  for (let i = 0; i < filas.length; i += 500) {
    const lote = filas.slice(i, i + 500).map((o) => aFila(tabla, o as Record<string, unknown>))
    ok(await supabase.from(tabla).upsert(lote, { onConflict: 'id' }))
  }
}

/** Borrado completo (art. 17 RGPD): la base de datos borra en cascada todo lo del jugador. Solo admin. */
export async function borrarJugador(id: string) {
  const borradas = ok(await supabase.from('jugadores').delete().eq('id', id).select('id')) as { id: string }[]
  if (borradas.length === 0) throw new Error('No tienes permiso para borrar este jugador.')
}

/** Todos los datos de un jugador que el usuario puede ver (art. 15 y 20 RGPD). */
export async function exportarJugador(id: string) {
  const jugador = ok(await supabase.from('jugadores').select('*').eq('id', id).maybeSingle())
  const out: Record<string, unknown> = { exportadoEn: new Date().toISOString(), jugador: jugador ? conId(jugador as Fila) : null }
  for (const t of POR_JUGADOR) out[t] = (ok(await supabase.from(t).select('*').eq('jugador_id', id)) as Fila[]).map(conId)
  return out
}

// ───────────── Acciones del entrenador (funciones de servidor con su propia comprobación) ─────────────

export async function marcarFavorito(id: string, valor: boolean) {
  ok(await supabase.rpc('jugador_set_favorito', { jid: id, valor }))
}

export async function registrarConsentimiento(id: string, c: Consentimiento, fechaNacimiento: string | null) {
  ok(await supabase.rpc('jugador_registrar_consentimiento', { jid: id, c, fecha_nacimiento: fechaNacimiento ?? '' }))
}

/** La familia retira la autorización (función compartida con Informes; el servidor comprueba el rol). */
export async function retirarConsentimiento(id: string) {
  ok(await supabase.rpc('inf_retirar_consentimiento', { jid: id }))
}

// ───────────── Cuenta y equipos de la cuenta (compartido con Informes) ─────────────

/**
 * Equipos de la cuenta según el servidor (mis_equipos): incluye los que la cuenta creó
 * aunque no esté en `miembros`. Se acepta la fila en forma { id, data } o con los campos sueltos.
 */
export async function misEquipos(): Promise<Equipo[]> {
  const filas = (ok(await supabase.rpc('mis_equipos')) ?? []) as Fila[]
  const out: Equipo[] = []
  for (const f of filas) {
    // Los equipos en los que la cuenta es familia o delegado no son suyos: van por equiposFamilia.
    if (f.rol === 'familia' || f.rol === 'anotador') continue
    const id = (f.id ?? f.equipo_id) as string | undefined
    if (!id) continue
    const data = (f.data && typeof f.data === 'object' ? f.data : f) as Record<string, unknown>
    out.push({ ...data, id, nombre: String(data.nombre ?? f.nombre ?? 'Equipo') } as unknown as Equipo)
  }
  return out
}

/** ¿Puede esta cuenta crear o editar jugadores y datos de este equipo? (admin, o manager entrenador del equipo) */
export async function puedeEditarEquipo(equipoId: string): Promise<boolean> {
  return !!ok(await supabase.rpc('puede_editar_equipo', { eq: equipoId }))
}

/**
 * Borra la cuenta y sus datos (lo exigen Apple y Google). Si es el único entrenador
 * principal de un equipo con jugadores, el servidor lo impide con un mensaje en español.
 */
export async function eliminarMiCuenta() {
  const r = await supabase.rpc('eliminar_mi_cuenta')
  // El mensaje del servidor se muestra tal cual (no se "traduce").
  if (r.error) throw new Error((r.error as { message?: string }).message || 'No se ha podido eliminar la cuenta.')
}

// ───────────── Administración (el servidor exige rol admin en cada una) ─────────────

/**
 * Comprueba el PIN de administración en el servidor. Si es correcto (y la cuenta es
 * admin), ESTA sesión pasa a tener poderes de admin; ninguna otra. Tras 5 fallos el
 * servidor bloquea 15 minutos y lanza un error con el aviso.
 */
export async function verificarPinAdmin(pin: string): Promise<boolean> {
  return ok(await supabase.rpc('admin_verificar_pin', { pin })) === true
}

export async function guardarMiembro(m: MiembroEquipo) {
  ok(await supabase.from('miembros').upsert({ equipo_id: m.equipoId, usuario_id: m.usuarioId, rol: m.rol, permisos: m.permisos }, { onConflict: 'equipo_id,usuario_id' }))
}

export async function quitarMiembro(equipoId: string, usuarioId: string) {
  ok(await supabase.from('miembros').delete().eq('equipo_id', equipoId).eq('usuario_id', usuarioId))
}

export async function cambiarRol(usuarioId: string, role: RolApp) {
  ok(await supabase.rpc('admin_set_role', { objetivo: usuarioId, nuevo: role }))
}

/** Crea el equipo con la función compartida: quien lo crea queda como entrenador principal (en todas las apps). */
export async function crearEquipo(e: Equipo) {
  ok(await supabase.rpc('inf_crear_equipo', { p_id: e.id, p_data: e }))
}

/**
 * Plantilla de ejemplo (ficticia) en un equipo nuevo, con ids únicos.
 * Sustituye a la anterior plantilla de ejemplo, si la había. Solo admin.
 */
export async function cargarEjemplo(): Promise<string> {
  ok(await supabase.from('equipos').delete().like('id', 'demo-%'))
  const prefijo = `demo-${crypto.randomUUID().slice(0, 8)}-`
  const ds = prefijarIds(crearDatosEjemplo(), prefijo)
  await guardarVarios('equipos', ds.equipos)
  await guardarVarios('jugadores', ds.jugadores)
  await guardarVarios('eventos', ds.eventos)
  for (const t of POR_JUGADOR) await guardarVarios(t, ds[t])
  return ds.equipos[0].id
}

export interface EntradaActividad {
  id: number
  creado_en: string
  actor: string | null
  actor_es_admin: boolean
  accion: string
  tabla: string
  registro_id: string | null
  cambios: Record<string, unknown> | null
}

/** Últimas acciones registradas (solo las ve un admin). */
export async function leerActividad(limite = 50): Promise<EntradaActividad[]> {
  return ok(await supabase.from('registro_actividad').select('*').order('id', { ascending: false }).limit(limite)) as EntradaActividad[]
}

// ───────────── Correos (solo admin con PIN; el servidor lo comprueba en cada llamada) ─────────────

/** Personas con correo, con su tipo de cuenta y si están bloqueadas. */
export async function correosDestinatarios(): Promise<Destinatario[]> {
  return (ok(await supabase.rpc('admin_correos_destinatarios')) ?? []) as Destinatario[]
}

/** Últimos 50 envíos con sus recuentos. */
export async function correosEstado(): Promise<Campana[]> {
  return (ok(await supabase.rpc('admin_correos_estado')) ?? []) as Campana[]
}

export async function correosErrores(campana: string): Promise<ErrorEnvio[]> {
  return (ok(await supabase.rpc('admin_correos_errores', { campana })) ?? []) as ErrorEnvio[]
}

/**
 * Lo que contesta la función de envío (SMTP de Hostinger). `enviados` son los
 * correos que el servidor SMTP ACEPTÓ: eso no garantiza que hayan llegado al buzón.
 */
export interface RespuestaSmtp {
  ok: boolean
  /** configuracion · conexion · autenticacion · destinatario · rechazo */
  tipo?: string
  error?: string
  enviados?: number
  errores?: number
  limite?: boolean
  conexion?: boolean
  autenticacion?: boolean
  servidor?: string
}

async function llamarFuncionCorreos(body: Record<string, unknown>): Promise<RespuestaSmtp> {
  try {
    const { data, error } = await supabase.functions.invoke('jugadores-correos', { body })
    if (!error) return data as RespuestaSmtp
    // Respuesta de error de la función: su cuerpo dice qué ha pasado.
    const ctx = (error as { context?: Response }).context
    // Sin respuesta de la función (no desplegada, o sin red): supabase-js da "Failed to send a request…".
    if (!(ctx instanceof Response)) return { ok: false, tipo: 'configuracion', error: 'La función de envío no está activada en el servidor (Supabase).' }
    const cuerpo = ctx && typeof ctx.json === 'function' ? ((await ctx.json().catch(() => null)) as RespuestaSmtp | { error?: string; message?: string } | null) : null
    if (ctx?.status === 404) return { ok: false, tipo: 'configuracion', error: 'La función de envío no está desplegada en el servidor' }
    if (ctx?.status === 401) return { ok: false, error: 'No autorizado: vuelve a entrar con el PIN de administrador' }
    return { ok: false, ...(cuerpo ?? {}), error: (cuerpo as { error?: string } | null)?.error ?? (cuerpo as { message?: string } | null)?.message ?? error.message }
  } catch (e) {
    return { ok: false, tipo: 'conexion', error: MODO_LOCAL ? 'En modo local no se envían correos' : `Sin conexión con el servidor: ${(e as Error).message}` }
  }
}

/** Pide al servidor que mande ya una tanda (si no, sale con el cron del próximo minuto). */
export function correosEmpujar(): Promise<RespuestaSmtp> {
  return llamarFuncionCorreos({})
}

/** Prueba la conexión y la autenticación con el SMTP sin enviar nada. */
export function correosComprobar(): Promise<RespuestaSmtp> {
  return llamarFuncionCorreos({ accion: 'comprobar' })
}

/**
 * Crea el envío (a las personas elegidas y a las direcciones escritas a mano) y
 * pide la primera tanda. `primeraTanda` dice qué contestó el servidor SMTP.
 */
export async function correosCrear(asunto: string, cuerpo: string, destinatarios: string[], direcciones: string[] = []): Promise<{ id: string; primeraTanda: Promise<RespuestaSmtp> }> {
  // "direcciones" solo si hay: así sigue funcionando con la base de datos sin la migración 20261202120000.
  const id = ok(await supabase.rpc('admin_correos_crear', direcciones.length ? { asunto, cuerpo, destinatarios, direcciones } : { asunto, cuerpo, destinatarios })) as string
  return { id, primeraTanda: MODO_LOCAL ? Promise.resolve({ ok: false, error: 'Modo local: no se ha enviado ningún correo real.' }) : correosEmpujar() }
}

export async function correosAccion(campana: string, accion: 'pausar' | 'reanudar' | 'reintentar' | 'cancelar'): Promise<void> {
  ok(await supabase.rpc('admin_correos_accion', { campana, accion }))
  if (accion !== 'pausar' && accion !== 'cancelar' && !MODO_LOCAL) void correosEmpujar()
}
