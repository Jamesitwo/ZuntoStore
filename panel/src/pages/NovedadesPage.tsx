// Novedades de Dropi: las ordenes que la transportadora dejo en NOVEDAD.
// Parte 1: llegan por aviso de API (o con el boton), se clasifican y se muestra la
// solucion sugerida entre las que Dropi permite para cada una, con el tiempo
// que queda antes de la devolucion (24–48 h).
import { useCallback, useEffect, useMemo, useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { ErrorBanner, PageHeader, Spinner } from "../components/ui";
import { useToast } from "../components/Toast";

interface Opcion {
  id: number;
  descripcion: string;
  id_componente: number;
  nombre_componente: string;
}
interface Novedad {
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
  estado: string;
  horas: number | null;
  quedan: number | null;
}
interface Respuesta {
  ok: boolean;
  ultima: string | null;
  corriendo: boolean;
  filas: Novedad[];
}

const TIPOS: Record<string, string> = {
  direccion: "Dirección",
  ausente: "No lo encontraron",
  fecha: "Otra fecha / recaudo",
  cancelado: "Cancelado / rechazado",
  cobertura: "Sin cobertura",
  otro: "Otra",
};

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
  const filas = (r?.filas ?? []).filter((n) => (verCerradas || n.estado !== "cerrada") && (!tipo || n.tipo === tipo));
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
      {!r && !error ? <Spinner /> : null}
      {r ? (
        <>
          <div className="card row wrap" style={{ gap: 8 }}>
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
                    <th>Plazo</th>
                    <th>Orden / guía</th>
                    <th>Cliente</th>
                    <th>Novedad</th>
                    <th>Solución sugerida</th>
                  </tr>
                </thead>
                <tbody>
                  {filas.map((n) => (
                    <tr key={n.id}>
                      <td>
                        <Quedan n={n} />
                      </td>
                      <td>
                        <div>{n.id}</div>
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
                      </td>
                      <td>
                        <div>
                          <strong>{TIPOS[n.tipo] ?? n.tipo}</strong>
                        </div>
                        <div className="small">{n.novedad}</div>
                        {n.aclaracion ? <div className="muted small">{n.aclaracion}</div> : null}
                      </td>
                      <td>
                        <div>{n.sugerida.principal?.descripcion ?? <span className="muted">Revisar a mano</span>}</div>
                        {n.sugerida.puntoDrop ? <div className="muted small">También permite punto Drop</div> : null}
                        <details className="small">
                          <summary className="muted">Opciones de Dropi ({n.opciones.length})</summary>
                          <ul>
                            {n.opciones.map((o) => (
                              <li key={o.id}>{o.descripcion}</li>
                            ))}
                          </ul>
                        </details>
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
