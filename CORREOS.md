# Correos desde el panel de admin (SMTP de Hostinger)

Admin → **Correos**: escribes asunto y mensaje (con `{nombre}`), eliges a quién (Todos, Entrenadores, Anotadores o Administradores, con o sin cuentas bloqueadas, persona a persona con "Ver y elegir") y/o escribes **otras direcciones** a mano. El servidor los envía por el **SMTP de tu buzón de Hostinger** en tandas de 20 por minuto. En "Enviados" se ve el progreso y se puede pausar, reanudar, cancelar lo que falta, ver los errores y reintentarlos. "Comprobar servidor de correo" prueba conexión y autenticación sin enviar nada.

"Enviado" en el panel = **aceptado por el servidor SMTP**. Que llegue al buzón de destino solo se puede comprobar en ese buzón.

## Cómo funciona

```
Navegador (Hostinger, estático) ──RPC──▶ Supabase Postgres: admin_correos_crear (exige admin + PIN) → cola
        └── invoke ──▶ Edge Function jugadores-correos ──SMTP 465/SSL──▶ smtp.hostinger.com ──▶ destinatario
Cron de Supabase (cada minuto) ──▶ la misma función, para lo que quede en cola
```

Las credenciales SMTP solo existen como secretos de la Edge Function: nunca en el código, en `VITE_*` ni en `dist/`.

## Piezas

| Archivo | Qué es |
|---|---|
| `src/screens/AdminCorreos.tsx` | La pantalla |
| `src/logic/correos.ts` | Filtros, recuentos, textos y lectura de direcciones (con pruebas) |
| `supabase/functions/jugadores-correos/index.ts` | Función que manda cada tanda por SMTP (Nodemailer) |
| `supabase/functions/jugadores-correos/smtp.ts` | Configuración y clasificación de errores SMTP (con pruebas) |
| `supabase/functions/jugadores-correos/plantilla.ts` | Diseño del correo (vista previa y envío real) |
| `supabase/functions/jugadores-correos/.env.example` | Lista de secretos (sin valores) |
| `supabase/migrations/20261201120000_correos.sql` | Tablas (esquema `privado`) y funciones; todo exige admin con PIN |
| `supabase/migrations/20261202120000_correos_smtp.sql` | Direcciones escritas a mano + recuento para el límite diario |
| `supabase/correos_cron.sql` | Cron de cada minuto (se ejecuta a mano, lleva secretos) |
| `supabase/rollback/*.down.sql` | Para deshacer cada migración |
| `scripts/probar-smtp.mjs` | Prueba el buzón desde tu ordenador: conexión → autenticación → aceptación |

## Errores que distingue

| Tipo | Ejemplo | Qué hacer |
|---|---|---|
| Configuración | Falta `SMTP_PASSWORD`; remitente no permitido | Revisa los secretos; `MAIL_FROM` = mismo buzón que `SMTP_USER` |
| Conexión | Tiempo agotado, DNS | Revisa `SMTP_HOST`/`SMTP_PORT` (465) |
| Autenticación | `535 5.7.8 Authentication failed` | Contraseña del **buzón** (no la de Hostinger) |
| Destinatario | `550 5.1.1` | La dirección no existe |
| Rechazo | `554` | El servidor no acepta el mensaje (contenido, límite…) |

Los errores de conexión, autenticación o configuración no gastan la cola: los correos siguen pendientes y salen en cuanto se corrige.

## Puesta en marcha (una sola vez)

1. **Buzón en Hostinger**: hPanel → **Emails** → elige el dominio → crea el buzón (p. ej. `jugadores@tudominio.com`) y su contraseña. El dominio temporal `*.hostingersite.com` no admite buzones.
2. **DNS del dominio del buzón** (ver abajo).
3. **Base de datos**: Supabase → SQL Editor → pega y ejecuta `supabase/migrations/20261202120000_correos_smtp.sql` (la de `20261201120000` ya está aplicada).
4. **Secretos de la función** (Supabase → Edge Functions → Secrets → Add new secret):
   `SMTP_HOST=smtp.hostinger.com`, `SMTP_PORT=465`, `SMTP_SECURE=true`, `SMTP_USER`, `SMTP_PASSWORD`, `MAIL_FROM`, `CORREOS_SECRETO` (texto largo aleatorio) y, opcionales, `SMTP_LIMITE_DIA`, `CORREOS_RESPONDER_A`.
5. **Desplegar la función**, desde la carpeta del proyecto:
   ```
   npx supabase login
   npx supabase functions deploy jugadores-correos --no-verify-jwt --project-ref njgcsobupzuvseyemhmx
   ```
   (`--no-verify-jwt` hace falta porque el cron no lleva sesión; la función comprueba ella misma el secreto o que seas admin con PIN).
6. **Cron**: Database → Extensions → activa `pg_cron` y `pg_net`; luego ejecuta `supabase/correos_cron.sql` con tu URL y el mismo `CORREOS_SECRETO`.
7. `npm run build` y sube `dist/` a Hostinger (hPanel → Archivos → Administrador de archivos → `public_html`).

**Puerto**: las Edge Functions de Supabase bloquean los puertos 25 y 587, así que se usa **465 (SSL)**, el principal de Hostinger. 587/STARTTLS queda soportado en el código por si algún día la función corre en otro sitio.

## DNS (entregabilidad)

En la zona DNS del dominio del buzón (hPanel → Dominios → DNS / Nameservers, o donde esté el DNS):

- **SPF**: un único registro TXT `v=spf1 …`. Si ya existe, **añade** `include:_spf.mail.hostinger.com` dentro de él; no crees un segundo SPF.
- **DKIM**: hPanel → Emails → tu dominio → *Configuración DNS / Autenticación*: copia el registro DKIM que te dé Hostinger (CNAME o TXT `hostingermail-…._domainkey`).
- **DMARC**: TXT en `_dmarc` (p. ej. `v=DMARC1; p=none; rua=mailto:…`) si no existe ya.

Si el dominio recibe correo en otro proveedor (p. ej. Google Workspace), **no cambies los MX**: solo SPF y DKIM para poder enviar también desde Hostinger.

## Probar

- **Sin enviar nada**: `node scripts/probar-smtp.mjs` (lee los datos del entorno o de `supabase/functions/jugadores-correos/.env`, que git ignora) o el botón "Comprobar servidor de correo" del panel.
- **Envío de prueba**: `node scripts/probar-smtp.mjs --enviar destino@dominio.com`, o desde el panel con "Otras direcciones".
- En `npm run dev` (modo local) no sale ningún correo: cada destinatario queda como error "No enviado" y arriba aparece un aviso rojo. Nunca dice "enviado" si no ha salido nada.
