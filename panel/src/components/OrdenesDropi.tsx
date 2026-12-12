// Ordenes ya creadas en Dropi (las que pasa un proveedor por ID): primero se
// REVISAN (estado en Dropi, si se pueden cancelar, a que pedido de LucidSales
// corresponden) y solo con confirmacion se cancelan las pendientes y, si se
// elige, se vuelven a subir (con otra transportadora si hace falta).
// Con guia generada Dropi no deja cancelar: esas quedan para hacer a mano.
import { useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { TRANSPORTADORAS } from "./ReglasEnvio";
import { useToast } from "./Toast";

type Accion = "cancelar-y-subir" | "cancelar";
interface Fila {
  id: string;
  ok: boolean;
  motivo?: string;
  estado?: string;
  cancelable?: boolean;
  nombre?: string;
  ciudad?: string;
  tienda?: string;
  transportadora?: string;
  guia?: string;
  pedido?: { id: string; numero?: number | string | null; estado?: number } | null;
  cancelada?: boolean;
  resultado?: string;
}
interface Respuesta {
  ok: boolean;
  accion: string;
  filas: Fila[];
  resumen: { total: number; encontradas: number; cancelables: number; conPedido: number; canceladas: number; aSubir: number };
}

export function OrdenesDropi() {
  const toast = useToast();
  const [texto, setTexto] = useState("");
  const [accion, setAccion] = useState<Accion>("cancelar-y-subir");
  const [transportadora, setTransportadora] = useState<number | "">("");
  const [revision, setRevision] = useState<Respuesta | null>(null);
  const [resultado, setResultado] = useState<Respuesta | null>(null);
  const [confirmo, setConfirmo] = useState(false);
  const [trabajando, setTrabajando] = useState<string | null>(null);
  const ids = [...new Set(texto.split(/[^\d]+/).filter((x) => x.length >= 5))];

  const llamar = async (tipo: "revisar" | Accion) => {
    setTrabajando(tipo);
    try {
      const r = await backend<Respuesta>("/api/subida/dropi-ordenes", {
        method: "POST",
        body: { ids, accion: tipo, transportadora: transportadora || null, confirmo: tipo !== "revisar" },
      });
      if (tipo === "revisar") {
        setRevision(r);
        setResultado(null);
      } else {
        setResultado(r);
        setConfirmo(false);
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

  const nTrans = TRANSPORTADORAS.find(([i]) => i === transportadora)?.[1];
  const cancelables = revision?.resumen.cancelables ?? 0;

  return (
    <details className="card ordenes-dropi">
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
            <select value={transportadora} onChange={(e) => setTransportadora(e.target.value ? Number(e.target.value) : "")}>
              <option value="">La de siempre (tus reglas de envío)</option>
              {TRANSPORTADORAS.map(([i, n]) => (
                <option key={i} value={i}>
                  Solo {n}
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
                  ? ` y que sus pedidos se vuelven a subir${nTrans ? ` solo con ${nTrans}` : ""}, con todas las validaciones`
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
    </details>
  );
}
