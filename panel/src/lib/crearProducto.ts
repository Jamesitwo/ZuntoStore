// Crear en LucidSales un producto que viene de Dropi (desde el Creador IA),
// igual que lo hace el panel oficial: addproducto (nombre, valor y la primera
// variante) y luego updateproducto con la ficha completa.
import { auth, biblioteca, productos, urlsDeRespuesta } from "../api/endpoints";
import { backend, cabecerasBackend } from "../api/backend";
import { loadSession } from "../api/client";
import { armarCuerpoProducto, parsearMensajeInicial, serializarMensajeInicial } from "./productos";

/**
 * WhatsApp no acepta WEBP (muchas fotos de Dropi lo son): el servidor las
 * pasa a JPG y devuelve enlaces publicos. Las JPG/PNG quedan igual; si el
 * servidor no responde, quedan las originales.
 */
export async function imagenesParaWhatsApp(urls: string[]): Promise<string[]> {
  if (!urls.length) return urls;
  try {
    const r = await backend<{ ok: boolean; imagenes?: Array<{ original: string; url: string }> }>("/api/archivos/convertir", {
      method: "POST",
      body: { urls },
    });
    const mapa = new Map((r.imagenes ?? []).map((x) => [x.original, x.url]));
    return urls.map((u) => mapa.get(u) || u);
  } catch {
    return urls;
  }
}

const API_PROPIA = (import.meta.env.VITE_API_PROPIA as string | undefined) ?? "";
/** Fotos que ya estan en la biblioteca de LucidSales (no se vuelven a subir). */
const ES_DE_LUCID = /^https:\/\/[^/]*lucidsales\.co\//i;
// la misma foto (p. ej. la de la ficha y la de la bienvenida) se sube una vez
const copiadas = new Map<string, string>();

/**
 * Copia las fotos a la BIBLIOTECA DE LUCIDSALES para no depender de Dropi
 * (cuando quitan un producto de Dropi sus fotos desaparecen). El servidor
 * baja cada una (WEBP -> JPG, que WhatsApp no acepta WEBP) y el panel la sube
 * con POST /biblioteca/uploadS3File. Si una falla, queda como antes (el
 * enlace original o su JPG en zunto.store): nunca se pierde una foto.
 */
export async function imagenesALucid(urls: string[], idShop?: number | string | null): Promise<string[]> {
  if (!urls.length) return urls;
  const tienda = idShop ?? loadSession()?.tiendaActiva ?? null;
  if (!tienda) return imagenesParaWhatsApp(urls);
  const salida: string[] = [];
  const fallidas: number[] = [];
  for (const [i, u] of urls.entries()) {
    if (ES_DE_LUCID.test(u) || copiadas.has(`${tienda}|${u}`)) {
      salida.push(copiadas.get(`${tienda}|${u}`) ?? u);
      continue;
    }
    try {
      const r = await fetch(`${API_PROPIA}/api/archivos/imagen?url=${encodeURIComponent(u)}`, { headers: cabecerasBackend(), signal: AbortSignal.timeout(45000) });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const blob = await r.blob();
      const ext = r.headers.get("x-ext") || (blob.type === "image/png" ? "png" : "jpg");
      const archivo = new File([blob], `producto-${Date.now()}-${i + 1}.${ext}`, { type: blob.type || "image/jpeg" });
      const sub: any = await biblioteca.subir(archivo, tienda);
      const nueva = (Array.isArray(sub?.files) ? urlsDeRespuesta(sub.files) : urlsDeRespuesta(sub))[0];
      if (!nueva) throw new Error("LucidSales no devolvió la url");
      copiadas.set(`${tienda}|${u}`, nueva);
      salida.push(nueva);
    } catch (e) {
      console.warn("[fotos] no se pudo copiar a LucidSales:", u, e);
      salida.push(u);
      fallidas.push(i);
    }
  }
  // las que no se pudieron copiar: al menos sin WEBP
  if (fallidas.length) {
    const conv = await imagenesParaWhatsApp(fallidas.map((i) => salida[i]));
    fallidas.forEach((i, j) => (salida[i] = conv[j] ?? salida[i]));
  }
  return salida;
}

