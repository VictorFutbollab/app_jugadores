import { useCallback, useEffect, useMemo, useState } from 'react'
import { Cabecera, Vacio } from '../ui/components'
import { Icon } from '../ui/Icon'
import { Campo } from './Acceso'
import * as R from '../db/remote'
import {
  ESTADO_CAMPANA,
  FILTROS_DESTINATARIOS,
  MAX_ASUNTO,
  MAX_DIRECCIONES,
  TIPO_DESTINATARIO,
  candidatos,
  cifrasCampana,
  coincide,
  htmlCorreo,
  leerDirecciones,
  personas,
  seleccionFinal,
  type Campana,
  type Destinatario,
  type ErrorEnvio,
  type FiltroDestinatarios,
} from '../logic/correos'

/** Aviso que flota abajo y se va solo (mismo estilo que el resto del panel). */
function useAviso() {
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null)
  useEffect(() => {
    if (!msg) return
    const t = setTimeout(() => setMsg(null), 5000)
    return () => clearTimeout(t)
  }, [msg])
  const nodo = msg && (
    <p className={`aviso-flotante ${msg.ok ? 'ok' : 'error'}`} role="status">
      {msg.t}
    </p>
  )
  return { avisar: (ok: boolean, t: string) => setMsg({ ok, t }), nodo }
}

/**
 * Correos a las personas registradas (y a direcciones escritas a mano). El
 * servidor los manda en tandas de 20 por minuto por el SMTP de Hostinger; aquí solo se escriben, se eligen destinatarios y se
 * sigue el progreso. Cada llamada la vuelve a comprobar la base de datos (admin + PIN).
 */
