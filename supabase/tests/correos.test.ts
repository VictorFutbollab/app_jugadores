/**
 * Correos del panel de admin sobre PostgreSQL real (PGlite), con el mismo
 * entorno que imita a Supabase que usa rls.test.ts.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PGlite } from '@electric-sql/pglite'
import { beforeAll, describe, expect, it } from 'vitest'

const ENTORNO_SUPABASE = `
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create schema auth;
grant usage on schema public, auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb, banned_until timestamptz);
create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade, not_after timestamptz);
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $$;
create function auth.uid() returns uuid language sql stable as $$
  select nullif(auth.jwt() ->> 'sub', '')::uuid $$;
grant execute on function auth.jwt(), auth.uid() to anon, authenticated, service_role;
`

const U = {
  admin: '00000000-0000-4000-8000-00000000000a',
  entrenador: '00000000-0000-4000-8000-0000000000a1',
  anotador: '00000000-0000-4000-8000-0000000000a2',
  bloqueado: '00000000-0000-4000-8000-0000000000a3',
}
const PIN = '482915'
const SESION: Record<string, string> = Object.fromEntries(Object.values(U).map((id) => [id, id.replace(/^0000/, '5e55')]))

let db: PGlite

async function como(quien: string | 'service' | null, sql: string, params: unknown[] = []) {
  return db.transaction(async (tx) => {
    const claims = quien === 'service' ? { role: 'service_role' } : quien ? { sub: quien, role: 'authenticated', session_id: SESION[quien] } : { role: 'anon' }
    await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)])
    await tx.exec(`set local role ${quien === 'service' ? 'service_role' : quien ? 'authenticated' : 'anon'}`)
    return (await tx.query<Record<string, unknown>>(sql, params)).rows
  })
}
const falla = async (quien: string | 'service' | null, sql: string, params: unknown[] = []) => {
  try {
    await como(quien, sql, params)
  } catch (e) {
    return (e as Error).message
  }
  throw new Error(`Debería haber fallado: ${sql}`)
}
const estado = async () => (await como(U.admin, `select public.admin_correos_estado() as e`))[0].e as { id: string; estado: string; total: number; enviados: number; pendientes: number; errores: number }[]

beforeAll(async () => {
  db = new PGlite()
  await db.exec(ENTORNO_SUPABASE)
  const dir = fileURLToPath(new URL('../migrations', import.meta.url))
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.sql')).sort()) await db.exec(readFileSync(join(dir, f), 'utf8'))
  // Tabla compartida con FutbolLab Informes (en el proyecto real ya existe).
  await db.exec(`create table public.tipos_cuenta (usuario_id uuid primary key, tipo text not null)`)

  const alta = (id: string, email: string, nombre: string) =>
    db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [id, email, JSON.stringify({ usuario: nombre.toLowerCase(), nombre })])
  await alta(U.admin, 'admin@club.test', 'Admin')
  await alta(U.entrenador, 'Ent@Club.test', 'Pep')
  await alta(U.anotador, 'ano@club.test', 'Ana')
  await alta(U.bloqueado, 'blo@club.test', 'Blas')
  for (const id of Object.values(U)) await db.query(`insert into auth.sessions (id, user_id) values ($1, $2)`, [SESION[id], id])
  await db.query(`update auth.users set banned_until = now() + interval '10 years' where id = $1`, [U.bloqueado])
  await db.query(`insert into public.tipos_cuenta values ($1, 'manager'), ($2, 'familia')`, [U.entrenador, U.anotador])
  await db.query(`select public.promover_admin('admin@club.test')`)
  await db.query(`select public.admin_fijar_pin($1)`, [PIN])
  await como(U.admin, `select public.admin_verificar_pin($1)`, [PIN])
})

describe('correos · permisos', () => {
  it('un usuario normal o anónimo no puede ver destinatarios ni enviar', async () => {
    expect(await falla(U.entrenador, `select * from public.admin_correos_destinatarios()`)).toMatch(/Solo un administrador/)
    expect(await falla(U.entrenador, `select public.admin_correos_crear('a', 'b', array[$1]::uuid[])`, [U.entrenador])).toMatch(/Solo un administrador/)
    expect(await falla(null, `select public.admin_correos_estado()`)).toMatch(/permission denied/)
  })
  it('ni siquiera el admin puede tomar tandas: eso es solo del servidor', async () => {
    expect(await falla(U.admin, `select * from public.correos_tomar_tanda(20)`)).toMatch(/permission denied/)
    expect(await falla(U.admin, `select public.correos_resultado(1, true)`)).toMatch(/permission denied/)
  })
  it('las tablas no se pueden leer desde la API', async () => {
    expect(await falla(U.admin, `select * from privado.correos_envios`)).toMatch(/permission denied/)
  })
})

describe('correos · flujo', () => {
  it('lista destinatarios con su tipo y si están bloqueados', async () => {
    const r = await como(U.admin, `select nombre, email, tipo, bloqueada from public.admin_correos_destinatarios() order by nombre`)
    expect(r).toEqual([
      { nombre: 'Admin', email: 'admin@club.test', tipo: 'admin', bloqueada: false },
      { nombre: 'Ana', email: 'ano@club.test', tipo: 'anotador', bloqueada: false },
      { nombre: 'Blas', email: 'blo@club.test', tipo: 'entrenador', bloqueada: true },
      { nombre: 'Pep', email: 'Ent@Club.test', tipo: 'entrenador', bloqueada: false },
    ])
  })

  it('valida asunto, mensaje y destinatarios', async () => {
    expect(await falla(U.admin, `select public.admin_correos_crear(' ', 'hola', array[$1]::uuid[])`, [U.entrenador])).toMatch(/asunto y el mensaje/)
    expect(await falla(U.admin, `select public.admin_correos_crear('Hola', 'hola', array[]::uuid[])`)).toMatch(/al menos una persona/)
  })

  let id = ''
  it('crea el envío y el servidor lo manda por tandas', async () => {
    id = (await como(U.admin, `select public.admin_correos_crear('Novedades', 'Hola {nombre}', array[$1, $2]::uuid[]) as id`, [U.entrenador, U.anotador]))[0].id as string
    expect((await estado())[0]).toMatchObject({ id, estado: 'enviando', total: 2, enviados: 0, pendientes: 2, errores: 0 })

    const tanda = await como('service', `select * from public.correos_tomar_tanda(20) order by email`)
    expect(tanda.map((t) => [t.email, t.nombre, t.asunto])).toEqual([
      ['ano@club.test', 'Ana', 'Novedades'],
      ['ent@club.test', 'Pep', 'Novedades'],
    ])
    // Lo que está en curso no se vuelve a tomar.
    expect(await como('service', `select * from public.correos_tomar_tanda(20)`)).toEqual([])

    await como('service', `select public.correos_resultado($1, true)`, [tanda[0].envio_id])
    await como('service', `select public.correos_resultado($1, false, 'Dirección rechazada')`, [tanda[1].envio_id])
    expect((await estado())[0]).toMatchObject({ estado: 'terminado', enviados: 1, pendientes: 0, errores: 1 })
    expect(await como(U.admin, `select * from public.admin_correos_errores($1)`, [id])).toEqual([{ email: 'ent@club.test', nombre: 'Pep', error: 'Dirección rechazada' }])
  })

  it('reintentar los errores los vuelve a poner en cola', async () => {
    await como(U.admin, `select public.admin_correos_accion($1, 'reintentar')`, [id])
    expect((await estado())[0]).toMatchObject({ estado: 'enviando', pendientes: 1, errores: 0 })
    const [t] = await como('service', `select * from public.correos_tomar_tanda(20)`)
    await como('service', `select public.correos_resultado($1, true)`, [t.envio_id])
    expect((await estado())[0]).toMatchObject({ estado: 'terminado', enviados: 2, errores: 0 })
    expect(await falla(U.admin, `select public.admin_correos_accion($1, 'reintentar')`, [id])).toMatch(/No hay errores/)
  })

  it('un envío pausado no sale hasta que se reanuda', async () => {
    const otro = (await como(U.admin, `select public.admin_correos_crear('Pausa', 'x', array[$1]::uuid[]) as id`, [U.anotador]))[0].id
    await como(U.admin, `select public.admin_correos_accion($1, 'pausar')`, [otro])
    expect(await como('service', `select * from public.correos_tomar_tanda(20)`)).toEqual([])
    expect((await estado())[0]).toMatchObject({ estado: 'pausado', pendientes: 1 })
    await como(U.admin, `select public.admin_correos_accion($1, 'reanudar')`, [otro])
    expect(await como('service', `select email from public.correos_tomar_tanda(20)`)).toEqual([{ email: 'ano@club.test' }])
  })

  it('tandas de como mucho n correos', async () => {
    await como(U.admin, `select public.admin_correos_crear('Tanda', 'x', array[$1, $2, $3]::uuid[])`, [U.entrenador, U.anotador, U.admin])
    expect(await como('service', `select * from public.correos_tomar_tanda(2)`)).toHaveLength(2)
    expect(await como('service', `select * from public.correos_tomar_tanda(2)`)).toHaveLength(1)
  })
})

describe('correos · direcciones escritas a mano (SMTP)', () => {
  it('valida las direcciones y no admite más de 50', async () => {
    expect(await falla(U.admin, `select public.admin_correos_crear('A', 'b', array[]::uuid[], array['no-es-correo'])`)).toMatch(/no es válida/)
    expect(await falla(U.admin, `select public.admin_correos_crear('A', 'b', array[]::uuid[], array['a b@x.com'])`)).toMatch(/no es válida/)
    const muchas = Array.from({ length: 51 }, (_, i) => `p${i}@x.com`)
    expect(await falla(U.admin, `select public.admin_correos_crear('A', 'b', array[]::uuid[], $1::text[])`, [muchas])).toMatch(/50 direcciones/)
    expect(await falla(U.entrenador, `select public.admin_correos_crear('A', 'b', array[]::uuid[], array['x@y.com'])`)).toMatch(/Solo un administrador/)
  })

  it('mezcla personas y direcciones sin duplicar a nadie, y pone el nombre si tiene cuenta', async () => {
    const id = (
      await como(U.admin, `select public.admin_correos_crear('Mano', 'Hola {nombre}', array[$1]::uuid[], array['ENT@club.test', ' Victor@Ejemplo.com ', 'ano@club.test']) as id`, [U.entrenador])
    )[0].id
    const e = (await estado()).find((c) => c.id === id)
    expect(e).toMatchObject({ total: 3 })
    // Vacía la cola de las pruebas anteriores y mira solo este envío.
    const tanda = (await como('service', `select * from public.correos_tomar_tanda(100)`)).filter((t) => t.asunto === 'Mano')
    expect(tanda.map((t) => [t.email, t.nombre]).sort()).toEqual([
      ['ano@club.test', 'Ana'],
      ['ent@club.test', 'Pep'],
      ['victor@ejemplo.com', ''],
    ])
  })

  it('solo una dirección, sin personas de la lista (la llamada antigua sigue valiendo)', async () => {
    expect(await como(U.admin, `select public.admin_correos_crear('Solo', 'x', direcciones => array['solo@ejemplo.com']) as id`)).toHaveLength(1)
    expect(await como(U.admin, `select public.admin_correos_crear('Antigua', 'x', array[$1]::uuid[]) as id`, [U.anotador])).toHaveLength(1)
  })

  it('cuenta los aceptados en 24 h, y solo el servidor puede preguntarlo', async () => {
    const antes = (await como('service', `select public.correos_enviados_24h() as n`))[0].n as number
    const [t] = await como('service', `select * from public.correos_tomar_tanda(1)`)
    await como('service', `select public.correos_resultado($1, true)`, [t.envio_id])
    expect((await como('service', `select public.correos_enviados_24h() as n`))[0].n).toBe(antes + 1)
    expect(await falla(U.admin, `select public.correos_enviados_24h()`)).toMatch(/permission denied/)
  })
})
