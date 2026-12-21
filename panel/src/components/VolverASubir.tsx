// Volver a subir pedidos que ya estaban en Dropi y se CANCELARON alla (p. ej.
// el proveedor cambio la generacion de guias). Se pegan los IDs de las
// ORDENES DE DROPI:
//   1. se REVISAN sin tocar nada: estado en Dropi, cliente y su pedido de
//      LucidSales. Si sigue activa en Dropi se avisa, pero se puede subir.
//   2. se suben sin validar (ya se validaron la primera vez)
//   3. se ve como termino cada una (subido / no se subio y por que)
import { useCallback, useEffect, useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { useToast } from "./Toast";
import { EstadoSubida, type Operacion } from "./OrdenesDropi";

interface FilaRevision {
  idDropi: string;
  ok: boolean;
  estadoDropi?: string;
  nombre?: string;
  telefono?: string;
  ciudad?: string;
  transportadora?: string;
  guia?: string;
  cancelada?: boolean;
  pedido?: { id: string; numero?: number | string | null; estado?: number | null; producto?: string } | null;
  problema?: string;
  /** la orden sigue activa en Dropi: se puede subir igual, pero quedara otra orden */
  aviso?: string;
}
interface Revision {
  ok: boolean;
  filas: FilaRevision[];
  resumen: { total: number; listos: number; activas?: number; conProblema: number };
}

export function VolverASubir() {
  const toast = useToast();
  const [texto, setTexto] = useState("");
  const [revision, setRevision] = useState<Revision | null>(null);
  const [elegidos, setElegidos] = useState<Set<string>>(new Set());
  const [confirmo, setConfirmo] = useState(false);
  const [trabajando, setTrabajando] = useState<"revisar" | "subir" | null>(null);
  const [tsOp, setTsOp] = useState<string | null>(null);
  const [op, setOp] = useState<Operacion | null>(null);
  const ids = [...new Set(texto.split(/[^\d]+/).filter((x) => x.length >= 5))];

  const revisar = async () => {
    setTrabajando("revisar");
    setOp(null);
    setTsOp(null);
    try {
      const r = await backend<Revision>("/api/subida/reintentar", { method: "POST", body: { revisarResubirDropi: ids } });
      setRevision(r);
      // por defecto: todas las que se pueden subir
      setElegidos(new Set(r.filas.filter((f) => !f.problema).map((f) => f.idDropi)));
      setConfirmo(false);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setTrabajando(null);
    }
  };

  const subir = async () => {
    if (!revision) return;
    const lista = revision.filas.filter((f) => elegidos.has(f.idDropi) && !f.problema);
    if (!lista.length) return;
    setTrabajando("subir");
    try {
      const r: any = await backend("/api/subida/reintentar", { method: "POST", body: { resubirDropi: lista.map((f) => f.idDropi), confirmoCancelados: true } });
      const no: Array<{ idDropi: string; motivo: string }> = r?.noSuben ?? [];
      toast.success(`${r?.resubidos ?? 0} pedido(s) se están volviendo a subir, uno por uno${no.length ? ` · ${no.length} no (cambiaron mientras tanto)` : ""}`);
      if (no.length) toast.error(no.slice(0, 3).map((x) => `${x.idDropi}: ${x.motivo}`).join(" · "));
      setTsOp(r?.ts ?? null);
      setRevision(null);
      setTexto("");
      setConfirmo(false);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setTrabajando(null);
    }
  };

  // como va la subida de cada uno (se actualiza solo mientras haya pendientes)
  const cargarOp = useCallback(() => {
    if (!tsOp) return;
    backend<{ ok: boolean; operaciones: Operacion[] }>("/api/subida/dropi-ordenes")
      .then((r) => setOp((r.operaciones ?? []).find((o) => o.ts === tsOp) ?? null))
      .catch(() => {});
  }, [tsOp]);
  useEffect(cargarOp, [cargarOp]);
  const pendientes = op?.resumen.pendientes ?? (tsOp ? 1 : 0);
  useEffect(() => {
    if (!tsOp || !pendientes) return;
    const t = setInterval(cargarOp, 5000);
    return () => clearInterval(t);
  }, [tsOp, pendientes, cargarOp]);

  const nActivas = revision?.filas.filter((f) => elegidos.has(f.idDropi) && !f.problema && f.aviso).length ?? 0;
  const marcar = (id: string) =>
    setElegidos((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  return (
    <details className="card volver-a-subir">
      <summary className="card-title">↻ Volver a subir pedidos cancelados en Dropi</summary>
      <p className="muted small">
        Para pedidos que ya estaban en Dropi y se cancelaron allá (por ejemplo, porque el proveedor cambió la generación de guías).
        Pega los <strong>ID de las órdenes de Dropi</strong> (como te los pasa el proveedor; uno por línea o separados por coma).
        Primero se revisan sin tocar nada. Se suben <strong>sin validar</strong> (ya se validaron la primera vez), aunque estén
        Confirmados y sin tomarlos por repetidos. Si una orden sigue activa en Dropi se avisa (quedaría otra orden además de esa),
        pero igual la puedes subir.
      </p>
      <textarea
        rows={5}
        value={texto}
        onChange={(e) => {
          setTexto(e.target.value);
          setRevision(null);
        }}
        placeholder={"100537240\n100537068\n…"}
      />
      <button type="button" className="btn" disabled={!ids.length || Boolean(trabajando)} onClick={() => void revisar()}>
        {trabajando === "revisar" ? `Revisando ${ids.length} orden(es)…` : `1. Revisar ${ids.length || ""} orden(es)`}
      </button>

      {revision ? (
        <div className="ordenes-dropi-tabla">
          <p className="small">
            {revision.resumen.total} orden(es) · {revision.resumen.listos} se pueden volver a subir
            {revision.resumen.activas ? ` (${revision.resumen.activas} siguen activas en Dropi)` : ""}
            {revision.resumen.conProblema ? ` · ${revision.resumen.conProblema} no` : ""}
          </p>
          <table className="tabla">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Elegir todas"
                    checked={revision.filas.filter((f) => !f.problema).every((f) => elegidos.has(f.idDropi))}
                    onChange={(e) => setElegidos(new Set(e.target.checked ? revision.filas.filter((f) => !f.problema).map((f) => f.idDropi) : []))}
                  />
                </th>
                <th>Orden Dropi</th>
                <th>Estado en Dropi</th>
                <th>Cliente</th>
                <th>Pedido LucidSales</th>
                <th>¿Se sube?</th>
              </tr>
            </thead>
            <tbody>
              {revision.filas.map((f) => (
                <tr key={f.idDropi} className={f.problema ? "mal" : f.aviso ? "aviso" : "bien"}>
                  <td>{!f.problema ? <input type="checkbox" checked={elegidos.has(f.idDropi)} onChange={() => marcar(f.idDropi)} /> : null}</td>
                  <td>{f.idDropi}</td>
                  <td className="small">
                    {f.estadoDropi ?? "—"}
                    {f.transportadora ? <span className="muted"> · {f.transportadora}</span> : null}
                    {f.guia ? <div className="muted">guía {f.guia}</div> : null}
                  </td>
                  <td>
                    {f.nombre}
                    {f.ciudad ? <span className="muted small"> · {f.ciudad}</span> : null}
                    {f.telefono ? <div className="small">📞 {f.telefono}</div> : null}
                  </td>
                  <td className="small">
                    {f.pedido?.id ? (
                      <a href={`/pedidos/${f.pedido.id}`} target="_blank" rel="noreferrer">
                        #{f.pedido.numero ?? f.pedido.id}
                      </a>
                    ) : (
                      <span className="muted">no encontrado</span>
                    )}
                    {f.pedido?.producto ? <div className="muted">{f.pedido.producto}</div> : null}
                  </td>
                  <td className="small">
                    {f.problema ? (
                      <strong>✕ {f.problema}</strong>
                    ) : f.aviso ? (
                      <span>
                        ✓ sí, sin validar
                        <div className="muted">⚠ {f.aviso}</div>
                      </span>
                    ) : (
                      <span>✓ sí, sin validar</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {elegidos.size ? (
            <div className="ordenes-dropi-confirmar">
              <label className="check-linea">
                <input type="checkbox" checked={confirmo} onChange={(e) => setConfirmo(e.target.checked)} />
                Volver a subir {elegidos.size} pedido(s) <strong>sin validar</strong>
                {nActivas ? (
                  <>
                    {" "}
                    — <strong>{nActivas} de ellos siguen activos en Dropi</strong>: quedará una orden nueva además de la anterior
                  </>
                ) : (
                  " (sus órdenes ya están canceladas en Dropi)"
                )}
                .
              </label>
              <button type="button" className="btn primary" disabled={!confirmo || Boolean(trabajando)} onClick={() => void subir()}>
                {trabajando === "subir" ? "Enviando…" : `2. Volver a subir ${elegidos.size} pedido(s)`}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {tsOp ? (
        <div className="ordenes-dropi-historial">
          <h4>
            Resultado{pendientes ? " (se actualiza solo)" : ""}
            {op
              ? `: ${op.resumen.subidos} de ${op.resumen.aSubir} subido(s)${op.resumen.pendientes ? ` · ${op.resumen.pendientes} en proceso` : ""}${
                  op.resumen.frenados ? ` · ${op.resumen.frenados} no se subieron` : ""
                }${op.resumen.quitados ? ` · ${op.resumen.quitados} quitado(s)` : ""}`
              : ""}
          </h4>
          {op ? (
            <table className="tabla">
              <thead>
                <tr>
                  <th>Pedido</th>
                  <th>Cliente</th>
                  <th>Orden anterior</th>
                  <th>Nueva subida</th>
                </tr>
              </thead>
              <tbody>
                {op.filas.map((f) => (
                  <tr key={String(f.pedido?.id ?? f.id)} className={f.subida?.accion === "subido" ? "bien" : f.subida?.final ? "mal" : "aviso"}>
                    <td>
                      <a href={`/pedidos/${f.pedido?.id}`} target="_blank" rel="noreferrer">
                        #{f.pedido?.numero ?? f.pedido?.id}
                      </a>
                    </td>
                    <td>
                      {f.nombre}
                      {f.telefono ? <div className="small">📞 {f.telefono}</div> : null}
                    </td>
                    <td className="small">{f.id}</td>
                    <td className="small">
                      <EstadoSubida f={f} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted small">Cargando…</p>
          )}
        </div>
      ) : null}
    </details>
  );
}