export function Correos() {
  const { avisar, nodo } = useAviso()
  const [destinatarios, setDestinatarios] = useState<Destinatario[] | null>(null)
  const [campanas, setCampanas] = useState<Campana[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const recargar = useCallback(async () => {
    try {
      setCampanas(await R.correosEstado())
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    R.correosDestinatarios()
      .then(setDestinatarios)
      .catch((e: Error) => setError(e.message))
    void recargar()
  }, [recargar])

  // Mientras algo se esté enviando, el progreso se actualiza solo.
  const enCurso = campanas?.some((c) => c.estado === 'enviando') ?? false
  useEffect(() => {
    if (!enCurso) return
    const t = setInterval(() => void recargar(), 5000)
    return () => clearInterval(t)
  }, [enCurso, recargar])

  if (error && !destinatarios) return <p className="error">{error}</p>
  return (
    <>
      <Cabecera titulo="Correos" sub="Salen en tandas de 20 por minuto. Puedes cerrar la página: el servidor sigue enviando." />
      {nodo}
      <ComprobarSmtp />
      {destinatarios ? (
        <NuevoMensaje
          destinatarios={destinatarios}
          alEnviar={async (n, primeraTanda) => {
            avisar(true, `Envío en marcha: ${personas(n)}.`)
            await recargar()
            // Cuando el servidor SMTP contesta, se dice qué ha aceptado (aceptado ≠ entregado en el buzón).
            const r = await primeraTanda
            if (!r.ok && r.error) avisar(false, r.error)
            else if (r.limite) avisar(false, 'Se ha llegado al límite diario de correos: el resto saldrá cuando haya hueco.')
            else if (r.enviados) avisar(true, `El servidor de correo ha aceptado ${r.enviados === 1 ? '1 mensaje' : `${r.enviados} mensajes`}${r.errores ? ` (${r.errores} con error)` : ''}.`)
            else if (r.errores) avisar(false, 'El servidor de correo rechazó el envío. Mira «Ver errores».')
            await recargar()
          }}
          alFallar={(t) => avisar(false, t)}
        />
      ) : (
        <Vacio icono="sobre">Cargando…</Vacio>
      )}
      <Enviados campanas={campanas} alCambiar={recargar} avisar={avisar} />
    </>
  )
}

// ───────────── Comprobar el servidor de correo ─────────────

/** Prueba la conexión y la autenticación con el SMTP de Hostinger sin enviar nada. */
function ComprobarSmtp() {
  const [estado, setEstado] = useState<{ ok: boolean; t: string } | 'probando' | null>(null)
  const comprobar = useCallback(async () => {
    setEstado('probando')
    const r = await R.correosComprobar()
    setEstado(
      r.ok
        ? { ok: true, t: `Conexión y autenticación correctas${r.servidor ? ` con ${r.servidor}` : ''}.` }
        : { ok: false, t: r.conexion ? `Conecta con el servidor, pero: ${r.error}` : (r.error ?? 'No se pudo comprobar el servidor de correo.') },
    )
  }, [])
  // Se comprueba al abrir la pantalla: si el envío real no funciona, se avisa antes de escribir nada.
  useEffect(() => {
    void comprobar()
  }, [comprobar])
  if (estado && estado !== 'probando' && !estado.ok)
    return (
      <p className="aviso-global correos-aviso-envio" role="alert">
        <span>
          <strong>Los correos no se están enviando de verdad.</strong> {estado.t} Lo que envíes se quedará en cola sin salir hasta que se arregle.
        </span>
        <button type="button" className="enlace pequeno" onClick={comprobar}>
          Volver a comprobar
        </button>
      </p>
    )
  return (
    <p className="sub correos-smtp" role="status">
      <button type="button" className="enlace pequeno" disabled={estado === 'probando'} onClick={comprobar}>
        {estado === 'probando' ? 'Comprobando…' : 'Comprobar servidor de correo'}
      </button>
      {estado && estado !== 'probando' && <span className={estado.ok ? 'correos-smtp-ok' : 'correos-smtp-error'}> {estado.t}</span>}
    </p>
  )
}

// ───────────── Nuevo mensaje ─────────────

function NuevoMensaje({ destinatarios, alEnviar, alFallar }: { destinatarios: Destinatario[]; alEnviar: (n: number, primeraTanda: Promise<R.RespuestaSmtp>) => Promise<void>; alFallar: (t: string) => void }) {
  const [asunto, setAsunto] = useState('')
  const [cuerpo, setCuerpo] = useState('')
  const [filtro, setFiltro] = useState<FiltroDestinatarios>('todos')
  const [bloqueadas, setBloqueadas] = useState(false)
  const [quitados, setQuitados] = useState<Set<string>>(new Set())
  const [lista, setLista] = useState(false)
  const [busca, setBusca] = useState('')
  const [confirmar, setConfirmar] = useState(false)
  const [enviando, setEnviando] = useState(false)
  const [vista, setVista] = useState(false)
  const [otras, setOtras] = useState('')

  const posibles = useMemo(() => candidatos(destinatarios, filtro, bloqueadas), [destinatarios, filtro, bloqueadas])
  const elegidos = useMemo(() => seleccionFinal(posibles, quitados), [posibles, quitados])
  const direcciones = useMemo(() => leerDirecciones(otras), [otras])
  // Las escritas a mano que ya están en la lista elegida no cuentan dos veces.
  const yaElegidas = useMemo(() => new Set(posibles.filter((d) => !quitados.has(d.id)).map((d) => d.email.toLowerCase())), [posibles, quitados])
  const nuevas = direcciones.validas.filter((d) => !yaElegidas.has(d))
  const total = elegidos.length + nuevas.length
  const errorDirecciones = direcciones.malas.length
    ? `No ${direcciones.malas.length === 1 ? 'es una dirección válida' : 'son direcciones válidas'}: ${direcciones.malas.slice(0, 3).join(', ')}${direcciones.malas.length > 3 ? '…' : ''}`
    : direcciones.validas.length > MAX_DIRECCIONES
      ? `Como mucho ${MAX_DIRECCIONES} direcciones escritas a mano por envío`
      : undefined
  const nBloqueadas = destinatarios.filter((d) => d.bloqueada).length
  const visibles = posibles.filter((d) => coincide(d, busca))
  const listo = asunto.trim() !== '' && cuerpo.trim() !== '' && total > 0 && !errorDirecciones && !enviando
  const ejemplo = posibles.find((d) => !quitados.has(d.id))

  const marcar = (id: string, si: boolean) =>
    setQuitados((q) => {
      const n = new Set(q)
      if (si) n.delete(id)
      else n.add(id)
      return n
    })
  const marcarVisibles = (si: boolean) =>
    setQuitados((q) => {
      const n = new Set(q)
      for (const d of visibles) {
        if (si) n.delete(d.id)
        else n.add(d.id)
      }
      return n
    })

  const enviar = async () => {
    setEnviando(true)
    try {
      const { primeraTanda } = await R.correosCrear(asunto, cuerpo, elegidos, direcciones.validas)
      const n = total
      setAsunto('')
      setCuerpo('')
      setOtras('')
      setQuitados(new Set())
      setLista(false)
      setConfirmar(false)
      setVista(false)
      await alEnviar(n, primeraTanda)
    } catch (e) {
      alFallar((e as Error).message)
    } finally {
      setEnviando(false)
    }
  }

  return (
    <section className="bloque correos-nuevo" aria-labelledby="correos-nuevo-tit">
      <h2 id="correos-nuevo-tit">Nuevo mensaje</h2>
      <Campo etiqueta="Asunto">
        <input value={asunto} maxLength={MAX_ASUNTO} placeholder="Ej.: Novedades en FutbolLab Jugadores" onChange={(e) => setAsunto(e.target.value)} />
      </Campo>
      <Campo etiqueta="Mensaje" ayuda="Escribe {nombre} donde quieras el nombre de cada persona. Deja una línea en blanco para separar párrafos.">
        <textarea rows={8} value={cuerpo} placeholder={'Hola {nombre},\n\nTe escribimos para…'} onChange={(e) => setCuerpo(e.target.value)} />
      </Campo>

      <h3 className="correos-et">Destinatarios</h3>
      <div className="segmentado correos-filtro" role="radiogroup" aria-label="Destinatarios">
        {FILTROS_DESTINATARIOS.map((f) => (
          <button type="button" key={f.id} role="radio" aria-checked={filtro === f.id} className={filtro === f.id ? 'on' : ''} onClick={() => setFiltro(f.id)}>
            {f.nombre}
          </button>
        ))}
      </div>
      <label className="check correos-bloqueadas">
        <input type="checkbox" checked={bloqueadas} onChange={(e) => setBloqueadas(e.target.checked)} /> Incluir cuentas bloqueadas{nBloqueadas > 0 && <span className="sub"> ({nBloqueadas})</span>}
      </label>

      <Campo etiqueta="Otras direcciones" error={errorDirecciones} ayuda="Opcional. Cualquier correo, aunque no tenga cuenta. Separa varias con comas.">
        <input type="text" inputMode="email" autoComplete="off" spellCheck={false} value={otras} placeholder="nombre@dominio.com" onChange={(e) => setOtras(e.target.value)} />
      </Campo>

      <div className="correos-recuento">
        <span className="crece">
          <strong>{total.toLocaleString('es-ES')}</strong> {total === 1 ? 'persona' : 'personas'}
          {quitados.size > 0 && elegidos.length < posibles.length && <span className="sub"> de {posibles.length + nuevas.length}</span>}
        </span>
        <button type="button" className="enlace" aria-expanded={lista} onClick={() => setLista((x) => !x)}>
          {lista ? 'Ocultar lista' : 'Ver y elegir'}
        </button>
      </div>

      {lista && (
        <div className="correos-lista">
          <div className="correos-lista-cab">
            <input className="buscar" type="search" value={busca} placeholder="Buscar por nombre o correo" aria-label="Buscar destinatarios" onChange={(e) => setBusca(e.target.value)} />
            <span className="correos-lista-todos">
              <button type="button" className="enlace pequeno" onClick={() => marcarVisibles(true)}>
                Marcar todos
              </button>
              <button type="button" className="enlace pequeno" onClick={() => marcarVisibles(false)}>
                Ninguno
              </button>
            </span>
          </div>
          {visibles.length === 0 ? (
            <p className="sub correos-lista-vacia">{posibles.length === 0 ? 'No hay nadie con este filtro.' : 'Nadie coincide con la búsqueda.'}</p>
          ) : (
            <ul className="correos-personas">
              {visibles.map((d) => (
                <li key={d.id}>
                  <label className="check">
                    <input type="checkbox" checked={!quitados.has(d.id)} onChange={(e) => marcar(d.id, e.target.checked)} />
                    <span className="crece">
                      <strong>{d.nombre}</strong>
                      <span className="sub">{d.email}</span>
                    </span>
                    {d.bloqueada && <span className="chip peligro">Bloqueada</span>}
                    <span className={`chip ${d.tipo === 'admin' ? 'admin' : 'neutro'}`}>{TIPO_DESTINATARIO[d.tipo]}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {asunto.trim() && cuerpo.trim() && (
        <div className="correos-vista">
          <button type="button" className="enlace pequeno" aria-expanded={vista} onClick={() => setVista((x) => !x)}>
            <Icon n="ojo" size={16} /> {vista ? 'Ocultar vista previa' : `Ver cómo le llega${ejemplo ? ` a ${ejemplo.nombre}` : ''}`}
          </button>
          {vista && <iframe className="correos-iframe" title="Vista previa del correo" sandbox="" srcDoc={htmlCorreo(asunto, cuerpo, ejemplo?.nombre)} />}
        </div>
      )}

      {confirmar ? (
        <div className="confirmar" role="alertdialog" aria-label="Confirmar envío">
          <p>
            Se enviará <strong>«{asunto.trim()}»</strong> a <strong>{personas(total)}</strong>. Una vez enviado, no se puede recuperar.
          </p>
          <div className="botones">
            <button type="button" className="btn" onClick={() => setConfirmar(false)} disabled={enviando}>
              Revisar
            </button>
            <button type="button" className="btn primario" onClick={enviar} disabled={!listo}>
              {enviando ? 'Enviando…' : 'Sí, enviar'}
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="btn primario ancho correos-enviar" disabled={!listo} onClick={() => setConfirmar(true)}>
          <Icon n="enviar" size={18} /> Enviar a {personas(total)}
        </button>
      )}
    </section>
  )
}

// ───────────── Enviados ─────────────

function Enviados({ campanas, alCambiar, avisar }: { campanas: Campana[] | null; alCambiar: () => Promise<void>; avisar: (ok: boolean, t: string) => void }) {
  return (
    <section className="bloque" aria-labelledby="correos-enviados-tit">
      <h2 id="correos-enviados-tit">Enviados</h2>
      {!campanas ? (
        <p className="sub">Cargando…</p>
      ) : campanas.length === 0 ? (
        <p className="sub correos-sin-envios">Todavía no se ha enviado ningún correo.</p>
      ) : (
        <ul className="correos-envios">
          {campanas.map((c) => (
            <Envio key={c.id} c={c} alCambiar={alCambiar} avisar={avisar} />
          ))}
        </ul>
      )}
    </section>
  )
}

function Envio({ c, alCambiar, avisar }: { c: Campana; alCambiar: () => Promise<void>; avisar: (ok: boolean, t: string) => void }) {
  const [errores, setErrores] = useState<ErrorEnvio[] | null>(null)
  const [verErrores, setVerErrores] = useState(false)
  const [ocupado, setOcupado] = useState(false)
  const [cancelar, setCancelar] = useState(false)
  const est = ESTADO_CAMPANA[c.estado]
  const hechos = c.enviados + c.errores
  const pct = c.total ? Math.round((hechos / c.total) * 100) : 0

  const accion = async (a: 'pausar' | 'reanudar' | 'reintentar' | 'cancelar', ok: string) => {
    setOcupado(true)
    try {
      await R.correosAccion(c.id, a)
      if (a === 'reintentar') {
        setVerErrores(false)
        setErrores(null)
      }
      setCancelar(false)
      avisar(true, ok)
      await alCambiar()
    } catch (e) {
      avisar(false, (e as Error).message)
    } finally {
      setOcupado(false)
    }
  }
  const abrirErrores = async () => {
    if (verErrores) return setVerErrores(false)
    setVerErrores(true)
    try {
      setErrores(await R.correosErrores(c.id))
    } catch (e) {
      avisar(false, (e as Error).message)
      setVerErrores(false)
    }
  }

  return (
    <li className="correos-envio">
      <div className="correos-envio-cab">
        <strong className="crece">{c.asunto}</strong>
        <span className={`chip ${est.clase}`}>{est.nombre}</span>
      </div>
      <p className="sub correos-cifras">{cifrasCampana(c)}</p>
      {c.estado === 'enviando' && (
        <div className="correos-barra" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`Enviado ${pct} %`}>
          <span style={{ width: `${pct}%` }} />
        </div>
      )}

      {cancelar ? (
        <div className="confirmar" role="alertdialog" aria-label="Confirmar cancelación">
          <p>Dejarán de enviarse los {c.pendientes} correos que faltan. Los ya enviados no se pueden recuperar.</p>
          <div className="botones">
            <button type="button" className="btn" onClick={() => setCancelar(false)}>
              Volver
            </button>
            <button type="button" className="btn peligro" disabled={ocupado} onClick={() => accion('cancelar', 'Envío cancelado.')}>
              Sí, cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="botones correos-acciones">
          {c.estado === 'enviando' && (
            <button type="button" className="btn" disabled={ocupado} onClick={() => accion('pausar', 'Envío pausado: no saldrá nada más hasta que lo reanudes.')}>
              Pausar
            </button>
          )}
          {c.estado === 'pausado' && (
            <button type="button" className="btn" disabled={ocupado} onClick={() => accion('reanudar', 'Envío reanudado.')}>
              Reanudar
            </button>
          )}
          {c.errores > 0 && (
            <button type="button" className="btn" aria-expanded={verErrores} onClick={abrirErrores}>
              {verErrores ? 'Ocultar errores' : 'Ver errores'}
            </button>
          )}
          {c.errores > 0 && c.estado !== 'cancelado' && (
            <button type="button" className="btn" disabled={ocupado} onClick={() => accion('reintentar', `Reintentando ${c.errores === 1 ? 'el correo con error' : `los ${c.errores} correos con error`}.`)}>
              Reintentar errores
            </button>
          )}
          {(c.estado === 'enviando' || c.estado === 'pausado') && c.pendientes > 0 && (
            <button type="button" className="enlace pequeno peligro-txt" onClick={() => setCancelar(true)}>
              Cancelar lo que falta
            </button>
          )}
        </div>
      )}

      {verErrores && (
        <div className="correos-errores">
          {!errores ? (
            <p className="sub">Cargando…</p>
          ) : (
            <ul>
              {errores.map((e) => (
                <li key={e.email}>
                  <strong>{e.nombre || e.email}</strong>
                  {e.nombre && <span className="sub"> · {e.email}</span>}
                  <span className="correos-error-motivo">{e.error}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </li>
  )
}
