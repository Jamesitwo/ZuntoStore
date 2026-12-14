// Novedades de Dropi, parte 2 (panel): la solucion de cada novedad (lo que
// respondio el cliente, la propuesta de Zunto, resolver a mano), la
// configuracion de "resolver solo" y la lista propia de puntos Drop.
import { useEffect, useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { useToast } from "./Toast";
import { useConfirmar } from "./Confirmar";

export interface OpcionDropi {
  id: number;
  descripcion: string;
  id_componente: number;
}
export interface NovedadSol {
  id: string;
  ciudad: string;
  departamento: string;
  estado: string;
  opciones: OpcionDropi[];
  sugerida: { principal: OpcionDropi | null; puntoDrop: OpcionDropi | null };
  respuesta?: { ts: string; texto: string; interpretacion?: { resumen?: string } };
  propuesta?: { tipo: string; fecha?: string; direccion?: string; detalle?: string } | null;
  revisar?: string | null;
  solucion?: { ts: string; tipo: string; opcion: string; fecha?: string; direccion?: string; quien?: string };
  historia?: Array<{ ts: string; texto: string }>;
}
export interface PuntoDrop {
  departamento: string;
  municipio: string;
  nombre: string;
  direccion: string;
}

const TIPOS_SOL: Array<{ tipo: string; label: string; ids: number[] }> = [
  { tipo: "fecha", label: "Otra fecha", ids: [13] },
  { tipo: "direccion", label: "Nueva dirección", ids: [15] },
  { tipo: "corregir", label: "Completar / corregir dirección", ids: [24] },
  { tipo: "punto", label: "Punto Drop", ids: [12] },
  { tipo: "devolucion", label: "Devolución", ids: [8] },
];
const nombreTipo = (t: string) => TIPOS_SOL.find((x) => x.tipo === t)?.label ?? t;
const corto = (iso: string) => new Date(iso).toLocaleString("es-CO", { dateStyle: "short", timeStyle: "short" });
const norm = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

export const ESTADOS: Record<string, [string, string]> = {
  nueva: ["Nueva", "badge"],
  avisada: ["Esperando al cliente", "badge"],
  respondio: ["Respondió", "badge"],
  propuesta: ["Propuesta lista", "badge warn"],
  revisar: ["Para ti", "badge danger"],
  solucionada: ["Solucionada", "badge ok"],
  cerrada: ["Cerrada", "badge"],
};

export function SolucionNovedad({ n, rango, puntos, alCambiar }: { n: NovedadSol; rango: { min: string; max: string } | null; puntos: PuntoDrop[]; alCambiar: () => void }) {
  const toast = useToast();
  const confirmar = useConfirmar();
  const [abierto, setAbierto] = useState(false);
  const permitidos = TIPOS_SOL.filter((t) => t.ids.some((id) => n.opciones.some((o) => o.id === id)));
  const [tipo, setTipo] = useState(permitidos[0]?.tipo ?? "");
  const [fecha, setFecha] = useState(rango?.min ?? "");
  const [direccion, setDireccion] = useState("");
  const [detalle, setDetalle] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const puntosAqui = puntos.filter((p) => norm(p.municipio) === norm(n.ciudad) && (!p.departamento || !n.departamento || norm(p.departamento) === norm(n.departamento)));

  const llamar = async (ruta: string, body: object, ok: string) => {
    setOcupado(true);
    try {
      const r = await backend<{ ok: boolean; detalle?: string }>(ruta, { method: "POST", body });
      if (r.ok === false) toast.error(r.detalle ?? "No se pudo");
      else {
        toast.success(r.detalle ?? ok);
        setAbierto(false);
      }
      alCambiar();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setOcupado(false);
    }
  };
  const [etiqueta, cls] = ESTADOS[n.estado] ?? [n.estado, "badge"];
  const cerrada = n.estado === "solucionada" || n.estado === "cerrada";

  return (
    <div className="novedad-solucion">
      <span className={cls}>{etiqueta}</span>
      {n.solucion ? (
        <div className="small">
          ✓ {n.solucion.opcion}
          {n.solucion.fecha ? ` · ${n.solucion.fecha}` : ""}
          {n.solucion.direccion ? ` · ${n.solucion.direccion}` : ""}
          <div className="muted">
            {n.solucion.quien} · {corto(n.solucion.ts)}
          </div>
        </div>
      ) : null}
      {n.respuesta ? (
        <div className="small">
          <span className="muted">Cliente:</span> «{n.respuesta.texto.slice(0, 160)}»
          {n.respuesta.interpretacion?.resumen ? <div className="muted">→ {n.respuesta.interpretacion.resumen}</div> : null}
        </div>
      ) : null}
      {n.revisar && !cerrada ? <div className="small banner warn">{n.revisar}</div> : null}
      {n.propuesta && !cerrada ? (
        <div className="small">
          <strong>Propuesta:</strong> {nombreTipo(n.propuesta.tipo)}
          {n.propuesta.fecha ? ` · ${n.propuesta.fecha}` : ""}
          {n.propuesta.direccion ? ` · ${n.propuesta.direccion}` : ""}{" "}
          <button className="btn primary" disabled={ocupado} onClick={() => void llamar("/api/novedades/aplicar", { id: n.id }, "Solucionada")}>
            Aplicar en Dropi
          </button>
        </div>
      ) : null}
      {!cerrada && !n.propuesta ? <div className="muted small">Sugerida: {n.sugerida.principal?.descripcion ?? "revisar a mano"}</div> : null}
      {!cerrada ? (
        <div className="row gap wrap">
          <button className="btn secondary" onClick={() => setAbierto(!abierto)} disabled={!permitidos.length}>
            {abierto ? "Cerrar" : "Resolver…"}
          </button>
          <button className="btn secondary" disabled={ocupado} onClick={() => void llamar("/api/novedades/leer-respuesta", { id: n.id }, "Chat revisado")} title="Lee ya el chat del cliente">
            Leer respuesta
          </button>
        </div>
      ) : null}
      {abierto ? (
        <div className="novedad-form">
          <select value={tipo} onChange={(e) => setTipo(e.target.value)}>
            {permitidos.map((t) => (
              <option key={t.tipo} value={t.tipo}>
                {t.label}
              </option>
            ))}
          </select>
          {tipo === "fecha" ? <input type="date" value={fecha} min={rango?.min} max={rango?.max} onChange={(e) => setFecha(e.target.value)} /> : null}
          {tipo === "direccion" || tipo === "corregir" ? (
            <>
              <input placeholder="Dirección de entrega" value={direccion} onChange={(e) => setDireccion(e.target.value)} />
              <input placeholder="Detalle adicional (barrio, referencias…)" value={detalle} onChange={(e) => setDetalle(e.target.value)} />
            </>
          ) : null}
          {tipo === "punto" ? (
            <>
              {puntosAqui.length ? (
                <select value={direccion} onChange={(e) => setDireccion(e.target.value)}>
                  <option value="">Elige el punto…</option>
                  {puntosAqui.map((p) => {
                    const t = [p.nombre, p.direccion].filter(Boolean).join(" - ");
                    return (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    );
                  })}
                </select>
              ) : (
                <span className="muted small">No hay puntos guardados para {n.ciudad}: escribe la dirección del punto.</span>
              )}
              <input placeholder="Dirección del punto Drop" value={direccion} onChange={(e) => setDireccion(e.target.value)} />
            </>
          ) : null}
          <button
            className="btn primary"
            disabled={ocupado}
            onClick={async () => {
              if (
                tipo === "devolucion" &&
                !(await confirmar({
                  titulo: `¿Devolver el pedido de la orden ${n.id}?`,
                  mensaje: "Se le pide a Dropi la devolución total del despacho: el pedido vuelve al remitente y ya no se entrega. Hazlo solo si el cliente lo pidió.",
                  confirmar: "Sí, devolver",
                  cancelar: "No",
                  peligro: true,
                  icono: "↩",
                }))
              )
                return;
              void llamar("/api/novedades/resolver", { id: n.id, tipo, fecha, direccion, detalle }, "Solucionada");
            }}
          >
            {ocupado ? "Enviando…" : "Guardar en Dropi"}
          </button>
        </div>
      ) : null}
      {n.historia?.length ? (
        <details className="small">
          <summary className="muted">Historial ({n.historia.length})</summary>
          <ul>
            {n.historia.map((h, i) => (
              <li key={i}>
                <span className="muted">{corto(h.ts)}</span> {h.texto}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

export function ConfigSolucion({ alCambiar }: { alCambiar: () => void }) {
  const toast = useToast();
  const [c, setC] = useState<{ resolverSolo: boolean; recordatorios: boolean } | null>(null);
  useEffect(() => {
    backend<{ ok: boolean; config: { resolverSolo: boolean; recordatorios: boolean } }>("/api/novedades/config")
      .then((r) => setC(r.config))
      .catch(() => {});
  }, []);
  const cambiar = async (patch: object) => {
    try {
      const r = await backend<{ ok: boolean; config: { resolverSolo: boolean; recordatorios: boolean } }>("/api/novedades/config", { method: "POST", body: patch });
      setC(r.config);
      toast.success("Guardado");
      alCambiar();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  if (!c) return null;
  return (
    <details className="card">
      <summary className="card-title">⚙️ Solución automática {c.resolverSolo ? "· resuelve solo" : "· propone y tú apruebas"}</summary>
      <p className="muted small">
        Zunto lee lo que responde el cliente (cada 20 min) y arma la solución: otra fecha (dentro de los días que deja Dropi), nueva
        dirección (solo si valida), punto Drop (de tu lista) o devolución, esta solo si el cliente la pide explícitamente. Si algo no está claro, te la deja a ti. Sin respuesta: recordatorio
        a las 4 h y a las 12 h (de 8 a. m. a 8 p. m.); a 6 h del vencimiento, las de fecha o «no lo encontraron» se vuelven a ofrecer mañana y
        las demás quedan para ti (nunca se devuelve un pedido sin que el cliente lo pida).
      </p>
      <label className="check-linea">
        <input type="checkbox" checked={c.resolverSolo} onChange={(e) => void cambiar({ resolverSolo: e.target.checked })} />{" "}
        <strong>Resolver solo</strong> (manda la solución a Dropi sin preguntarte; apagado queda como propuesta con botón «Aplicar»)
      </label>
      <label className="check-linea">
        <input type="checkbox" checked={c.recordatorios} onChange={(e) => void cambiar({ recordatorios: e.target.checked })} /> Recordatorios si no responde
      </label>
    </details>
  );
}

export function PuntosDropLista({ puntos, alCambiar }: { puntos: PuntoDrop[]; alCambiar: () => void }) {
  const toast = useToast();
  const [texto, setTexto] = useState("");
  const [q, setQ] = useState("");
  const enviar = async (body: object) => {
    try {
      const r = await backend<{ ok: boolean; detalle?: string; puntos?: PuntoDrop[] }>("/api/novedades/puntos", { method: "POST", body });
      if (!r.ok) toast.error(r.detalle ?? "No se pudo");
      else {
        setTexto("");
        toast.success(`${r.puntos?.length ?? 0} punto(s) guardados`);
      }
      alCambiar();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };
  const vistos = puntos.map((p, i) => ({ p, i })).filter(({ p }) => !q || norm(`${p.municipio} ${p.departamento} ${p.nombre}`).includes(norm(q)));
  return (
    <details className="card">
      <summary className="card-title">📍 Puntos Drop de Coordinadora ({puntos.length})</summary>
      <p className="muted small">
        Dropi no trae la lista: aquí guardas los que conozcas. Si el cliente pide recoger en un punto y en su municipio hay uno solo, Zunto lo
        usa; si hay varios o ninguno, te la deja a ti. Pega filas así (también sirven columnas copiadas de Excel):{" "}
        <code>Antioquia | Bello | Drop Niquía | Cra 50 # 40-10</code>
      </p>
      <textarea rows={3} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={"Departamento | Municipio | Nombre | Dirección"} />
      <button className="btn" disabled={!texto.trim()} onClick={() => void enviar({ agregar: texto })}>
        Agregar
      </button>
      {puntos.length ? (
        <>
          <input placeholder="Buscar municipio…" value={q} onChange={(e) => setQ(e.target.value)} style={{ marginTop: 8 }} />
          <table className="table small">
            <tbody>
              {vistos.slice(0, 200).map(({ p, i }) => (
                <tr key={i}>
                  <td>{p.departamento}</td>
                  <td>{p.municipio}</td>
                  <td>{p.nombre}</td>
                  <td>{p.direccion}</td>
                  <td>
                    <button className="btn secondary" onClick={() => void enviar({ quitar: i })} title="Quitar">
                      🗑
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </details>
  );
}
