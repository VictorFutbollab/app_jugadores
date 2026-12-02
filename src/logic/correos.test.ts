import { describe, expect, it } from 'vitest'
import { candidatos, cifrasCampana, coincide, htmlCorreo, parrafos, personalizar, personas, seleccionFinal, textoCorreo, type Campana, type Destinatario } from './correos'

const d = (id: string, nombre: string, tipo: Destinatario['tipo'], bloqueada = false): Destinatario => ({ id, nombre, email: `${id}@club.test`, tipo, bloqueada })
const todos = [d('a', 'Pep Guardiola', 'entrenador'), d('b', 'Ana Anotadora', 'anotador'), d('c', 'Blas', 'entrenador', true), d('x', 'Admin', 'admin')]

describe('destinatarios', () => {
  it('filtra por tipo y deja fuera las cuentas bloqueadas salvo que se pidan', () => {
    expect(candidatos(todos, 'todos', false).map((x) => x.id)).toEqual(['a', 'b', 'x'])
    expect(candidatos(todos, 'todos', true).map((x) => x.id)).toEqual(['a', 'b', 'c', 'x'])
    expect(candidatos(todos, 'entrenador', false).map((x) => x.id)).toEqual(['a'])
    expect(candidatos(todos, 'anotador', false).map((x) => x.id)).toEqual(['b'])
    expect(candidatos(todos, 'admin', false).map((x) => x.id)).toEqual(['x'])
  })
  it('los desmarcados a mano no se envían', () => {
    expect(seleccionFinal(candidatos(todos, 'todos', false), new Set(['b']))).toEqual(['a', 'x'])
  })
  it('busca sin tildes ni mayúsculas, por nombre o correo', () => {
    expect(coincide(d('m', 'Martín Pérez', 'entrenador'), 'martin')).toBe(true)
    expect(coincide(d('m', 'Martín Pérez', 'entrenador'), 'M@CLUB')).toBe(true)
    expect(coincide(d('m', 'Martín Pérez', 'entrenador'), 'lopez')).toBe(false)
  })
  it('cuenta personas en singular y plural', () => {
    expect(personas(1)).toBe('1 persona')
    expect(personas(6)).toBe('6 personas')
  })
})

describe('plantilla', () => {
  it('pone el nombre de pila donde está {nombre}', () => {
    expect(personalizar('Hola {nombre}, y { NOMBRE }.', 'Pep Guardiola')).toBe('Hola Pep, y Pep.')
    expect(personalizar('Hola {nombre}', '')).toBe('Hola entrenador')
  })
  it('separa párrafos por líneas en blanco', () => {
    expect(parrafos('Uno\nsigue\r\n\r\nDos\n\n\n')).toEqual(['Uno\nsigue', 'Dos'])
  })
  it('escapa el HTML que escriba el admin', () => {
    const h = htmlCorreo('<b>Asunto</b>', 'Hola {nombre}\n\n<script>alert(1)</script>', 'Ana')
    expect(h).toContain('Hola Ana')
    expect(h).toContain('&lt;script&gt;')
    expect(h).not.toContain('<script>')
    expect(h).toContain('<title>&lt;b&gt;Asunto&lt;/b&gt;</title>')
  })
  it('incluye una versión en texto plano', () => {
    expect(textoCorreo('Hola {nombre}\n\nAdiós', 'Ana')).toMatch(/^Hola Ana\n\nAdiós\n\n—\nFutbolLab Jugadores/)
  })
})

describe('envíos', () => {
  const c = (x: Partial<Campana>): Campana => ({ id: '1', asunto: 'Futbol', estado: 'terminado', creado_en: '2026-11-30T10:39:00Z', terminado_en: null, total: 1, enviados: 0, pendientes: 0, errores: 1, ...x })
  it('resume las cifras como en el panel', () => {
    expect(cifrasCampana(c({}))).toMatch(/^30 nov, \d\d:39 · 0\/1 enviados · 1 con error$/)
    expect(cifrasCampana(c({ estado: 'enviando', total: 100, enviados: 20, pendientes: 80, errores: 0 }))).toMatch(/20\/100 enviados · faltan unos 4 minutos$/)
  })
})
