// Cambios de precio en Dropi de los productos que vendemos (los del Google
// Sheets). Los detecta el servidor despues de cada foto nocturna del catalogo
// y avisa al admin por Lucid Bot; aqui se ven y se marcan como vistos.
// Solo alerta: no cambia precios en ningun lado.
import { useCallback, useEffect, useState } from "react";
import { backend, backendSuave } from "../api/backend";
import { errMsg } from "../api/client";
import { useToast } from "./Toast";

interface CambioPrecio {
  clave: string;
  id: string;
  nombre: string;
  antes: number;
  ahora: number;
  cambio: number;
  sugeridoAntes: number | null;
  sugeridoAhora: number | null;
  desde: string;
  dia: string;
  visto: boolean;
}

const pesos = (n: number | null | undefined) => (typeof n === "number" ? `$${Math.round(n).toLocaleString("es-CO").replace(/,/g, ".")}` : "—");

export function CambiosPrecio({ compacto = false }: { compacto?: boolean }) {
  const toast = useToast();
  const [lista, setLista] = useState<CambioPrecio[] | null>(null);
  const [vigilados, setVigilados] = useState(0);
  const [ultimoDia, setUltimoDia] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(() => {
    void backendSuave<{ ok: boolean; alertas?: CambioPrecio[]; vigilados?: number; ultimoDia?: string }>("/api/catalogo/precios").then((r) => {
      setLista(r?.ok ? r.alertas ?? [] : []);
      setVigilados(r?.vigilados ?? 0);
      setUltimoDia(r?.ultimoDia || null);
    });
  }, []);
  useEffect(cargar, [cargar]);

  const visto = async (clave?: string) => {
    setOcupado(true);
    try {
      await backend("/api/catalogo/precios/visto", { method: "POST", body: clave ? { clave } : {} });
      cargar();
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setOcupado(false);
    }
  };

  if (!lista || (!lista.length && compacto)) return null;

  return (
    <section className="card cambios-precio">
      <div className="card-title row between wrap">
        <span>💲 Cambios de precio en Dropi</span>
        {lista.length > 1 ? (
          <button type="button" className="btn ghost sm" disabled={ocupado} onClick={() => void visto()}>
            Marcar todos como vistos
          </button>
        ) : null}
      </div>
      {!lista.length ? (
        <p className="muted small" style={{ margin: 0 }}>
          Ningún cambio de precio pendiente. Cada noche, con la revisión del catálogo de Dropi, se compara el precio de los {vigilados || ""}{" "}
          productos del Google Sheets{ultimoDia ? ` (última revisión: ${ultimoDia})` : ""}; si un proveedor lo cambia, aparece aquí y te llega
          el aviso por Lucid Bot.
        </p>
      ) : (
        <div className="cambios-lista">
          {lista.map((a) => {
            const sube = a.ahora > a.antes;
            return (
              <div key={a.clave} className={`cambio-precio ${sube ? "sube" : "baja"}`}>
                <div className="cambio-info">
                  <strong>{a.nombre}</strong>
                  <span className="muted small">
                    ID Dropi {a.id} · entre el {a.desde} y el {a.dia}
                    {a.sugeridoAntes !== a.sugeridoAhora && a.sugeridoAhora ? ` · sugerido ${pesos(a.sugeridoAntes)} → ${pesos(a.sugeridoAhora)}` : ""}
                  </span>
                </div>
                <div className="cambio-valor">
                  <span className="muted">{pesos(a.antes)}</span> → <strong>{pesos(a.ahora)}</strong>{" "}
                  <span className={`badge ${sube ? "badge-mal" : "badge-bien"}`}>
                    {sube ? "▲" : "▼"} {a.cambio > 0 ? "+" : ""}
                    {a.cambio}%
                  </span>
                </div>
                <div className="row gap">
                  <a className="btn sm" href={`https://app.dropi.co/dashboard/product-details/${a.id}`} target="_blank" rel="noreferrer">
                    Ver en Dropi
                  </a>
                  <button type="button" className="btn ghost sm" disabled={ocupado} onClick={() => void visto(a.clave)}>
                    Visto
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
