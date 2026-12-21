// Volver a subir pedidos que ya estaban en Dropi y se CANCELARON alla (p. ej.
// el proveedor cambio la generacion de guias). Se pegan los ids de los
// pedidos de LucidSales:
//   1. se REVISAN sin tocar nada (cliente, producto, estado, su orden de Dropi
//      y si esa orden ya esta cancelada: si sigue activa, quedaria doble)
//   2. se suben los elegidos, con todas las validaciones
//   3. se ve como termino cada uno (subido / no se subio y por que)
import { useCallback, useEffect, useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { useToast } from "./Toast";
import { EstadoSubida, type Operacion } from "./OrdenesDropi";

interface FilaRevision {
  id: string;
  encontrado: boolean;
  numero?: number | string | null;
  nombre?: string;
  telefono?: string;
  ciudad?: string;
  producto?: string;
  estadoLucid?: string;
  idDropi?: string | null;
  estadoDropi?: string;
  transportadora?: string;
  zunto?: string | null;
  problema?: string;
  avisoDropi?: string;
  activa?: boolean;
}
interface Revision {
  ok: boolean;
  filas: FilaRevision[];
  resumen: { total: number; encontrados: number; listos: number; conProblema: number };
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
  const ids = [...new Set(texto.split(/[^\d]+/).filter((x) => x.length >= 4))];

  const revisar = async () => {
    setTrabajando("revisar");
    setOp(null);
    setTsOp(null);
    try {
      const r = await backend<Revision>("/api/subida/reintentar", { method: "POST", body: { revisarResubir: ids } });
      setRevision(r);
      // por defecto: todos los encontrados sin problema
      setElegidos(new Set(r.filas.filter((f) => f.encontrado && !f.problema).map((f) => f.id)));
      setConfirmo(false);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setTrabajando(null);
    }
  };

  const subir = async () => {
    if (!revision) return;
    const lista = revision.filas.filter((f) => elegidos.has(f.id));
    if (!lista.length) return;
    setTrabajando("subir");
    try {
      const info = Object.fromEntries(
        lista.map((f) => [f.id, { nombre: f.nombre, telefono: f.telefono, ciudad: f.ciudad, numero: f.numero, idDropi: f.idDropi, estadoDropi: f.estadoDropi, transportadora: f.transportadora, producto: f.producto }]),
      );
      const r: any = await backend("/api/subida/reintentar", { method: "POST", body: { resubir: lista.map((f) => f.id), confirmoCancelados: true, info } });
      toast.success(`${r?.resubidos ?? lista.length} pedido(s) se están volviendo a subir, uno por uno`);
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

  const marcar = (id: string) =>
    setElegidos((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const nActivas = revision?.filas.filter((f) => elegidos.has(f.id) && f.activa).length ?? 0;

  return (
    <details className="card volver-a-subir">
      <summary className="card-title">↻ Volver a subir pedidos cancelados en Dropi</summary>
      <p className="muted small">
        Para pedidos que ya estaban en Dropi y se cancelaron allá (por ejemplo, porque el proveedor cambió la generación de guías).
        Pega los <strong>ID de los pedidos de LucidSales</strong> (uno por línea o separados por coma). Primero se revisan sin tocar
        nada; después se suben los que elijas, con todas las validaciones, aunque estén Confirmados y sin tomarlos por repetidos.
      </p>
      <textarea
        rows={5}
        value={texto}
        onChange={(e) => {
          setTexto(e.target.value);
          setRevision(null);
        }}
        placeholder={"8779387\n8776938\n…"}
      />
      <button type="button" className="btn" disabled={!ids.length || Boolean(trabajando)} onClick={() => void revisar()}>
        {trabajando === "revisar" ? `Revisando ${ids.length} pedido(s)…` : `1. Revisar ${ids.length || ""} pedido(s)`}
      </button>

      {revision ? (
        <div className="ordenes-dropi-tabla">
          <p className="small">
            {revision.resumen.total} pedido(s) · {revision.resumen.encontrados} encontrados · {revision.resumen.listos} listos para subir
            {revision.resumen.conProblema ? ` · ${revision.resumen.conProblema} con algo que revisar` : ""}
          </p>
          <table className="tabla">
            <thead>
              <tr>
                <th>
                  <input
                    type="checkbox"
                    aria-label="Elegir todos"
                    checked={revision.filas.filter((f) => f.encontrado).every((f) => elegidos.has(f.id))}
                    onChange={(e) => setElegidos(new Set(e.target.checked ? revision.filas.filter((f) => f.encontrado).map((f) => f.id) : []))}
                  />
                </th>
                <th>Pedido</th>
                <th>Cliente</th>
                <th>Producto</th>
                <th>En LucidSales</th>
                <th>Orden de Dropi</th>
                <th>Revisar</th>
              </tr>
            </thead>
            <tbody>
              {revision.filas.map((f) => (
                <tr key={f.id} className={!f.encontrado || f.activa ? "mal" : f.problema ? "aviso" : "bien"}>
                  <td>{f.encontrado ? <input type="checkbox" checked={elegidos.has(f.id)} onChange={() => marcar(f.id)} /> : null}</td>
                  <td>
                    {f.encontrado ? (
                      <a href={`/pedidos/${f.id}`} target="_blank" rel="noreferrer">
                        #{f.numero ?? f.id}
                      </a>
                    ) : (
                      f.id
                    )}
                  </td>
                  <td>
                    {f.nombre}
                    {f.ciudad ? <span className="muted small"> · {f.ciudad}</span> : null}
                    {f.telefono ? <div className="small">📞 {f.telefono}</div> : null}
                  </td>
                  <td className="small">{f.producto}</td>
                  <td className="small">{f.estadoLucid}</td>
                  <td className="small">
                    {f.idDropi ? (
                      <>
                        {f.idDropi}
                        {f.estadoDropi ? <div className={/CANCELAD|REEMPLAZAD/i.test(f.estadoDropi) ? "muted" : ""}>{f.estadoDropi}{f.transportadora ? ` · ${f.transportadora}` : ""}</div> : null}
                      </>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="small">
                    {f.problema ? <strong>{f.problema}</strong> : <span>✓ listo</span>}
                    {f.avisoDropi ? <div className="muted">{f.avisoDropi}</div> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {elegidos.size ? (
            <div className="ordenes-dropi-confirmar">
              <label className="check-linea">
                <input type="checkbox" checked={confirmo} onChange={(e) => setConfirmo(e.target.checked)} />
                Las órdenes de Dropi de estos {elegidos.size} pedido(s) ya están canceladas (si no, quedarían dobles)
                {nActivas ? ` — OJO: ${nActivas} todavía aparece(n) activa(s) en Dropi` : ""}.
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
