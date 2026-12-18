// Mapa de oficinas (Leaflet + OpenStreetMap). Leaflet se carga de un CDN la
// primera vez que se abre un mapa (no pesa en el panel si nadie lo usa).
// Cada oficina con coordenadas es un marcador; al tocarlo se ve su nombre,
// direccion y el boton para usarla en el pedido.
import { useEffect, useRef, useState } from "react";

const LEAFLET_JS = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js";
const LEAFLET_CSS = "https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css";

let cargaLeaflet: Promise<any> | null = null;
function cargarLeaflet(): Promise<any> {
  const w = window as any;
  if (w.L) return Promise.resolve(w.L);
  if (cargaLeaflet) return cargaLeaflet;
  cargaLeaflet = new Promise((res, rej) => {
    if (!document.querySelector(`link[href="${LEAFLET_CSS}"]`)) {
      const css = document.createElement("link");
      css.rel = "stylesheet";
      css.href = LEAFLET_CSS;
      document.head.appendChild(css);
    }
    const s = document.createElement("script");
    s.src = LEAFLET_JS;
    s.async = true;
    s.onload = () => (w.L ? res(w.L) : rej(new Error("Leaflet no cargó")));
    s.onerror = () => {
      cargaLeaflet = null;
      rej(new Error("No se pudo cargar el mapa (sin conexión con el CDN)"));
    };
    document.head.appendChild(s);
  });
  return cargaLeaflet;
}

/**
 * Coordenadas dentro de Colombia: Inter trae algunas oficinas con 0,0 o con
 * la latitud y la longitud al reves (-76.5, 3.3). Se corrigen las volteadas;
 * las que no caen en Colombia se descartan. -> [lat, lng] | null
 */
export function coordenadaColombia(lat: unknown, lng: unknown): [number, number] | null {
  const a = Number(lat);
  const b = Number(lng);
  if (!Number.isFinite(a) || !Number.isFinite(b) || (a === 0 && b === 0)) return null;
  const dentro = (la: number, lo: number) => la > -4.5 && la < 13.5 && lo > -82 && lo < -66.5;
  if (dentro(a, b)) return [a, b];
  if (dentro(b, a)) return [b, a];
  return null;
}

export interface PuntoMapa {
  id: string;
  lat: number;
  lng: number;
  titulo: string;
  detalle?: string;
  /** true: se pinta distinto (p. ej. la oficina que ya esta en el pedido). */
  destacado?: boolean;
}

const escapar = (t: string) => t.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function MapaOficinas({
  puntos,
  seleccionado,
  onElegir,
  textoBoton = "Usar esta dirección",
  alto = 340,
}: {
  puntos: PuntoMapa[];
  seleccionado?: string | null;
  onElegir?: (id: string) => void;
  textoBoton?: string;
  alto?: number;
}) {
  const caja = useRef<HTMLDivElement>(null);
  const mapa = useRef<any>(null);
  const capa = useRef<any>(null);
  const marcadores = useRef<Map<string, any>>(new Map());
  const elegir = useRef(onElegir);
  elegir.current = onElegir;
  const [error, setError] = useState<string | null>(null);

  // crear el mapa una vez
  useEffect(() => {
    let vivo = true;
    cargarLeaflet()
      .then((L) => {
        if (!vivo || !caja.current || mapa.current) return;
        mapa.current = L.map(caja.current, { scrollWheelZoom: false });
        // teselas de CARTO (datos de OpenStreetMap): los servidores de OSM
        // bloquean a las apps que no mandan Referer (el panel no lo manda)
        L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png", {
          maxZoom: 19,
          subdomains: "abcd",
          referrerPolicy: "strict-origin-when-cross-origin",
          attribution: "© OpenStreetMap · © CARTO",
        }).addTo(mapa.current);
        capa.current = L.layerGroup().addTo(mapa.current);
        // el boton del globo: se escucha en la caja (el popup es HTML)
        caja.current.addEventListener("click", (e) => {
          const b = (e.target as HTMLElement).closest("[data-elegir]") as HTMLElement | null;
          if (b) elegir.current?.(b.dataset.elegir!);
        });
        setError(null);
        pintar();
      })
      .catch((e) => vivo && setError(String(e?.message ?? e)));
    return () => {
      vivo = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pintar() {
    const L = (window as any).L;
    if (!L || !mapa.current || !capa.current) return;
    capa.current.clearLayers();
    marcadores.current.clear();
    const validos = puntos
      .map((p) => {
        const c = coordenadaColombia(p.lat, p.lng);
        return c ? { ...p, lat: c[0], lng: c[1] } : null;
      })
      .filter((p): p is PuntoMapa => p !== null);
    for (const p of validos) {
      const m = L.circleMarker([p.lat, p.lng], {
        radius: p.destacado ? 10 : 8,
        color: p.destacado ? "#15803d" : "#c2410c",
        weight: 2,
        fillColor: p.destacado ? "#22c55e" : "#f97316",
        fillOpacity: 0.85,
      });
      m.bindPopup(
        `<strong>${escapar(p.titulo)}</strong>` +
          (p.detalle ? `<br><span>${escapar(p.detalle)}</span>` : "") +
          `<br><a href="https://www.google.com/maps/search/?api=1&query=${p.lat},${p.lng}" target="_blank" rel="noreferrer">Abrir en Google Maps</a>` +
          (elegir.current && !p.destacado ? `<br><button type="button" class="btn sm" data-elegir="${escapar(p.id)}" style="margin-top:6px">${escapar(textoBoton)}</button>` : p.destacado ? `<br><em>En el pedido</em>` : ""),
      );
      m.bindTooltip(escapar(p.titulo));
      m.addTo(capa.current);
      marcadores.current.set(p.id, m);
    }
    if (validos.length === 1) mapa.current.setView([validos[0].lat, validos[0].lng], 15);
    else if (validos.length) mapa.current.fitBounds(L.latLngBounds(validos.map((p) => [p.lat, p.lng])), { padding: [24, 24], maxZoom: 16 });
    else mapa.current.setView([4.5709, -74.2973], 5);
    setTimeout(() => mapa.current?.invalidateSize(), 50);
  }

  // repintar cuando cambian las oficinas
  useEffect(pintar, [puntos, textoBoton]); // eslint-disable-line react-hooks/exhaustive-deps

  // la fila elegida en la lista: centrar y abrir su globo
  useEffect(() => {
    if (!seleccionado || !mapa.current) return;
    const m = marcadores.current.get(seleccionado);
    if (m) {
      mapa.current.setView(m.getLatLng(), Math.max(mapa.current.getZoom(), 15));
      m.openPopup();
    }
  }, [seleccionado]);

  const sinCoordenadas = puntos.filter((p) => !coordenadaColombia(p.lat, p.lng)).length;
  return (
    <div className="mapa-oficinas">
      {error ? <p className="banner warn small">{error}</p> : null}
      <div ref={caja} style={{ height: alto }} className="mapa-oficinas-caja" />
      {sinCoordenadas ? <p className="muted small">{sinCoordenadas} oficina(s) sin ubicación válida no aparecen en el mapa.</p> : null}
    </div>
  );
}
