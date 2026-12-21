// Ordenes ya creadas en Dropi (las que pasa un proveedor por ID): primero se
// REVISAN (estado en Dropi, si se pueden cancelar, a que pedido de LucidSales
// corresponden) y solo con confirmacion se cancelan las pendientes y, si se
// elige, se vuelven a subir (con otra transportadora si hace falta).
// Con guia generada Dropi no deja cancelar: esas quedan para hacer a mano.
import { useCallback, useEffect, useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { TRANSPORTADORAS } from "./ReglasEnvio";
import { useToast } from "./Toast";
import { useConfirmar } from "./Confirmar";

type Accion = "cancelar-y-subir" | "cancelar";
interface Fila {
  id: string;
  ok: boolean;
  motivo?: string;
  estado?: string;
  cancelable?: boolean;
  nombre?: string;
  telefono?: string;
  ciudad?: string;
  tienda?: string;
  transportadora?: string;
  guia?: string;
  pedido?: { id: string; numero?: number | string | null; estado?: number } | null;
  cancelada?: boolean;
  resultado?: string;
}
export interface FilaOp {
  id: string;
  ok: boolean;
  estado: string;
  nombre: string;
  telefono?: string;
  ciudad: string;
  transportadora: string;
  guia: string;
  pedido: { id: string; numero?: number | string | null; estado?: number | null } | null;
  cancelada: boolean;
  resultado: string;
  aSubir: boolean;
  subida?: { accion: string; detalle: string; ordenDropi?: string | null; final?: boolean };
}
export interface Operacion {
  ts: string;
  quien: string;
  accion: string;
  transportadora: number | null;
  transportadora2?: number | null;
  filas: FilaOp[];
  resumen: { canceladas: number; aSubir: number; subidos: number; pendientes: number; frenados: number; aMano: number; quitados?: number };
}

export function EstadoSubida({ f }: { f: FilaOp }) {
  if (!f.subida) return <span className="muted">{f.resultado || "—"}</span>;
  const s = f.subida;
  if (s.accion === "subido") return <span className="badge ok">✓ Subido{s.ordenDropi ? ` · orden ${s.ordenDropi}` : ""}</span>;
  if (s.accion === "no-subir") return <span className="badge">⛔ Quitado: no se sube</span>;
  if (s.accion === "en-cola") return <span className="badge">⏳ En cola para subir</span>;
  if (!s.final)
    return (
      <span>
        <span className="badge">⏳ Subiendo / reintentando</span> <span className="muted small">{s.detalle}</span>
      </span>
    );
  return (
    <span>
      <span className="badge warn">⚠ No se subió ({s.accion})</span> <span className="muted small">{s.detalle}</span>
    </span>
  );
}

interface Respuesta {
  ok: boolean;
  accion: string;
  filas: Fila[];
  resumen: { total: number; encontradas: number; cancelables: number; conPedido: number; canceladas: number; aSubir: number };
}

export function OrdenesDropi() {
  const toast = useToast();
  const confirmar = useConfirmar();
  const [texto, setTexto] = useState("");
  const [accion, setAccion] = useState<Accion>("cancelar-y-subir");
  const [transportadora, setTransportadora] = useState<number | "">("");
  // segunda opcion: entre las dos se elige la de flete mas barato
  const [transportadora2, setTransportadora2] = useState<number | "">("");
  const [revision, setRevision] = useState<Respuesta | null>(null);
  const [resultado, setResultado] = useState<Respuesta | null>(null);
  const [confirmo, setConfirmo] = useState(false);
  const [trabajando, setTrabajando] = useState<string | null>(null);
  const ids = [...new Set(texto.split(/[^\d]+/).filter((x) => x.length >= 5))];
  const [abierto, setAbierto] = useState(false);
  const [ops, setOps] = useState<Operacion[] | null>(null);
  const cargarOps = useCallback(() => {
    backend<{ ok: boolean; operaciones: Operacion[] }>("/api/subida/dropi-ordenes")
      .then((r) => setOps(r.operaciones ?? []))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (abierto) cargarOps();
  }, [abierto, cargarOps]);
  // mientras haya pedidos subiendo, se actualiza solo
  const hayPendientes = Boolean(ops?.some((o) => o.resumen.pendientes));
  const [quitando, setQuitando] = useState(false);
  const quitar = async (filas: FilaOp[]) => {
    const pedidos = filas.map((f) => String(f.pedido?.id ?? "")).filter(Boolean);
    if (!pedidos.length) return;
    const uno = filas.length === 1 ? filas[0] : null;
    const ok = await confirmar({
      titulo: uno ? `¿No subir el pedido #${uno.pedido?.numero ?? uno.pedido?.id}?` : `¿No subir estos ${pedidos.length} pedidos?`,
      mensaje: uno
        ? `${uno.nombre || "El cliente"}${uno.ciudad ? ` (${uno.ciudad})` : ""} sale de «volver a subir»: Zunto ya no lo intentará subir a Dropi. Si lo necesitas después, súbelo a mano.`
        : `Salen de «volver a subir» y Zunto ya no los intentará subir a Dropi. Los que ya se subieron no cambian.`,
      confirmar: uno ? "Sí, no subir" : `Sí, no subir ${pedidos.length}`,
      cancelar: "Dejarlo",
      peligro: true,
      icono: "⛔",
    });
    if (!ok) return;
    setQuitando(true);
    try {
      const r = await backend<{ ok: boolean; quitados: number; yaSubidos: string[] }>("/api/subida/dropi-ordenes/quitar", { method: "POST", body: { ids: pedidos } });
      toast.success(`${r.quitados} quitado(s)${r.yaSubidos.length ? ` · ${r.yaSubidos.length} ya estaban subidos` : ""}`);
      cargarOps();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setQuitando(false);
    }
  };
  const pendientesDe = (op: Operacion) => op.filas.filter((f) => f.subida && !f.subida.final && f.pedido?.id);
  useEffect(() => {
    if (!abierto || !hayPendientes) return;
    const t = setInterval(cargarOps, 10000);
    return () => clearInterval(t);
  }, [abierto, hayPendientes, cargarOps]);

  const llamar = async (tipo: "revisar" | Accion) => {
    setTrabajando(tipo);
    try {
      const r = await backend<Respuesta>("/api/subida/dropi-ordenes", {
        method: "POST",
        body: { ids, accion: tipo, transportadora: transportadora || null, transportadora2: (transportadora && transportadora2) || null, confirmo: tipo !== "revisar" },
      });
      if (tipo === "revisar") {
        setRevision(r);
        setResultado(null);
      } else {
        setResultado(r);
        setConfirmo(false);
        cargarOps();
        toast.success(`${r.resumen.canceladas} cancelada(s) en Dropi${r.resumen.aSubir ? ` · ${r.resumen.aSubir} se están volviendo a subir` : ""}`);
      }
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setTrabajando(null);
    }
  };

  const tabla = (r: Respuesta, final: boolean) => (
    <div className="ordenes-dropi-tabla">
      <p className="small">
        {r.resumen.total} orden(es) · {r.resumen.encontradas} en tu cuenta de Dropi · {r.resumen.cancelables} se pueden cancelar (pendientes) ·{" "}
        {r.resumen.conPedido} con su pedido en LucidSales
        {final ? ` · ${r.resumen.canceladas} canceladas · ${r.resumen.aSubir} a volver a subir` : ""}
      </p>
      <table className="tabla">
        <thead>
          <tr>
            <th>ID Dropi</th>
            <th>Estado en Dropi</th>
            <th>Cliente</th>
            <th>Pedido LucidSales</th>
            <th>{final ? "Resultado" : "¿Se puede?"}</th>
          </tr>
        </thead>
        <tbody>
          {r.filas.map((f) => (
            <tr key={f.id} className={!f.ok ? "mal" : f.cancelable || f.cancelada ? "bien" : "aviso"}>
              <td>{f.id}</td>
              <td>
                {f.ok ? f.estado : <span className="muted">{f.motivo}</span>}
                {f.guia ? <span className="muted small"> · guía {f.guia}</span> : null}
                {f.transportadora ? <span className="muted small"> · {f.transportadora}</span> : null}
              </td>
              <td>
                {f.nombre}
                {f.ciudad ? <span className="muted small"> · {f.ciudad}</span> : null}
                {f.telefono ? <div className="small">📞 {f.telefono}</div> : null}
              </td>
              <td>
                {f.pedido?.id ? (
                  <a href={`/pedidos/${f.pedido.id}`} target="_blank" rel="noreferrer">
                    #{f.pedido.numero ?? f.pedido.id}
                  </a>
                ) : (
                  <span className="muted">no encontrado</span>
                )}
                {f.pedido?.estado === 1 ? <span className="muted small"> (cancelado en LucidSales)</span> : null}
              </td>
              <td className="small">
                {final ? f.resultado ?? "—" : !f.ok ? "—" : f.cancelable ? "✓ se puede cancelar" : `✕ en «${f.estado}»: a mano`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const nTrans1 = TRANSPORTADORAS.find(([i]) => i === transportadora)?.[1];
  const nTrans2 = transportadora2 ? TRANSPORTADORAS.find(([i]) => i === transportadora2)?.[1] : undefined;
  const nTrans = nTrans1 && nTrans2 ? `${nTrans1} o ${nTrans2} (la de flete más barato)` : nTrans1;
  const cancelables = revision?.resumen.cancelables ?? 0;

  return (
    <details className="card ordenes-dropi" onToggle={(e) => setAbierto((e.target as HTMLDetailsElement).open)}>
      <summary className="card-title">🧾 Órdenes en Dropi: cancelar, volver a subir o cambiar transportadora</summary>
      <p className="muted small">
        Pega los <strong>ID de las órdenes de Dropi</strong> (como te los pasa el proveedor; también sirve pegar la columna ID del Excel).
        Primero se revisan sin tocar nada. Dropi solo deja cancelar las que están <strong>PENDIENTE</strong>: las que ya tienen guía
        quedan marcadas para que las hagas a mano.
      </p>
      <textarea
        rows={5}
        value={texto}
        onChange={(e) => {
          setTexto(e.target.value);
          setRevision(null);
          setResultado(null);
        }}
        placeholder={"100537240\n100537068\n…"}
      />
      <div className="row gap wrap">
        <label>
          <span className="muted small">Qué hacer</span>
          <select value={accion} onChange={(e) => setAccion(e.target.value as Accion)}>
            <option value="cancelar-y-subir">Cancelar y volver a subir</option>
            <option value="cancelar">Solo cancelar</option>
          </select>
        </label>
        {accion === "cancelar-y-subir" ? (
          <label>
            <span className="muted small">Transportadora al volver a subir</span>
            <select
              value={transportadora}
              onChange={(e) => {
                const v = e.target.value ? Number(e.target.value) : "";
                setTransportadora(v);
                if (!v || v === transportadora2) setTransportadora2("");
              }}
            >
              <option value="">La de siempre (tus reglas de envío)</option>
              {TRANSPORTADORAS.map(([i, n]) => (
                <option key={i} value={i}>
                  Solo {n}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {accion === "cancelar-y-subir" && transportadora ? (
          <label>
            <span className="muted small">Segunda transportadora (opcional)</span>
            <select value={transportadora2} onChange={(e) => setTransportadora2(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Ninguna</option>
              {TRANSPORTADORAS.filter(([i]) => i !== transportadora).map(([i, n]) => (
                <option key={i} value={i}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button type="button" className="btn" disabled={!ids.length || Boolean(trabajando)} onClick={() => void llamar("revisar")}>
          {trabajando === "revisar" ? "Revisando…" : `1. Revisar ${ids.length || ""} orden(es)`}
        </button>
      </div>
      {revision && !resultado ? (
        <>
          {tabla(revision, false)}
          {cancelables ? (
            <div className="ordenes-dropi-confirmar">
              <label className="check-linea">
                <input type="checkbox" checked={confirmo} onChange={(e) => setConfirmo(e.target.checked)} />
                Entiendo que se van a <strong>cancelar en Dropi {cancelables} orden(es)</strong> pendientes (no se puede deshacer)
                {accion === "cancelar-y-subir"
                  ? ` y que sus pedidos se vuelven a subir${nTrans ? ` solo con ${nTrans}` : ""}, con todas las validaciones (si la dirección es una oficina de Interrapidísimo, va por Inter)`
                  : ""}
                .
              </label>
              <button type="button" className="btn primary" disabled={!confirmo || Boolean(trabajando)} onClick={() => void llamar(accion)}>
                {trabajando && trabajando !== "revisar" ? "Trabajando…" : accion === "cancelar" ? `2. Cancelar ${cancelables}` : `2. Cancelar ${cancelables} y volver a subir`}
              </button>
            </div>
          ) : (
            <p className="banner warn">Ninguna se puede cancelar desde aquí (no están pendientes o no son de tu cuenta de Dropi).</p>
          )}
        </>
      ) : null}
      {resultado ? tabla(resultado, true) : null}
      {ops && ops.length ? (
        <div className="ordenes-dropi-historial">
          <h4>Cómo terminaron las últimas operaciones{hayPendientes ? " (se actualiza solo)" : ""}</h4>
          {ops.map((op, i) => {
            const nT1 = TRANSPORTADORAS.find(([n]) => n === op.transportadora)?.[1];
            const nT2 = op.transportadora2 ? TRANSPORTADORAS.find(([n]) => n === op.transportadora2)?.[1] : undefined;
            const nT = nT1 && nT2 ? `${nT1} o ${nT2} (la más barata)` : nT1;
            return (
              <details key={op.ts} open={i === 0}>
                <summary>
                  <strong>{new Date(op.ts).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" })}</strong>
                  {op.quien ? ` · ${op.quien}` : ""} · {op.accion === "cancelar" ? "Solo cancelar" : op.accion === "volver-a-subir" ? `Volver a subir${nT ? ` con ${nT}` : ""}` : `Cancelar y volver a subir${nT ? ` con ${nT}` : ""}`} ·{" "}
                  {op.resumen.canceladas} cancelada(s)
                  {op.resumen.aSubir
                    ? ` · ${op.resumen.subidos} de ${op.resumen.aSubir} subida(s)${op.resumen.pendientes ? ` · ${op.resumen.pendientes} en proceso` : ""}${op.resumen.frenados ? ` · ${op.resumen.frenados} sin subir` : ""}`
                    : ""}
                  {op.resumen.quitados ? ` · ${op.resumen.quitados} quitado(s)` : ""}
                  {op.resumen.aMano ? ` · ${op.resumen.aMano} para hacer a mano` : ""}
                </summary>
                {pendientesDe(op).length ? (
                  <button className="btn secondary" disabled={quitando} onClick={() => void quitar(pendientesDe(op))}>
                    ⛔ No subir los {pendientesDe(op).length} que siguen pendientes
                  </button>
                ) : null}
                <table className="tabla">
                  <thead>
                    <tr>
                      <th>ID Dropi</th>
                      <th>Cliente</th>
                      <th>Pedido LucidSales</th>
                      <th>Cancelación</th>
                      <th>Nueva subida</th>
                    </tr>
                  </thead>
                  <tbody>
                    {op.filas.map((f) => (
                      <tr key={f.id} className={f.subida?.accion === "subido" ? "bien" : !f.ok || (f.subida?.final && f.subida.accion !== "subido") ? "mal" : "aviso"}>
                        <td>{f.id}</td>
                        <td>
                          {f.nombre}
                          {f.ciudad ? <span className="muted small"> · {f.ciudad}</span> : null}
                          {f.telefono ? <div className="small">📞 {f.telefono}</div> : null}
                        </td>
                        <td>
                          {f.pedido?.id ? (
                            <a href={`/pedidos/${f.pedido.id}`} target="_blank" rel="noreferrer">
                              #{f.pedido.numero ?? f.pedido.id}
                            </a>
                          ) : (
                            <span className="muted">no encontrado</span>
                          )}
                        </td>
                        <td className="small">{f.cancelada ? "✓ cancelada" : f.resultado.split(";")[0] || "—"}</td>
                        <td className="small">
                          {f.subida ? <EstadoSubida f={f} /> : <span className="muted">{f.cancelada ? f.resultado.split(";").slice(1).join(";").trim() || "—" : "—"}</span>}
                          {f.subida && !f.subida.final && f.pedido?.id ? (
                            <button className="btn secondary" disabled={quitando} onClick={() => void quitar([f])} title="No subir este pedido">
                              ⛔ No subir
                            </button>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            );
          })}
        </div>
      ) : null}
    </details>
  );
}
