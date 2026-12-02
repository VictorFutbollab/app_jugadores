/** Configuración y clasificación de errores del SMTP de Hostinger (sin red). */
import { describe, expect, it } from 'vitest'
import { clasificarErrorSmtp, direccionDe, emailValido, leerConfigSmtp } from '../functions/jugadores-correos/smtp'
import { leerDirecciones } from '../../src/logic/correos'

const BASE: Record<string, string> = {
  SMTP_HOST: 'smtp.hostinger.com',
  SMTP_PORT: '465',
  SMTP_USER: 'jugadores@ejemplo.com',
  SMTP_PASSWORD: 'Secreta-123',
  MAIL_FROM: 'FutbolLab Jugadores <jugadores@ejemplo.com>',
}
const env = (extra: Record<string, string | undefined> = {}) => (k: string) => ({ ...BASE, ...extra })[k]

describe('leerConfigSmtp', () => {
  it('465 → SSL; límite diario por defecto', () => {
    const r = leerConfigSmtp(env())
    expect(r).toMatchObject({ ok: true, config: { host: 'smtp.hostinger.com', port: 465, secure: true, limiteDia: 300 } })
  })
  it('587 → STARTTLS (secure false) y SMTP_SECURE manda', () => {
    expect(leerConfigSmtp(env({ SMTP_PORT: '587' }))).toMatchObject({ config: { secure: false } })
    expect(leerConfigSmtp(env({ SMTP_PORT: '587', SMTP_SECURE: 'true' }))).toMatchObject({ config: { secure: true } })
  })
  it('dice qué falta sin enseñar ningún valor', () => {
    const r = leerConfigSmtp(env({ SMTP_PASSWORD: '', MAIL_FROM: undefined }))
    expect(r.ok).toBe(false)
    if (!r.ok) {
      expect(r.error).toMatchObject({ tipo: 'configuracion', global: true })
      expect(r.error.mensaje).toContain('SMTP_PASSWORD, MAIL_FROM')
      expect(r.error.mensaje).not.toContain('jugadores@')
    }
  })
  it('rechaza puerto o usuario mal puestos', () => {
    expect(leerConfigSmtp(env({ SMTP_PORT: 'abc' })).ok).toBe(false)
    expect(leerConfigSmtp(env({ SMTP_USER: 'jugadores' })).ok).toBe(false)
  })
})

describe('clasificarErrorSmtp', () => {
  it('autenticación', () => {
    expect(clasificarErrorSmtp({ code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN', response: '535 5.7.8 Error: authentication failed' })).toMatchObject({ tipo: 'autenticacion', global: true })
  })
  it('conexión', () => {
    expect(clasificarErrorSmtp({ code: 'ETIMEDOUT', command: 'CONN', message: 'Connection timeout' })).toMatchObject({ tipo: 'conexion', global: true })
    expect(clasificarErrorSmtp({ code: 'ESOCKET', message: 'getaddrinfo ENOTFOUND' })).toMatchObject({ tipo: 'conexion' })
  })
  it('destinatario incorrecto', () => {
    expect(clasificarErrorSmtp({ code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO', response: '550 5.1.1 No such user' })).toMatchObject({ tipo: 'destinatario', global: false })
  })
  it('remitente no permitido = configuración', () => {
    expect(clasificarErrorSmtp({ code: 'EENVELOPE', responseCode: 553, command: 'MAIL FROM', response: '553 sender rejected' })).toMatchObject({ tipo: 'configuracion', global: true })
  })
  it('otro rechazo del servidor', () => {
    expect(clasificarErrorSmtp({ code: 'EMESSAGE', responseCode: 554, command: 'DATA', response: '554 spam' })).toMatchObject({ tipo: 'rechazo', global: false })
  })
  it('nunca devuelve la contraseña', () => {
    const r = clasificarErrorSmtp({ code: 'EAUTH', message: 'login Secreta-123 failed' }, ['Secreta-123'])
    expect(r.mensaje).not.toContain('Secreta-123')
  })
})

describe('direcciones', () => {
  it('emailValido y direccionDe', () => {
    expect(emailValido('victor.polo@futbollab.com')).toBe(true)
    expect(emailValido('a b@x.com')).toBe(false)
    expect(emailValido('x@y')).toBe(false)
    expect(direccionDe('Nombre <a@b.com>')).toBe('a@b.com')
  })
  it('leerDirecciones separa, quita repetidas y aparta las malas', () => {
    expect(leerDirecciones(' A@b.com, a@B.com;\nmal@ , c@d.es ')).toEqual({ validas: ['a@b.com', 'c@d.es'], malas: ['mal@'] })
  })
})
