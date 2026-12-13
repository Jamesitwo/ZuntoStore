// Productos distintos de un pedido de la lista de LucidSales.
//
// La lista (get-pedidos-light-data) trae en `producto` solo el PRIMER
// producto. Los productos de verdad van en `Observaciones`, que es un JSON
// con el historial que escribe LucidSales:
//   [{"desc":"Pedido creado por api"},
//    {"desc":"1 x Pistola De Impacto De 199v Dewalt; 1 x Taladro Dewalt 36 Voltios"},
//    {"desc":"2 x Árbol De Navidad Plegable - Color: Verde"}]   <- si se edita, otra entrada
// Vale la ULTIMA entrada con productos ("N x Nombre[ - Variante: valor]; ...").

const norm = (t: string) =>
  t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

const ES_LINEAS = /^\s*\d+\s*x\s+\S/i;

/** Texto de la ultima entrada de productos de las Observaciones. */
export function lineasDeObservaciones(obs: unknown): string[] {
  let lista: any = obs;
  if (typeof lista === "string") {
    try {
      lista = JSON.parse(lista);
    } catch {
      lista = [{ desc: lista }];
    }
  }
  if (!Array.isArray(lista)) return [];
  for (let i = lista.length - 1; i >= 0; i--) {
    const d = String(lista[i]?.desc ?? "");
    if (ES_LINEAS.test(d)) return d.split(/\s*;\s*/).filter((x) => ES_LINEAS.test(x));
  }
  return [];
}

/** "2 x Árbol De Navidad - Color: Verde" -> "arbol de navidad" */
function nombreDeLinea(l: string): string {
  return norm(l.replace(/^\s*\d+\s*x\s+/i, "").replace(/\s+-\s+[^-]*:.*$/, ""));
}

/** Nombres de los productos distintos del pedido. */
export function productosDistintos(p: any): string[] {
  const lineas = lineasDeObservaciones(p?.Observaciones);
  if (lineas.length) return [...new Set(lineas.map(nombreDeLinea).filter(Boolean))];
  const uno = norm(String(p?.producto ?? ""));
  return uno ? [uno] : [];
}

export const variosProductos = (p: any) => productosDistintos(p).length > 1;
