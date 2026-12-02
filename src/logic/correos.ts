/**
 * Correos del panel de admin: lógica pura (filtros, recuentos, textos).
 * La plantilla del correo vive junto a la función de envío para que la vista
 * previa y el correo real sean exactamente el mismo.
 */
export { htmlCorreo, nombrePila, parrafos, personalizar, textoCorreo } from '../../supabase/functions/jugadores-correos/plantilla.ts'
import { emailValido } from '../../supabase/functions/jugadores-correos/smtp.ts'
export { emailValido }

export type TipoDestinatario = 'entrenador' | 'anotador' | 'admin'
export type FiltroDestinatarios = 'todos' | TipoDestinatario

export interface Destinatario {
  id: string
  nombre: string
  email: string
  tipo: TipoDestinatario
  bloqueada: boolean
}

export type EstadoCampana = 'enviando' | 'pausado' | 'terminado' | 'cancelado'

export interface Campana {
  id: string
  asunto: string
  estado: EstadoCampana
  creado_en: string
  terminado_en: string | null
  total: number
  enviados: number
  pendientes: number
  errores: number
}

export interface ErrorEnvio {
  email: string
  nombre: string
  error: string
}

export const FILTROS_DESTINATARIOS: { id: FiltroDestinatarios; nombre: string }[] = [
  { id: 'todos', nombre: 'Todos' },
  { id: 'entrenador', nombre: 'Entrenadores' },
  { id: 'anotador', nombre: 'Anotadores' },
  { id: 'admin', nombre: 'Administradores' },
]

export const TIPO_DESTINATARIO: Record<TipoDestinatario, string> = {
  entrenador: 'Entrenador',
  anotador: 'Anotador',
  admin: 'Admin',
}

export const ESTADO_CAMPANA: Record<EstadoCampana, { nombre: string; clase: string }> = {
  enviando: { nombre: 'Enviando', clase: 'enviando' },
  pausado: { nombre: 'Pausado', clase: 'aviso' },
  terminado: { nombre: 'Terminado', clase: 'familia' },
  cancelado: { nombre: 'Cancelado', clase: 'neutro' },
}

export const MAX_ASUNTO = 150
/** Direcciones escritas a mano por envío (la base de datos aplica el mismo límite). */
export const MAX_DIRECCIONES = 50
export const TANDA = 20

/** Personas que entran con el filtro elegido (las bloqueadas solo si se piden). */
export function candidatos(todos: Destinatario[], filtro: FiltroDestinatarios, incluirBloqueadas: boolean): Destinatario[] {
  return todos.filter((d) => (filtro === 'todos' || d.tipo === filtro) && (incluirBloqueadas || !d.bloqueada))
}

/** Busca por nombre o correo, sin tildes ni mayúsculas. */
export function coincide(d: Destinatario, q: string): boolean {
  const n = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
  const t = n(q.trim())
  return !t || n(d.nombre).includes(t) || n(d.email).includes(t)
}

/** Ids a los que se enviará: los candidatos menos los que el admin ha desmarcado. */
export function seleccionFinal(lista: Destinatario[], quitados: ReadonlySet<string>): string[] {
  return lista.filter((d) => !quitados.has(d.id)).map((d) => d.id)
}

/** "30 nov, 11:39" */
export function fechaEnvio(iso: string): string {
  const d = new Date(iso)
  const dia = d.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' }).replace('.', '')
  const hora = d.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })
  return `${dia}, ${hora}`
}

/** Minutos aproximados que faltan, a 20 correos por minuto. */
export function minutosRestantes(pendientes: number): number {
  return Math.ceil(pendientes / TANDA)
}

/** Línea de cifras: "30 nov, 11:39 · 0/1 enviados · 1 con error" */
export function cifrasCampana(c: Campana): string {
  const partes = [fechaEnvio(c.creado_en), `${c.enviados}/${c.total} enviados`]
  if (c.errores > 0) partes.push(`${c.errores} con error`)
  if (c.estado === 'enviando' && c.pendientes > 0) {
    const m = minutosRestantes(c.pendientes)
    partes.push(m <= 1 ? 'falta menos de un minuto' : `faltan unos ${m} minutos`)
  }
  return partes.join(' · ')
}

export function personas(n: number): string {
  return n === 1 ? '1 persona' : `${n.toLocaleString('es-ES')} personas`
}

/**
 * Direcciones escritas a mano, separadas por comas, punto y coma, espacios o
 * saltos de línea. Sin repetidas (sin mirar mayúsculas). Las que no son válidas
 * se devuelven aparte para avisar.
 */
export function leerDirecciones(texto: string): { validas: string[]; malas: string[] } {
  const validas: string[] = []
  const malas: string[] = []
  const vistas = new Set<string>()
  for (const t of texto.split(/[\s,;]+/)) {
    const d = t.trim().toLowerCase()
    if (!d || vistas.has(d)) continue
    vistas.add(d)
    if (emailValido(d)) validas.push(d)
    else malas.push(d)
  }
  return { validas, malas }
}