/** Pais de la tienda (47 = Colombia si no se sabe). */
export async function paisTienda(idEmpresa: number): Promise<number> {
  try {
    const r: any = await auth.shopNames([idEmpresa]);
    const arr = Array.isArray(r?.shopName) ? r.shopName : [];
    const fila = arr.find((s: any) => String(s?.id) === String(idEmpresa)) ?? arr[0] ?? null;
    const v = Number(fila?.selCountryId ?? fila?.Pais ?? fila?.pais ?? fila?.country);
    return Number.isFinite(v) && v > 0 ? v : 47;
  } catch {
    return 47;
  }
}

export function sku12(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  let s = "";
  for (let i = 0; i < 12; i++) s += abc[Math.floor(Math.random() * abc.length)];
  return s;
}

const fallo = (r: any, porDefecto: string) => {
  if (r?.ok === false || r?.error) throw new Error(r?.msg || (typeof r?.error === "string" ? r.error : porDefecto));
};

export interface DatosProductoNuevo {
  idEmpresa: number;
  nombre: string;
  precio: number;
  descripcion?: string;
  contenido?: string;
  caracteristicas?: string;
  modoUso?: string;
  imagenes?: string[];
  idDropi?: string | null;
  precioProveedor?: number | null;
  precioSugerido?: number | null;
}

