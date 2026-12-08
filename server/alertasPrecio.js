// Vigilante de precios de Dropi: el proveedor a veces sube (o baja) el precio
// sin avisar. Cada vez que la subida de pedidos abre la ficha de un producto
// en Dropi se lee su precio (registrar), y despues de cada foto nocturna del
// catalogo (si esta activa) tambien se compara el precio
// de los productos que vendemos (los del Google Sheets) con el ultimo que se
// conocia y, si cambio, queda una alerta en el panel y se avisa al admin por
// Lucid Bot. SOLO alerta: no cambia nada en LucidSales ni en Dropi.
//
// Archivo: { conocidos: { id: { precio, sugerido, dia } }, alertas: [...], ultimoDia }
import fs from "node:fs";
import path from "node:path";

const MAX_ALERTAS = 300;
const pesos = (n) => `$${Math.round(Number(n) || 0).toLocaleString("es-CO").replace(/,/g, ".")}`;

/**
 * @param {object} o
 * @param {string} o.ruta
 * @param {object} o.catalogo        crearCatalogoDropi (dias(), dia(fecha), fichas())
 * @param {object} o.productosDropi  sheet de productos (cargar({forzar}) -> Map id -> fila)
 * @param {(aviso: object) => Promise<any>} [o.notificar]
 */
