// Novedades de Dropi: las ordenes que la transportadora dejo en NOVEDAD.
// Parte 1: llegan por aviso de API (o con el boton), se clasifican y se muestra la
// solucion sugerida entre las que Dropi permite para cada una, con el tiempo
// que queda antes de la devolucion (24–48 h).
import { useCallback, useEffect, useMemo, useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { ErrorBanner, PageHeader, Spinner } from "../components/ui";
import { useToast } from "../components/Toast";
import { useConfirmar } from "../components/Confirmar";
import { useInboxBot } from "../lib/botInbox";
import { ConfigSolucion, PuntosDropLista, SolucionNovedad, type NovedadSol, type PuntoDrop } from "../components/NovedadSolucion";

interface Opcion {
  id: number;
  descripcion: string;
  id_componente: number;
  nombre_componente: string;
}
interface Novedad extends NovedadSol {
  id: string;
  guia: string;
  transportadora: string;
  cliente: string;
  telefono: string;
  ciudad: string;
  departamento: string;
  direccion: string;
  novedad: string;
  aclaracion: string;
  desde: string | null;
  tipo: string;
  opciones: Opcion[];
  sugerida: { principal: Opcion | null; puntoDrop: Opcion | null };
  solucionadaEnDropi: boolean;
  pedidoLucid?: string;
  pendienteDetalle?: boolean;
  falla?: string;
  reintentoDetalle?: string;
  aviso?: { ts: string; ok: boolean; texto: string; detalle?: string };
  estado: string;
  horas: number | null;
  quedan: number | null;
}
interface Respuesta {
  ok: boolean;
  ultima: string | null;
  corriendo: boolean;
  filas: Novedad[];
  rango?: { min: string; max: string };
}

const TIPOS: Record<string, string> = {
  direccion: "Dirección",
  ausente: "No lo encontraron",
  fecha: "Otra fecha / recaudo",
  cancelado: "Cancelado / rechazado",
  cobertura: "Sin cobertura",
  otro: "Otra",
};

interface ConfigAviso {
  novedadFlowId?: string;
  novedadFieldId?: string;
  novedadAuto?: boolean;
  tokenConfigurado?: boolean;
}

function AvisoCliente() {
  const toast = useToast();
  const [c, setC] = useState<ConfigAviso | null>(null);
  const [flujo, setFlujo] = useState("");
  const [campo, setCampo] = useState("");
  const [auto, setAuto] = useState(false);
  const [guardando, setGuardando] = useState(false);
  useEffect(() => {
    backend<{ ok: boolean; config: ConfigAviso | null }>("/api/lucidbot/config")
      .then((r) => {
        const x = r.config ?? {};
        setC(x);
        setFlujo(x.novedadFlowId ?? "");
        setCampo(x.novedadFieldId ?? "");
        setAuto(Boolean(x.novedadAuto));
      })
      .catch(() => setC({}));
  }, []);
  const guardar = async () => {
    setGuardando(true);
    try {
      const r = await backend<{ ok: boolean; config: ConfigAviso }>("/api/lucidbot/config", {
        method: "PUT",
        body: { novedadFlowId: flujo.trim(), novedadFieldId: campo.trim(), novedadAuto: auto },
      });
      setC(r.config);
      toast.success("Guardado");
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setGuardando(false);
    }
  };
  if (!c) return null;
  const listo = Boolean(c.novedadFlowId && c.novedadFieldId);
  return (
    <details className="card" open={!listo}>
      <summary className="card-title">
        💬 Aviso al cliente por Lucid Bot {listo ? (c.novedadAuto ? "· automático" : "· manual") : "· sin configurar"}
      </summary>
      <p className="muted small">
        Zunto escribe la novedad en palabras simples en el campo del contacto (la variable {"{{2}}"} de la plantilla) y dispara el
        flujo que manda la plantilla. El nombre ({"{{1}}"}) lo pone el flujo con el nombre del contacto.
      </p>
      {!c.tokenConfigurado ? <p className="banner warn">Falta el X-ACCESS-TOKEN de Lucid Bot (Ajustes → Lucid Bot).</p> : null}
      <div className="row gap wrap">
        <label>
          <span className="muted small">ID del flujo de la plantilla</span>
          <input value={flujo} onChange={(e) => setFlujo(e.target.value)} placeholder="Ej. 123456" inputMode="numeric" />
        </label>
        <label>
          <span className="muted small">ID del campo donde va la novedad ({"{{2}}"})</span>
          <input value={campo} onChange={(e) => setCampo(e.target.value)} placeholder="Ej. 654321" />
        </label>
        <label className="check-linea">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Avisar solo apenas llegue la novedad
        </label>
        <button className="btn" onClick={guardar} disabled={guardando}>
          {guardando ? "Guardando…" : "Guardar"}
        </button>
      </div>
    </details>
  );
}

const hace = (iso: string | null) => (iso ? new Date(iso).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" }) : "nunca");

function Quedan({ n }: { n: Novedad }) {
  if (n.estado === "cerrada") return <span className="badge">Cerrada</span>;
  if (n.solucionadaEnDropi) return <span className="badge ok">Solucionada</span>;
  if (n.quedan === null) return <span className="muted">—</span>;
  const cls = n.quedan <= 0 ? "badge danger" : n.quedan <= 18 ? "badge warn" : "badge";
  return <span className={cls}>{n.quedan <= 0 ? `Vencida (${Math.round(n.horas ?? 0)} h)` : `Quedan ${Math.round(n.quedan)} h`}</span>;
}

export function NovedadesPage() {
  const toast = useToast();
  const confirmar = useConfirmar();
  const inbox = useInboxBot();
  const [r, setR] = useState<Respuesta | null>(null);
  const [error, setError] = useState("");
  const [trayendo, setTrayendo] = useState(false);
  const [tipo, setTipo] = useState("");
  const [verCerradas, setVerCerradas] = useState(false);

  const cargar = useCallback(() => {
    backend<Respuesta>("/api/novedades")
      .then((x) => {
        setR(x);
        setError("");
      })
      .catch((e) => setError(errMsg(e)));
  }, []);
  useEffect(cargar, [cargar]);
  const [puntos, setPuntos] = useState<PuntoDrop[]>([]);
  const cargarPuntos = useCallback(() => {
    backend<{ ok: boolean; puntos: PuntoDrop[] }>("/api/novedades/puntos")
      .then((x) => setPuntos(x.puntos ?? []))
      .catch(() => {});
  }, []);
  useEffect(cargarPuntos, [cargarPuntos]);

  const [avisando, setAvisando] = useState<string | null>(null);
  const [releyendo, setReleyendo] = useState<string | null>(null);
  const releer = async (id: string) => {
    setReleyendo(id);
    try {
      const x = await backend<{ ok: boolean; detalle?: string }>("/api/novedades/releer", { method: "POST", body: { id } });
      if (x.ok) toast.success(x.detalle ?? "Listo");
      else toast.error(x.detalle ?? "Dropi no devolvió la orden");
      cargar();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setReleyendo(null);
    }
  };
  const [marcadas, setMarcadas] = useState<Set<string>>(new Set());
  const eliminar = async (ids: string[]) => {
    if (!ids.length) return;
    const ok = await confirmar({
      titulo: ids.length === 1 ? `¿Quitar la novedad ${ids[0]} de la lista?` : `¿Quitar ${ids.length} novedades de la lista?`,
      mensaje: "Solo sale de la lista de Zunto: en Dropi la novedad sigue igual.",
      confirmar: "Sí, quitar",
      cancelar: "Dejarla",
      peligro: true,
      icono: "🗑",
    });
    if (!ok) return;
    try {
      const x = await backend<{ ok: boolean; borradas: number }>("/api/novedades/eliminar", { method: "POST", body: { ids } });
      toast.success(`${x.borradas} eliminada(s)`);
      setMarcadas(new Set());
      cargar();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const marcar = (id: string) =>
    setMarcadas((m) => {
      const n = new Set(m);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const avisar = async (id: string) => {
    setAvisando(id);
    try {
      const x = await backend<{ ok: boolean; detalle?: string }>("/api/novedades/avisar", { method: "POST", body: { id } });
      if (x.ok) toast.success("Aviso enviado al cliente");
      else toast.error(x.detalle ?? "No se pudo enviar");
      cargar();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setAvisando(null);
    }
  };

  const traer = async () => {
    setTrayendo(true);
    try {
      const x = await backend<{ ok: boolean; total?: number; nuevas?: number; detalle?: string }>("/api/novedades/sincronizar", { method: "POST", body: {} });
      if (x.ok) toast.success(`${x.total} en novedad (${x.nuevas} nuevas)`);
      else toast.error(x.detalle ?? "No se pudieron traer");
      cargar();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setTrayendo(false);
    }
  };

  const abiertas = useMemo(() => (r?.filas ?? []).filter((n) => n.estado !== "cerrada"), [r]);
  const conteo = useMemo(() => {
    const c: Record<string, number> = {};
    for (const n of abiertas) c[n.tipo] = (c[n.tipo] ?? 0) + 1;
    return c;
  }, [abiertas]);
  const paraTi = (n: Novedad) => n.estado === "revisar" || n.estado === "propuesta";
  const filas = (r?.filas ?? []).filter(
    (n) => (verCerradas || n.estado !== "cerrada") && (!tipo || (tipo === "para-ti" ? paraTi(n) : n.tipo === tipo)),
  );
  const nParaTi = abiertas.filter(paraTi).length;
  const urgentes = abiertas.filter((n) => !n.solucionadaEnDropi && n.quedan !== null && n.quedan <= 18).length;

  return (
    <div className="page novedades">
      <PageHeader
        title="Novedades de Dropi"
        subtitle={`Última revisión: ${hace(r?.ultima ?? null)} · llegan solas por aviso (API)`}
        actions={
          <button className="btn" onClick={traer} disabled={trayendo}>
            {trayendo ? "Trayendo…" : "Traer ahora"}
          </button>
        }
      />
      <ErrorBanner error={error} />
      <AvisoCliente />
      <ConfigSolucion alCambiar={cargar} />
      <PuntosDropLista puntos={puntos} alCambiar={cargarPuntos} />
      {!r && !error ? <Spinner /> : null}
      {r ? (
        <>
          <div className="card row wrap" style={{ gap: 8 }}>
            {nParaTi ? (
              <button className={`btn ${tipo === "para-ti" ? "" : "danger"}`} onClick={() => setTipo("para-ti")}>
                Para ti ({nParaTi})
              </button>
            ) : null}
            <button className={`btn ${tipo === "" ? "" : "secondary"}`} onClick={() => setTipo("")}>
              Todas ({abiertas.length})
            </button>
            {Object.entries(TIPOS).map(([k, v]) =>
              conteo[k] ? (
                <button key={k} className={`btn ${tipo === k ? "" : "secondary"}`} onClick={() => setTipo(k)}>
                  {v} ({conteo[k]})
                </button>
              ) : null,
            )}
            <span className="muted small" style={{ marginLeft: "auto" }}>
              {urgentes ? `⚠️ ${urgentes} con menos de 18 h` : null}
            </span>
            {marcadas.size ? (
              <button className="btn danger" onClick={() => void eliminar([...marcadas])}>
                Eliminar {marcadas.size} seleccionada(s)
              </button>
            ) : null}
            <label className="small">
              <input type="checkbox" checked={verCerradas} onChange={(e) => setVerCerradas(e.target.checked)} /> Ver cerradas
            </label>
          </div>
          {!filas.length ? (
            <p className="muted">{r.ultima ? "No hay novedades abiertas." : "Aún no se han traído: dale a «Traer ahora»."}</p>
          ) : (
            <div className="card table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={filas.length > 0 && filas.every((n) => marcadas.has(n.id))}
                        onChange={(e) => setMarcadas(e.target.checked ? new Set(filas.map((n) => n.id)) : new Set())}
                        aria-label="Seleccionar todas"
                      />
                    </th>
                    <th>Plazo</th>
                    <th>Orden / guía</th>
                    <th>Cliente</th>
                    <th>Novedad</th>
                    <th>Solución</th>
                    <th>Cliente avisado</th>
                  </tr>
                </thead>
                <tbody>
                  {filas.map((n) => (
                    <tr key={n.id}>
                      <td>
                        <input type="checkbox" checked={marcadas.has(n.id)} onChange={() => marcar(n.id)} aria-label={`Seleccionar ${n.id}`} />
                      </td>
                      <td>
                        <Quedan n={n} />
                      </td>
                      <td>
                        <div>{n.id}</div>
                        {n.pedidoLucid ? (
                          <a className="small" href={`/pedidos/${n.pedidoLucid}`} target="_blank" rel="noreferrer">
                            pedido {n.pedidoLucid}
                          </a>
                        ) : null}
                        <div className="muted small">
                          {n.guia} · {n.transportadora}
                        </div>
                      </td>
                      <td>
                        <div>{n.cliente}</div>
                        <div className="muted small">
                          {n.telefono} · {n.ciudad}
                          {n.departamento ? `, ${n.departamento}` : ""}
                        </div>
                        {(() => {
                          const tel = String(n.telefono ?? "").replace(/\D/g, "");
                          const url = tel ? inbox(tel.length === 10 ? `57${tel}` : tel) : null;
                          return url ? (
                            <a className="btn secondary small" href={url} target="_blank" rel="noreferrer" title="Abrir la conversación en Lucid Bot">
                              💬 Ver chat
                            </a>
                          ) : null;
                        })()}
                      </td>
                      <td>
                        <div>
                          <strong>{TIPOS[n.tipo] ?? n.tipo}</strong>
                        </div>
                        <div className="small">{n.novedad}</div>
                        {n.pendienteDetalle ? (
                          <div className="banner warn small" style={{ marginTop: 6 }}>
                            No se pudo leer esta orden en Dropi{n.falla ? `: ${n.falla}` : ""}. Se vuelve a intentar cada 30 min
                            {n.reintentoDetalle ? ` (último: ${hace(n.reintentoDetalle)})` : ""}.{" "}
                            <button className="btn secondary" disabled={releyendo === n.id} onClick={() => void releer(n.id)}>
                              {releyendo === n.id ? "Leyendo…" : "Leer ya"}
                            </button>
                          </div>
                        ) : null}
                        {n.aclaracion ? <div className="muted small">{n.aclaracion}</div> : null}
                      </td>
                      <td>
                        <SolucionNovedad n={n} rango={r.rango ?? null} puntos={puntos} alCambiar={cargar} />
                        <details className="small">
                          <summary className="muted">Opciones de Dropi ({n.opciones.length})</summary>
                          <ul>
                            {n.opciones.map((o) => (
                              <li key={o.id}>{o.descripcion}</li>
                            ))}
                          </ul>
                        </details>
                      </td>
                      <td className="small">
                        {n.aviso ? (
                          <div>
                            {n.aviso.ok ? <span className="badge ok">✓ {hace(n.aviso.ts)}</span> : <span className="badge danger">✕ {n.aviso.detalle}</span>}
                          </div>
                        ) : null}
                        {n.estado !== "cerrada" ? (
                          <button className="btn secondary" disabled={avisando === n.id} onClick={() => void avisar(n.id)}>
                            {avisando === n.id ? "Enviando…" : n.aviso?.ok ? "Volver a avisar" : "Avisar"}
                          </button>
                        ) : null}{" "}
                        <button className="btn secondary" title="Quitar de la lista (en Dropi no cambia nada)" onClick={() => void eliminar([n.id])}>
                          🗑
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      ) : null}
    </div>
  );
}
