/**
 * Plantilla de los correos del panel de admin.
 * Sin dependencias: la usan la función de envío (Deno) y la vista previa de la app.
 */

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
const escapar = (s: string) => s.replace(/[&<>"']/g, (c) => ESCAPES[c])

/** Nombre de pila para el saludo: "Pep Guardiola" → "Pep". Sin nombre, "entrenador". */
export function nombrePila(nombre: string | null | undefined): string {
  const n = (nombre ?? '').trim().split(/\s+/)[0]
  return n || 'entrenador'
}

/** Sustituye {nombre} (con o sin espacios, en cualquier mayúscula) por el nombre de la persona. */
export function personalizar(texto: string, nombre: string | null | undefined): string {
  return texto.replace(/\{\s*nombre\s*\}/gi, nombrePila(nombre))
}

/** Párrafos separados por una línea en blanco; dentro de un párrafo, cada salto de línea se respeta. */
export function parrafos(texto: string): string[] {
  return texto
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter(Boolean)
}

/** Versión en texto plano (la leen los clientes de correo que no muestran HTML y mejora la entrega). */
export function textoCorreo(cuerpo: string, nombre: string | null | undefined): string {
  return `${parrafos(personalizar(cuerpo, nombre)).join('\n\n')}\n\n—\nFutbolLab Jugadores\nRecibes este correo porque tienes una cuenta en FutbolLab Jugadores.`
}

/** Correo en HTML con la identidad de FutbolLab Jugadores (tablas y estilos en línea: lo que entienden todos los clientes de correo). */
export function htmlCorreo(asunto: string, cuerpo: string, nombre: string | null | undefined): string {
  const ps = parrafos(personalizar(cuerpo, nombre))
    .map((p) => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#1A2620">${escapar(p).replace(/\n/g, '<br>')}</p>`)
    .join('')
  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapar(asunto)}</title></head>
<body style="margin:0;padding:0;background:#F5F6F3">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F5F6F3;padding:24px 12px">
<tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;font-family:Inter,'Segoe UI',Arial,sans-serif">
<tr><td style="background:#0D1A13;border-radius:18px 18px 0 0;padding:20px 28px">
<span style="font-size:18px;font-weight:800;color:#FFFFFF;letter-spacing:-.01em">Futbol<span style="color:#64BDD9">Lab</span></span>
<span style="font-size:13px;color:#9FB3A8;padding-left:8px">Jugadores</span>
</td></tr>
<tr><td style="height:4px;background:#1F6F3A;font-size:0;line-height:0">&nbsp;</td></tr>
<tr><td style="background:#FFFFFF;border:1px solid rgba(13,26,19,.075);border-top:0;border-radius:0 0 18px 18px;padding:28px">
${ps}
</td></tr>
<tr><td style="padding:16px 28px;font-size:12px;line-height:1.5;color:#6B7A72;text-align:center">
Recibes este correo porque tienes una cuenta en FutbolLab Jugadores.
</td></tr>
</table>
</td></tr>
</table>
</body></html>`
}