export function crearAlertasPrecio({ ruta, catalogo, productosDropi, notificar = null, log = console }) {
  const leer = () => {
    try {
      return { conocidos: {}, alertas: [], ultimoDia: "", ...JSON.parse(fs.readFileSync(ruta, "utf8")) };
    } catch {
      return { conocidos: {}, alertas: [], ultimoDia: "" };
    }
  };
  const guardar = (d) => {
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    fs.writeFileSync(`${ruta}.tmp`, JSON.stringify(d, null, 1));
    fs.renameSync(`${ruta}.tmp`, ruta);
  };

  /** ids vigilados (los del sheet), para que el catalogo los guarde aunque no tengan stock */
  let vigilados = new Set();
  async function actualizarVigilados() {
    try {
      const filas = await productosDropi?.cargar?.({ forzar: true });
      if (filas) vigilados = new Set([...filas.keys()].map(Number).filter((n) => n > 0));
    } catch {
      /* sin sheet: se queda la lista anterior */
    }
    return vigilados;
  }

  /**
   * Compara la foto del dia `fecha` (por defecto la ultima) con lo conocido.
   * -> { ok, dia, revisados, nuevas: [...] }
   */
  async function revisar(fecha = null, { avisar = true } = {}) {
    const dias = catalogo?.dias?.() ?? [];
    const dia = fecha ?? dias.at(-1);
    if (!dia) return { ok: false, detalle: "Todavía no hay fotos del catálogo de Dropi" };
    const foto = await catalogo.dia(dia);
    if (!foto) return { ok: false, detalle: `No se pudo leer la foto del ${dia}` };
    const filasSheet = (await productosDropi?.cargar?.({ forzar: true }).catch(() => null)) ?? null;
    if (filasSheet) vigilados = new Set([...filasSheet.keys()].map(Number).filter((n) => n > 0));
    const fichas = (await catalogo.fichas?.().catch(() => ({}))) ?? {};
    const d = leer();
    const nuevas = [];
    let revisados = 0;
    for (const id of vigilados) {
      const fila = foto.get(id);
      if (!fila) continue; // ese dia no vino (sin stock o privado): se compara cuando vuelva
      const [, precio, sugerido] = fila;
      if (!(precio > 0)) continue;
      revisados++;
      const antes = d.conocidos[id];
      if (antes && antes.dia < dia && antes.precio > 0 && antes.precio !== precio) {
        const nombre =
          filasSheet?.get(String(id))?.nombre || filasSheet?.get(id)?.nombre || fichas[id]?.[0] || `Producto ${id}`;
        nuevas.push({
          clave: `${id}:${dia}`,
          id: String(id),
          nombre,
          antes: antes.precio,
          ahora: precio,
          cambio: Math.round(((precio - antes.precio) / antes.precio) * 1000) / 10,
          sugeridoAntes: antes.sugerido ?? null,
          sugeridoAhora: sugerido ?? null,
          desde: antes.dia,
          dia,
          visto: false,
        });
      }
      if (!antes || antes.dia <= dia) d.conocidos[id] = { precio, sugerido: sugerido ?? null, dia };
    }
    const ya = new Set(d.alertas.map((a) => a.clave));
    const agregar = nuevas.filter((a) => !ya.has(a.clave));
    d.alertas = [...agregar, ...d.alertas].slice(0, MAX_ALERTAS);
    d.ultimoDia = dia > (d.ultimoDia || "") ? dia : d.ultimoDia;
    guardar(d);
    if (agregar.length) {
      log.log?.(`[precios] ${dia}: ${agregar.length} cambio(s) de precio en Dropi`);
      if (avisar && notificar) {
        const lineas = agregar
          .slice(0, 8)
          .map((a) => `${a.nombre} (${a.id}): ${pesos(a.antes)} → ${pesos(a.ahora)} (${a.cambio > 0 ? "+" : ""}${a.cambio}%)`);
        try {
          await notificar({
            pedido: null,
            resultado: "cambio de precio",
            via: "Catálogo Dropi",
            detalle: `${agregar.length} producto(s) cambiaron de precio en Dropi: ${lineas.join(" · ")}${agregar.length > 8 ? " · …" : ""}`,
          });
        } catch (e) {
          log.warn?.("[precios] no se pudo avisar por Lucid Bot:", e?.message ?? e);
        }
      }
    }
    return { ok: true, dia, revisados, nuevas: agregar };
  }

  /**
   * Al arrancar: carga los ids del sheet y, la primera vez, aprende de las
   * fotos que ya hay (las dos ultimas) sin avisar por WhatsApp: asi no hay
   * que esperar dos noches para la primera comparacion.
   */
  async function iniciar() {
    await actualizarVigilados();
    try {
      if (leer().ultimoDia) return;
      const dias = catalogo?.dias?.() ?? [];
      for (const dia of dias.slice(-2)) await revisar(dia, { avisar: false });
    } catch (e) {
      log.warn?.("[precios] no se pudo leer el historial del catálogo:", e?.message ?? e);
    }
  }

  /** Hoy en Bogota (AAAA-MM-DD). */
  const hoy = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);

  /**
   * Precio visto en la ficha de Dropi al subir un pedido. Si es distinto del
   * ultimo conocido: alerta y aviso (una vez por cambio).
   * -> la alerta nueva | null
   */
  async function registrar({ productoUrl = "", idDropi = null, precio, nombre = "", pedido = null } = {}) {
    const id = String(idDropi ?? String(productoUrl).match(/product-details\/(\d+)/)?.[1] ?? "").replace(/\D/g, "");
    const valor = Math.round(Number(precio) || 0);
    if (!id || !(valor > 0)) return null;
    const d = leer();
    const antes = d.conocidos[id];
    const dia = hoy();
    d.conocidos[id] = { precio: valor, sugerido: antes?.sugerido ?? null, dia, nombre: nombre || antes?.nombre || "" };
    if (!antes || !(antes.precio > 0) || antes.precio === valor) {
      guardar(d);
      return null;
    }
    let nombreFinal = nombre || antes.nombre || "";
    if (!nombreFinal) {
      try {
        nombreFinal = (await productosDropi?.cargar?.())?.get(id)?.nombre || "";
      } catch {
        /* sin sheet */
      }
    }
    const alerta = {
      clave: `${id}:${valor}:${dia}`,
      id,
      nombre: nombreFinal || `Producto ${id}`,
      antes: antes.precio,
      ahora: valor,
      cambio: Math.round(((valor - antes.precio) / antes.precio) * 1000) / 10,
      sugeridoAntes: antes.sugerido ?? null,
      sugeridoAhora: antes.sugerido ?? null,
      desde: antes.dia,
      dia,
      visto: false,
      origen: "subida",
      ...(pedido ? { pedido: String(pedido) } : {}),
    };
    if (d.alertas.some((a) => a.clave === alerta.clave)) {
      guardar(d);
      return null;
    }
    d.alertas = [alerta, ...d.alertas].slice(0, MAX_ALERTAS);
    guardar(d);
    log.log?.(`[precios] ${alerta.nombre} (${id}): ${pesos(alerta.antes)} -> ${pesos(alerta.ahora)} (visto al subir un pedido)`);
    if (notificar) {
      try {
        await notificar({
          pedido: null,
          resultado: "cambio de precio",
          via: "Dropi",
          detalle: `${alerta.nombre} (${id}) cambió de precio en Dropi: ${pesos(alerta.antes)} → ${pesos(alerta.ahora)} (${alerta.cambio > 0 ? "+" : ""}${alerta.cambio}%), visto al subir ${pedido ? `el pedido ${pedido}` : "un pedido"}`,
        });
      } catch (e) {
        log.warn?.("[precios] no se pudo avisar por Lucid Bot:", e?.message ?? e);
      }
    }
    return alerta;
  }

  return {
    revisar,
    registrar,
    iniciar,
    actualizarVigilados,
    vigilados: () => vigilados,
    /** Alertas para el panel (las no vistas primero). */
    lista({ todas = false } = {}) {
      const d = leer();
      const alertas = todas ? d.alertas : d.alertas.filter((a) => !a.visto);
      return { ok: true, alertas, ultimoDia: d.ultimoDia, vigilados: Object.keys(d.conocidos).length };
    },
    /** Marca como vista una alerta (clave) o todas. */
    visto(clave = null) {
      const d = leer();
      let n = 0;
      for (const a of d.alertas) {
        if (!a.visto && (!clave || a.clave === clave)) {
          a.visto = true;
          n++;
        }
      }
      guardar(d);
      return { ok: true, vistas: n };
    },
  };
}
