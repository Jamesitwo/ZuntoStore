// Stock de todos los productos del sheet, leido en Dropi abriendo la ficha de
// cada uno (lo hace el navegador del servidor, en segundo plano y por lotes).
import { useCallback, useEffect, useMemo, useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { fmtFecha, haceCuanto } from "../lib/format";
import { useToast } from "./Toast";

interface FilaStock {
  idDropi: string;
  nombre: string;
  url: string;
  ok: boolean;
  stock?: number | null;
  stockTexto?: string | null;
  privado?: number | null;
  precio?: number | null;
  agotado?: boolean;
  noDisponible?: boolean;
  motivo?: string;
  stockAntes?: number;
  viejo?: boolean;
  ts?: string;
}
interface Estado {
  ok: boolean;
  corriendo: { total: number; hechos: number; inicio: string; quien?: string } | null;
  inicio: string | null;
  fin: string | null;
  error: string | null;
  detenido: boolean;
  filas: FilaStock[];
}

const miles = (n: number) => n.toLocaleString("es-CO");
const pesos = (n?: number | null) => (typeof n === "number" ? `$${miles(Math.round(n))}` : "—");
type Filtro = "todos" | "agotados" | "pocos" | "error";

export function StockProductos() {
  const toast = useToast();
  const [e, setE] = useState<Estado | null>(null);
  const [abierto, setAbierto] = useState(false);
  const [filtro, setFiltro] = useState<Filtro>("todos");
  const [q, setQ] = useState("");
  const [pocos, setPocos] = useState(10);

  const cargar = useCallback(() => {
    backend<Estado>("/api/stock/productos")
      .then(setE)
      .catch(() => {});
  }, []);
  useEffect(cargar, [cargar]);
  // mientras corre, se actualiza solo
  useEffect(() => {
    if (!e?.corriendo) return;
    const t = setInterval(cargar, 3000);
    return () => clearInterval(t);
  }, [e?.corriendo, cargar]);

  const iniciar = async () => {
    try {
      const r = await backend<{ ok: boolean; total?: number; detalle?: string }>("/api/stock/productos/iniciar", { method: "POST", body: {} });
      if (r.ok) {
        toast.success(`Leyendo el stock de ${r.total} productos en Dropi…`);
        setAbierto(true);
      } else toast.error(r.detalle ?? "No se pudo iniciar");
      cargar();
    } catch (err) {
      toast.error(errMsg(err));
    }
  };
  const parar = async () => {
    await backend("/api/stock/productos/parar", { method: "POST", body: {} }).catch(() => {});
    toast.info("Se detiene al terminar el lote actual");
  };

  const filas = useMemo(() => {
    const t = q.trim().toLowerCase();
    return (e?.filas ?? [])
      .filter((f) => !t || f.nombre.toLowerCase().includes(t) || f.idDropi.includes(t))
      .filter((f) =>
        filtro === "agotados" ? f.ok && f.agotado : filtro === "pocos" ? f.ok && !f.agotado && typeof f.stock === "number" && f.stock <= pocos : filtro === "error" ? !f.ok : true,
      )
      .sort((a, b) => Number(b.ok && !!b.agotado) - Number(a.ok && !!a.agotado) || (a.stock ?? 1e9) - (b.stock ?? 1e9));
  }, [e, filtro, q, pocos]);

  const todas = e?.filas ?? [];
  const nAgotados = todas.filter((f) => f.ok && f.agotado).length;
  const nPocos = todas.filter((f) => f.ok && !f.agotado && typeof f.stock === "number" && f.stock <= pocos).length;
  const nError = todas.filter((f) => !f.ok).length;
  const c = e?.corriendo;

  const descargar = () => {
    const cab = ["idDropi", "nombre", "stock", "stockTexto", "privado", "precio", "agotado", "motivo", "leido", "link"];
    const lineas = (e?.filas ?? []).map((f) =>
      [f.idDropi, f.nombre, f.stock ?? "", f.stockTexto ?? "", f.privado ?? "", f.precio ?? "", f.agotado ? "sí" : "", f.motivo ?? "", f.ts ?? "", f.url]
        .map((v) => `"${String(v).replace(/"/g, '""')}"`)
        .join(","),
    );
    const blob = new Blob([`\ufeff${[cab.join(","), ...lineas].join("\n")}`], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `stock-dropi-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <section className="card stock-productos">
      <div className="card-title row between wrap">
        <span>📦 Stock de todos los productos en Dropi</span>
        <div className="row gap">
          {c ? (
            <button className="btn sm" onClick={() => void parar()}>
              Detener
            </button>
          ) : (
            <button className="btn sm primary" onClick={() => void iniciar()}>
              {todas.length ? "Volver a leer el stock" : "Traer el stock de todos"}
            </button>
          )}
          {todas.length ? (
            <button className="btn sm" onClick={() => setAbierto(!abierto)}>
              {abierto ? "Ocultar" : `Ver (${todas.length})`}
            </button>
          ) : null}
        </div>
      </div>
      {c ? (
        <div className="stock-progreso">
          <div className="muted small">
            Abriendo la ficha de cada producto en Dropi… {c.hechos} de {c.total} (puede tardar unos minutos; los pedidos se siguen subiendo entre lote y lote)
          </div>
          <div className="barra">
            <div style={{ width: `${Math.round((100 * c.hechos) / Math.max(1, c.total))}%` }} />
          </div>
        </div>
      ) : e?.fin ? (
        <p className="muted small" style={{ margin: "4px 0" }}>
          Última lectura: {fmtFecha(e.fin)} ({haceCuanto(e.fin)}) · {nAgotados} agotado(s) · {nPocos} con {pocos} o menos
          {nError ? ` · ${nError} sin leer` : ""}
          {e.detenido ? " · se detuvo a mitad" : ""}
        </p>
      ) : (
        <p className="muted small" style={{ margin: "4px 0" }}>
          Abre en Dropi la ficha de cada producto de tu sheet y lee su stock y precio. Corre en el servidor; puedes seguir trabajando.
        </p>
      )}
      {e?.error && !c ? <p className="banner warn small">Se detuvo: {e.error}</p> : null}

      {abierto && todas.length ? (
        <>
          <div className="row gap wrap" style={{ margin: "8px 0" }}>
            {(
              [
                ["todos", `Todos (${todas.length})`],
                ["agotados", `Agotados (${nAgotados})`],
                ["pocos", `Pocos (${nPocos})`],
                ["error", `Sin leer (${nError})`],
              ] as Array<[Filtro, string]>
            ).map(([k, t]) => (
              <button key={k} className={`btn sm${filtro === k ? " primary" : ""}`} onClick={() => setFiltro(k)}>
                {t}
              </button>
            ))}
            <label className="small">
              «Pocos» = hasta{" "}
              <input type="number" min={1} value={pocos} onChange={(ev) => setPocos(Math.max(1, Number(ev.target.value) || 1))} style={{ width: 70 }} />
            </label>
            <input placeholder="Buscar producto o ID…" value={q} onChange={(ev) => setQ(ev.target.value)} style={{ flex: 1, minWidth: 180 }} />
            <button className="btn sm" onClick={descargar}>
              Descargar CSV
            </button>
          </div>
          <div className="table-wrap" style={{ maxHeight: 480, overflow: "auto" }}>
            <table className="table small">
              <thead>
                <tr>
                  <th>Producto</th>
                  <th>Stock</th>
                  <th>Precio proveedor</th>
                  <th>Leído</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {filas.map((f) => (
                  <tr key={f.idDropi} className={f.ok && f.agotado ? "stock-agotado" : ""}>
                    <td>
                      <div>{f.nombre || "(sin nombre)"}</div>
                      <div className="muted">ID Dropi {f.idDropi}</div>
                    </td>
                    <td>
                      {!f.ok ? (
                        <span className="muted">{f.motivo ?? "no se pudo leer"}</span>
                      ) : f.noDisponible ? (
                        <span className="badge danger">Página no disponible</span>
                      ) : f.agotado ? (
                        <span className="badge danger">Agotado</span>
                      ) : typeof f.stock === "number" ? (
                        <strong>{miles(f.stock)}</strong>
                      ) : (
                        <span className="muted">{f.stockTexto ?? "—"}</span>
                      )}
                      {typeof f.stockAntes === "number" && typeof f.stock === "number" && f.stockAntes !== f.stock ? (
                        <span className="muted"> (antes {miles(f.stockAntes)})</span>
                      ) : null}
                      {typeof f.privado === "number" ? <div className="muted">privado: {miles(f.privado)}</div> : null}
                    </td>
                    <td>{pesos(f.precio)}</td>
                    <td className="muted">{f.ts ? haceCuanto(f.ts) : "—"}{f.viejo ? " (de antes)" : ""}</td>
                    <td>
                      {f.url ? (
                        <a href={f.url} target="_blank" rel="noreferrer">
                          Ver en Dropi
                        </a>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </section>
  );
}
