// Productos agotados en Dropi: los que frenaron pedidos en la subida
// automatica (veredicto "sin-stock"), con sus pedidos y si ya repusieron
// segun la foto del catalogo de anoche.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { backend, backendSuave } from "../api/backend";
import { errMsg } from "../api/client";
import { fmtFecha, haceCuanto } from "../lib/format";
import { useToast } from "./Toast";
import { useConfirmar } from "./Confirmar";

const DIA = 24 * 3600 * 1000;
const diasDesde = (iso: string) => Math.floor((Date.now() - Date.parse(iso)) / DIA);

interface PedidoAgotado {
  id: string;
  numero: number | string | null;
  cliente: string;
  telefono: string;
  ts: string;
}
interface Agotado {
  clave: string;
  idDropi: string | null;
  nombre: string | null;
  url: string | null;
  stock: string | null;
  stockCatalogo: number | null;
  pedidos: PedidoAgotado[];
  desde: string;
  hasta: string;
}

export function ProductosAgotados({ compacto = false }: { compacto?: boolean }) {
  const toast = useToast();
  const confirmar = useConfirmar();
  const [lista, setLista] = useState<Agotado[] | null>(null);
  // cancelar pedidos de un producto que no consigue stock
  const [cancelando, setCancelando] = useState<string | null>(null);
  const [minDias, setMinDias] = useState(0);
  const [elegidos, setElegidos] = useState<Set<string>>(new Set());
  const [motivo, setMotivo] = useState("Producto agotado en el proveedor");
  const abrirCancelar = (g: Agotado) => {
    if (cancelando === g.clave) {
      setCancelando(null);
      return;
    }
    setCancelando(g.clave);
    setAbierto(null);
    setMinDias(0);
    setElegidos(new Set(g.pedidos.map((p) => String(p.id))));
  };
  const filtrarPorDias = (g: Agotado, d: number) => {
    setMinDias(d);
    setElegidos(new Set(g.pedidos.filter((p) => diasDesde(p.ts) >= d).map((p) => String(p.id))));
  };
  const cancelar = async (g: Agotado) => {
    const ids = g.pedidos.map((p) => String(p.id)).filter((id) => elegidos.has(id));
    if (!ids.length) return;
    const ok = await confirmar({
      titulo: `¿Cancelar ${ids.length} pedido(s) de «${g.nombre || `producto ${g.idDropi ?? ""}`}»?`,
      mensaje: `Pasan a Cancelado en LucidSales con el motivo «${motivo.trim() || "Producto agotado en el proveedor"}» y salen de esta lista. No se suben a Dropi.`,
      confirmar: `Sí, cancelar ${ids.length}`,
      cancelar: "No",
      peligro: true,
      icono: "✕",
    });
    if (!ok) return;
    setOcupado(g.clave);
    try {
      const r = await backend<{ ok: boolean; canceladas: number; resultados: Array<{ id: string; ok: boolean; detalle?: string }> }>("/api/subida/agotados/cancelar", {
        method: "POST",
        body: { ids, motivo },
      });
      const fallos = r.resultados.filter((x) => !x.ok);
      if (r.canceladas) toast.success(`${r.canceladas} pedido(s) cancelados`);
      if (fallos.length) toast.error(`${fallos.length} no se cancelaron: ${fallos.slice(0, 3).map((f) => `${f.id} (${f.detalle})`).join("; ")}`);
      setCancelando(null);
      cargar();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setOcupado(null);
    }
  };
  const [foto, setFoto] = useState<string | null>(null);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);

  const cargar = useCallback(() => {
    void backendSuave<{ ok: boolean; productos?: Agotado[]; fotoCatalogo?: string | null }>("/api/subida/agotados").then((r) => {
      setLista(r?.ok ? r.productos ?? [] : []);
      setFoto(r?.fotoCatalogo ?? null);
    });
  }, []);
  useEffect(cargar, [cargar]);

  const reintentar = async (g: Agotado) => {
    setOcupado(g.clave);
    try {
      const r: any = await backend("/api/subida/reintentar", {
        method: "POST",
        body: { agotados: g.pedidos.map((p) => String(p.id)) },
      });
      toast.success(
        `${r?.rearmados ?? 0} pedido(s) se están subiendo ya, uno por uno (no esperan la siguiente ronda)` +
          (r?.saltados ? ` · ${r.saltados} ya no estaban agotados` : ""),
      );
      cargar();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setOcupado(null);
    }
  };

  if (!lista || (!lista.length && compacto)) return null;
  const totalPedidos = lista.reduce((a, g) => a + g.pedidos.length, 0);

  return (
    <section className="card agotados">
      <div className="card-title row between wrap">
        <span>⛔ Productos agotados en Dropi</span>
        {lista.length ? (
          <span className="muted small">
            {lista.length} producto(s) · {totalPedidos} pedido(s) frenados
          </span>
        ) : null}
      </div>
      {!lista.length ? (
        <p className="muted small" style={{ margin: 0 }}>
          Ningún pedido frenado por falta de stock. Cuando la subida encuentre un producto agotado en Dropi, aparece aquí.
        </p>
      ) : (
        <div className="agotados-lista">
          {lista.map((g) => {
            const repuso = typeof g.stockCatalogo === "number" && g.stockCatalogo > 0;
            return (
              <div key={g.clave} className={`agotado${repuso ? " repuso" : ""}`}>
                <div className="agotado-head">
                  <div className="agotado-info">
                    <strong>{g.nombre || `Producto ${g.idDropi ?? ""}`}</strong>
                    <span className="muted small">
                      {g.idDropi ? `ID Dropi ${g.idDropi} · ` : ""}
                      agotado desde {haceCuanto(g.desde) || fmtFecha(g.desde)}
                      {g.stock ? ` · Dropi decía «${g.stock}»` : ""}
                    </span>
                    {repuso ? (
                      <span className="agotado-repuso">
                        ✅ Ya tiene stock ({g.stockCatalogo} u. en la revisión del catálogo{foto ? ` del ${foto}` : ""}): reintenta sus pedidos
                      </span>
                    ) : g.stockCatalogo === 0 ? (
                      <span className="muted small">Sigue sin stock en la revisión del catálogo{foto ? ` del ${foto}` : ""}</span>
                    ) : null}
                  </div>
                  <div className="row gap agotado-acciones">
                    <button type="button" className="btn sm" onClick={() => setAbierto(abierto === g.clave ? null : g.clave)}>
                      {g.pedidos.length} pedido(s) {abierto === g.clave ? "▴" : "▾"}
                    </button>
                    {g.url ? (
                      <a className="btn sm" href={g.url} target="_blank" rel="noreferrer">
                        Ver en Dropi
                      </a>
                    ) : null}
                    <button type="button" className={`btn sm${repuso ? " primary" : ""}`} disabled={ocupado === g.clave} onClick={() => void reintentar(g)}>
                      {ocupado === g.clave ? "…" : "Reintentar pedidos"}
                    </button>
                    {!repuso ? (
                      <button type="button" className="btn sm danger" disabled={ocupado === g.clave} onClick={() => abrirCancelar(g)}>
                        Cancelar pedidos
                      </button>
                    ) : null}
                  </div>
                </div>
                {cancelando === g.clave ? (
                  <div className="agotado-cancelar">
                    <div className="row gap wrap">
                      <label>
                        <span className="muted small">Cuáles</span>
                        <select value={minDias} onChange={(e) => filtrarPorDias(g, Number(e.target.value))}>
                          <option value={0}>Todos</option>
                          {[2, 3, 5, 7, 10].map((d) => (
                            <option key={d} value={d}>
                              Con {d} días o más esperando
                            </option>
                          ))}
                        </select>
                      </label>
                      <label style={{ flex: 1, minWidth: 220 }}>
                        <span className="muted small">Motivo (queda en LucidSales)</span>
                        <input value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} />
                      </label>
                    </div>
                    <div className="agotado-pedidos">
                      {g.pedidos.map((p) => {
                        const k = String(p.id);
                        return (
                          <label key={k} className="agotado-pedido check-linea">
                            <input
                              type="checkbox"
                              checked={elegidos.has(k)}
                              onChange={() =>
                                setElegidos((s) => {
                                  const n = new Set(s);
                                  if (n.has(k)) n.delete(k);
                                  else n.add(k);
                                  return n;
                                })
                              }
                            />
                            <strong>#{p.numero ?? p.id}</strong>
                            <span>{p.cliente || "Sin nombre"}</span>
                            <span className="muted small">esperando {haceCuanto(p.ts) || fmtFecha(p.ts)}</span>
                          </label>
                        );
                      })}
                    </div>
                    <div className="row gap">
                      <button type="button" className="btn sm danger" disabled={!elegidos.size || ocupado === g.clave} onClick={() => void cancelar(g)}>
                        {ocupado === g.clave ? "Cancelando…" : `Cancelar ${elegidos.size} pedido(s)`}
                      </button>
                      <button type="button" className="btn sm" onClick={() => setCancelando(null)}>
                        Cerrar
                      </button>
                    </div>
                  </div>
                ) : null}
                {abierto === g.clave ? (
                  <div className="agotado-pedidos">
                    {g.pedidos.map((p) => (
                      <Link key={p.id} to={`/pedidos/${p.id}`} className="agotado-pedido">
                        <strong>#{p.numero ?? p.id}</strong>
                        <span>{p.cliente || "Sin nombre"}</span>
                        <span className="muted small">{haceCuanto(p.ts) || fmtFecha(p.ts)}</span>
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
