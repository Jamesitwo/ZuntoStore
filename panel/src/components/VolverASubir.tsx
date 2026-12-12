// Volver a subir pedidos que ya estaban en Dropi y se CANCELARON alla (p. ej.
// el proveedor cambio la generacion de guias). Se pegan los ids de los
// pedidos de LucidSales; se suben ya, con todas las validaciones, sin
// tomarlos por repetidos. Solo despues de cancelarlos en Dropi.
import { useState } from "react";
import { backend } from "../api/backend";
import { errMsg } from "../api/client";
import { useToast } from "./Toast";

export function VolverASubir() {
  const toast = useToast();
  const [texto, setTexto] = useState("");
  const [confirmo, setConfirmo] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const ids = [...new Set(texto.split(/[^\d]+/).filter((x) => x.length >= 4))];

  const enviar = async () => {
    setEnviando(true);
    try {
      const r: any = await backend("/api/subida/reintentar", { method: "POST", body: { resubir: ids, confirmoCancelados: true } });
      toast.success(`${r?.resubidos ?? ids.length} pedido(s) se están volviendo a subir, uno por uno`);
      setTexto("");
      setConfirmo(false);
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <details className="card volver-a-subir">
      <summary className="card-title">↻ Volver a subir pedidos cancelados en Dropi</summary>
      <p className="muted small">
        Para pedidos que ya estaban en Dropi y se cancelaron allá (por ejemplo, porque el proveedor cambió la generación de guías).
        Pega los <strong>ID de los pedidos de LucidSales</strong> (uno por línea o separados por coma). Se suben otra vez ya, con
        todas las validaciones, aunque estén Confirmados y sin tomarlos por repetidos.
      </p>
      <textarea rows={5} value={texto} onChange={(e) => setTexto(e.target.value)} placeholder={"8779387\n8776938\n…"} />
      <label className="check-linea">
        <input type="checkbox" checked={confirmo} onChange={(e) => setConfirmo(e.target.checked)} />
        Ya cancelé estas {ids.length || ""} órdenes en Dropi (si no, quedarían dobles)
      </label>
      <button type="button" className="btn primary" disabled={!ids.length || !confirmo || enviando} onClick={() => void enviar()}>
        {enviando ? "Enviando…" : `Volver a subir ${ids.length || ""} pedido(s)`}
      </button>
    </details>
  );
}
