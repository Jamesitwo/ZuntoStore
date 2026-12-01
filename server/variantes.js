// Variantes de un producto de LucidSales (color, talla...).
//
// La linea del pedido trae `variation_id`, que es el `sku` de una combinacion
// en `mixedvariantes` (p. ej. ["Blanca", "150 cm"]). Los nombres de los
// atributos estan en `variantes` ("Copa", "Tamaño") y el id de esa misma
// combinacion en Dropi en `bundleVariantes[].variantes[].idVarianteDropi`.

const igual = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();
const mismosItems = (a = [], b = []) => a.length === b.length && a.every((x, i) => igual(x, b[i]));

/**
 * "Copa: Blanca; Tamaño: 150 cm" -> ["Blanca", "150 cm"] en el orden de los
 * atributos del producto. null si no calzan con los atributos.
 */
function itemsDeNombre(nombre, atributos) {
  const pares = String(nombre ?? "")
    .split(";")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) => {
      const i = x.indexOf(":");
      return i < 0 ? { attr: "", valor: x.trim() } : { attr: x.slice(0, i).trim(), valor: x.slice(i + 1).trim() };
    });
  if (!pares.length) return null;
  if (!atributos.length || pares.every((p) => !p.attr)) return pares.map((p) => p.valor);
  if (pares.length !== atributos.length) return null;
  const items = atributos.map((a) => pares.find((p) => igual(p.attr, a))?.valor);
  return items.every((x) => x !== undefined) ? items : null;
}

/**
 * producto: el de LucidSales (get-producto). variationId: el de la linea.
 * -> { id, items, nombre: "Copa: Blanca; Tamaño: 150 cm", idVarianteDropi, stock } | null
 */
export function varianteDeProducto(producto, variationId, nombreVariante = "") {
  const id = String(variationId ?? "").trim();
  if (!producto || !id) return null;
  const mixtas = Array.isArray(producto.mixedvariantes) ? producto.mixedvariantes : [];
  const atributos = (Array.isArray(producto.variantes) ? producto.variantes : []).map((v) => String(v?.nombre ?? "").trim());
  let mixta = mixtas.find((m) => String(m?.sku ?? "") === id);
  // si editaron el producto, LucidSales le cambia el sku a las combinaciones y
  // el del pedido ya no esta: se busca por el nombre que trae el pedido
  // ("Color: Verde" o "Copa: Blanca; Tamaño: 150 cm")
  if (!mixta && nombreVariante) {
    const items = itemsDeNombre(nombreVariante, atributos);
    if (items) mixta = mixtas.find((m) => mismosItems(m?.items ?? [], items));
  }
  if (!mixta) return null;
  const items = (Array.isArray(mixta.items) ? mixta.items : []).map((x) => String(x ?? "").trim());
  const nombre = items.map((x, i) => (atributos[i] ? `${atributos[i]}: ${x}` : x)).join("; ");
  let enDropi = null;
  for (const b of Array.isArray(producto.bundleVariantes) ? producto.bundleVariantes : []) {
    enDropi = (Array.isArray(b?.variantes) ? b.variantes : []).find((v) => mismosItems(v?.items ?? [], items));
    if (enDropi) break;
  }
  const idDropi = enDropi?.idVarianteDropi;
  return {
    id,
    items,
    nombre,
    idVarianteDropi: idDropi !== null && idDropi !== undefined && String(idDropi).trim() !== "" ? String(idDropi) : null,
    stock: Number.isFinite(Number(enDropi?.stock)) ? Number(enDropi.stock) : null,
  };
}