/** Crea el producto y devuelve su id en LucidSales. */
export async function crearProductoLucid(d: DatosProductoNuevo): Promise<string> {
  const nombre = d.nombre.trim();
  if (!nombre) throw new Error("Falta el nombre del producto");
  if (!(d.precio > 0)) throw new Error("Falta el precio de venta");
  // las fotos se copian a la biblioteca de LucidSales (no dependen de Dropi)
  const imagenes = await imagenesALucid((d.imagenes ?? []).filter((u) => /^https:\/\//.test(u)).slice(0, 10), d.idEmpresa);
  const pais = await paisTienda(d.idEmpresa);
  const r: any = await productos.add({
    nombre,
    valor: String(Math.round(d.precio)),
    pais,
    sku: "",
    bundle: [
      {
        cant: 1,
        default: true,
        hide: false,
        name: "1 Unidad",
        precio: String(Math.round(d.precio)),
        resaltar: false,
        sku: sku12(),
        texto: "",
        imagenes,
      },
    ],
  });
  fallo(r, "LucidSales no creó el producto");
  const id = r?.insertID ?? r?.insertId ?? r?.id;
  if (!id) throw new Error("LucidSales creó el producto pero no devolvió su id: búscalo en Productos");

  // segundo paso: la ficha (descripcion, contenido, fotos, link de Dropi)
  try {
    await guardarFichaLucid(id, {
      Descripcion: d.descripcion ?? "",
      ContenidoPaquete: d.contenido ?? "",
      CaracteristicasTecnicas: d.caracteristicas,
      ModoDeUso: d.modoUso,
      imagenes: imagenes.map((image, i) => ({ image, star: i === 0 })),
      idProductoDropi: Number(d.idDropi) || 0,
      nameProductoDropi: d.idDropi ? nombre : "",
      precioBodega: d.precioProveedor ? String(d.precioProveedor) : undefined,
      precioSugerido: d.precioSugerido ? String(d.precioSugerido) : undefined,
    });
  } catch (e) {
    throw new Error(
      `El producto quedó creado en LucidSales (id ${id}) pero no se pudo guardar su ficha: ${e instanceof Error ? e.message : String(e)}. Complétala en Productos.`,
    );
  }
  return String(id);
}

/** Actualiza campos de la ficha de un producto existente (el resto queda igual). */
export async function guardarFichaLucid(id: string | number, cambios: Record<string, unknown>) {
  const g: any = await productos.get(id);
  fallo(g, "No se pudo leer el producto en LucidSales");
  const ficha = g?.product ?? g?.producto ?? g?.data ?? g;
  const edicion: Record<string, unknown> = { idProducto: id };
  for (const [k, v] of Object.entries(cambios)) if (v !== undefined) edicion[k] = v;
  const r: any = await productos.update(armarCuerpoProducto(ficha, edicion));
  fallo(r, "LucidSales no guardó la ficha");
}

/**
 * Pone la bienvenida (texto + fotos) como mensaje inicial del bot. Con las
 * versiones A/B nuevas reemplaza la version activa (o crea la A); si
 * LucidSales no la guarda asi, usa el mensaje inicial clasico.
 * Devuelve "versiones" | "clasico".
 */
export async function guardarMensajeInicialLucid(id: string | number, texto: string, fotos: string[] = []): Promise<"versiones" | "clasico"> {
  // las fotos van por WhatsApp (sin WEBP) y se copian a LucidSales
  fotos = await imagenesALucid(fotos.slice(0, 4));
  const pasos = [
    { type: "mensaje_inicial_texto", content: texto, id: Date.now() },
    ...(fotos.length ? [{ type: "mensaje_inicial_imagenes", content: fotos.slice(0, 4), id: Date.now() + 1 }] : []),
  ];
  const mensaje = serializarMensajeInicial(pasos);
  const g: any = await productos.get(id);
  fallo(g, "No se pudo leer el producto en LucidSales");
  const ficha = g?.product ?? g?.producto ?? g?.data ?? g;
  const actuales = (Array.isArray(ficha?.initialMessages) ? ficha.initialMessages : []).filter((m: any) => m && m.letter);
  let versiones: any[];
  if (actuales.length) {
    const k = Math.max(0, actuales.findIndex((m: any) => m.enabled !== false));
    versiones = actuales.map((v: any, i: number) => (i === k ? { ...v, message: mensaje, enabled: true } : v));
  } else {
    versiones = [{ letter: "A", sales: 0, views: 0, enabled: true, message: mensaje }];
  }
  const cuerpo = armarCuerpoProducto(ficha, { idProducto: id });
  cuerpo.initialMessages = versiones;
  fallo(await productos.update(cuerpo), "LucidSales no guardó el mensaje inicial");
  // ¿quedo? se vuelve a leer
  try {
    const g2: any = await productos.get(id);
    const f2 = g2?.product ?? g2?.producto ?? g2;
    const quedo = (Array.isArray(f2?.initialMessages) ? f2.initialMessages : []).some(
      (m: any) => serializarMensajeInicial(parsearMensajeInicial(m?.message)) === mensaje,
    );
    if (quedo) return "versiones";
    // respaldo: el mensaje inicial clasico
    const cuerpo2 = armarCuerpoProducto(f2, { idProducto: id, MensajeInicial: mensaje, personalizarMensajeInicial: 1 });
    fallo(await productos.update(cuerpo2), "LucidSales no guardó el mensaje inicial");
    return "clasico";
  } catch (e) {
    throw e instanceof Error ? e : new Error(String(e));
  }
}

/**
 * Agrega el producto al Google Sheets de productos (por el Apps Script de la
 * hoja). Devuelve "agregado" | "ya-estaba" | "sin-script" (no esta conectado).
 */
export async function agregarAlSheet(d: {
  nombre: string;
  idDropi: string | null | undefined;
  nombreDropi?: string | null;
  dropiLink?: string | null;
}): Promise<"agregado" | "ya-estaba" | "sin-script"> {
  if (!d.idDropi) throw new Error("El producto no tiene el id de Dropi");
  try {
    const r: any = await backend("/api/dropi/productos/agregar", {
      method: "POST",
      body: {
        Nombre: d.nombre,
        idProductoDropi: String(d.idDropi),
        nameProductoDropi: d.nombreDropi ?? d.nombre,
        dropiLink: d.dropiLink ?? `https://app.dropi.co/dashboard/product-details/${d.idDropi}`,
      },
    });
    return r?.yaEstaba ? "ya-estaba" : "agregado";
  } catch (e: any) {
    if (e?.status === 409 || /Conecta primero el script/.test(String(e?.message ?? e))) return "sin-script";
    throw e;
  }
}
