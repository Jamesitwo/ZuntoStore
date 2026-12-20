// Stock de TODOS los productos del sheet, leido abriendo la ficha de cada uno
// en Dropi (el navegador del servidor). Corre en segundo plano, por lotes
// cortos (entre lote y lote la subida de pedidos puede usar el navegador) y
// guarda el resultado para verlo en el panel.
import fs from "node:fs";
import path from "node:path";

const LOTE = 8;

export function crearStockProductos({ ruta, productosDropi, leerFichas, esperaOcupadoMs = 15000, log = console } = {}) {
  const leer = () => {
    try {
      return JSON.parse(fs.readFileSync(ruta, "utf8"));
    } catch {
      return { filas: [], inicio: null, fin: null };
    }
  };
  const guardar = (d) => {
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    fs.writeFileSync(`${ruta}.tmp`, JSON.stringify(d));
    fs.renameSync(`${ruta}.tmp`, ruta);
  };

  let corriendo = null; // { total, hechos, inicio, quien, parar, error }

  /** Productos del sheet con link, uno por idProductoDropi. */
  async function productos() {
    const filas = await productosDropi.cargar({ forzar: true });
    if (!filas) throw new Error("No se pudo leer el sheet de productos");
    const lista = [];
    for (const [id, f] of filas) {
      const grupo = filas.grupos?.get(id) ?? [f];
      const conLink = grupo.find((x) => /product-details\/\d+/.test(x.dropiLink ?? "")) ?? f;
      lista.push({ idDropi: id, nombre: conLink.nombre || grupo.map((x) => x.nombre).find(Boolean) || "", url: conLink.dropiLink || "" });
    }
    return lista;
  }

  async function trabajar(lista, estado) {
    const previo = new Map(leer().filas.map((f) => [f.idDropi, f]));
    const filas = [];
    const sinLink = lista.filter((x) => !/^https:\/\/app\.dropi\.co\//.test(x.url));
    for (const x of sinLink) filas.push({ ...x, ok: false, motivo: "sin dropiLink en el sheet", ts: new Date().toISOString() });
    const conLink = lista.filter((x) => !sinLink.includes(x));
    estado.hechos = sinLink.length;
    for (let i = 0; i < conLink.length && !estado.parar; ) {
      const lote = conLink.slice(i, i + LOTE);
      const r = await leerFichas(lote.map((x) => x.url));
      if (r?.ocupado) {
        // la subida esta usando el navegador: se espera y se reintenta el lote
        await new Promise((ok) => setTimeout(ok, esperaOcupadoMs));
        continue;
      }
      const leidas = Array.isArray(r?.leidas) ? r.leidas : [];
      const ts = new Date().toISOString();
      lote.forEach((x, j) => {
        const l = leidas[j];
        if (!l) return;
        const antes = previo.get(x.idDropi);
        filas.push({ ...x, ...l, ts, ...(antes?.ok && typeof antes.stock === "number" ? { stockAntes: antes.stock } : {}) });
      });
      estado.hechos += leidas.length;
      if (r && r.ok === false) {
        estado.error = r.detalle ?? "Dropi no respondió";
        break;
      }
      i += lote.length;
      // guardado parcial: el panel ve el avance
      guardar({ filas: [...filas, ...[...previo.values()].filter((p) => !filas.some((f) => f.idDropi === p.idDropi))], inicio: estado.inicio, fin: null, total: lista.length });
    }
    const final = { filas, inicio: estado.inicio, fin: new Date().toISOString(), total: lista.length, ...(estado.error ? { error: estado.error } : {}), ...(estado.parar ? { detenido: true } : {}) };
    // lo que no se alcanzo a leer queda con el dato anterior
    for (const p of previo.values()) if (!filas.some((f) => f.idDropi === p.idDropi)) final.filas.push({ ...p, viejo: true });
    guardar(final);
    log.log?.(`[stock] ${filas.filter((f) => f.ok).length} de ${lista.length} productos leídos en Dropi${estado.error ? ` (se detuvo: ${estado.error})` : ""}`);
  }

  return {
    /** Arranca la lectura de todos (si no esta corriendo). */
    async iniciar({ quien = "" } = {}) {
      if (corriendo) return { ...this.estado(), ok: false, detalle: "Ya se está leyendo el stock" };
      const lista = await productos();
      if (!lista.length) return { ok: false, detalle: "El sheet no tiene productos" };
      corriendo = { total: lista.length, hechos: 0, inicio: new Date().toISOString(), quien, parar: false, error: null };
      const estado = corriendo;
      trabajar(lista, estado)
        .catch((e) => log.warn?.("[stock]", e?.message ?? e))
        .finally(() => {
          corriendo = null;
        });
      return { ok: true, total: lista.length };
    },
    parar() {
      if (corriendo) corriendo.parar = true;
      return { ok: true };
    },
    estado() {
      const d = leer();
      return {
        ok: true,
        corriendo: corriendo ? { total: corriendo.total, hechos: corriendo.hechos, inicio: corriendo.inicio, quien: corriendo.quien } : null,
        inicio: d.inicio ?? null,
        fin: d.fin ?? null,
        error: d.error ?? null,
        detenido: Boolean(d.detenido),
        filas: d.filas ?? [],
      };
    },
  };
}
