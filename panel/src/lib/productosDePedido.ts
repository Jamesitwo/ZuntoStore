// Productos distintos de un pedido de la lista de LucidSales.
// Con las lineas (`Json`) se cuentan por product_id; si la lista solo trae el
// texto `producto`, se separa por comas / ; / | / saltos (no por "+": hay
// combos que lo llevan en el nombre) y se quitan
// las cantidades ("2 x Taladro", "Taladro x2").

const norm = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

function lineas(p: any): any[] {
  let j = p?.Json;
  if (typeof j === "string") {
    try {
      j = JSON.parse(j);
    } catch {
      j = null;
    }
  }
  return Array.isArray(j) ? j : [];
}

/** Nombres (o ids) de los productos distintos del pedido. */
export function productosDistintos(p: any): string[] {
  const ls = lineas(p);
  if (ls.length) {
    const ids = new Set(ls.map((l) => String(l?.product_id ?? l?.productId ?? l?.name ?? "")).filter(Boolean));
    if (ids.size) return [...ids];
  }
  const texto = String(p?.producto ?? "").trim();
  if (!texto) return [];
  const partes = texto
    .split(/\s*(?:,|;|\||\n)\s*/)
    .map((x) =>
      x
        .replace(/^\s*\d+\s*(?:x|und\.?|unidades?)\s+/i, "")
        .replace(/\s*(?:\(?\s*x\s*\d+\s*\)?|\(\s*\d+\s*\))\s*$/i, "")
        .trim(),
    )
    .filter((x) => x.length > 1);
  return [...new Set(partes.map(norm))];
}

export const variosProductos = (p: any) => productosDistintos(p).length > 1;
