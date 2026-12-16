// Nucleo del agente de Dropi: decide si un pedido se puede subir.
//
// Division de responsabilidades (acordada):
//   * El LLM SOLO extrae datos del chat ({producto, precioAcordado, cantidad,
//     direccion, clienteConfirmo}). Ver `extraerConversacion`.
//   * La COMPARACION es determinista, aca en codigo: numero contra numero,
//     texto contra texto. Si el modelo se equivoca extrayendo, el pedido se
//     frena; nunca sube uno con precio malo porque el modelo "penso" que iba bien.
//
// Todo lo de comparacion es puro y sin red: se puede probar sin LLM ni APIs.

import { diasHasta, fechaDeExtraccion } from "./fechaEntrega.js";
import { candidatosNumeroPegado } from "./validadorDireccion.js";
import { claveCalle, conBarrioDelChat, recogeEnOficina, validarDireccion } from "./direccionColombia.js";

/** Separa los acentos y baja a minusculas: "Medellin" == "medellín". */
export function normalizarTexto(v) {
  return String(v ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

/**
 * "84.900" -> 84900   |   "84.900,50" -> 84900.5   |   "$ 84,900.50" -> 84900.5
 *
 * En Colombia el punto es de miles y la coma de decimal. Si solo hay un
 * separador y le siguen 3 digitos, se trata como miles (84.900 = 84900).
 */
export function parsearPrecio(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  const t = String(v ?? "").replace(/[^\d.,-]/g, "");
  if (!t || !/\d/.test(t)) return null;

  const coma = t.lastIndexOf(",");
  const punto = t.lastIndexOf(".");
  const sep = Math.max(coma, punto);
  if (sep === -1) return Number(t.replace(/-/g, "")) || 0;

  const decimales = t.length - sep - 1;
  const hayAmbos = coma > -1 && punto > -1;

  // solo un separador + 3 digitos detras => miles ("84.900")
  if (!hayAmbos && decimales === 3) {
    const n = Number(t.replace(/[.,]/g, ""));
    return Number.isFinite(n) ? n : null;
  }
  if (!hayAmbos && decimales !== 3) {
    // separador decimal simple: "84.5" -> 84.5
    const limpio = t.replace(/[.,]/g, (c, i) => (i === sep ? "." : ""));
    const n = Number(limpio);
    return Number.isFinite(n) ? n : null;
  }
  // hay punto y coma: el de mas a la derecha es el decimal
  const enteros = t.slice(0, sep).replace(/[.,]/g, "");
  const decimal = t.slice(sep + 1).replace(/[.,]/g, "");
  const n = Number(`${enteros}.${decimal}`);
  return Number.isFinite(n) ? n : null;
}

/** Palabras que no aportan al emparejamiento ("el", "de", "ese"...). */
const VACIAS = new Set([
  "el", "la", "los", "las", "de", "del", "que", "un", "una", "unos", "unas", "y", "o",
  "a", "en", "por", "para", "con", "ese", "esa", "eso", "este", "esta", "esto", "mi",
  "su", "tu", "me", "lo", "al", "se", "es", "como", "mas", "muy", "hay", "tiene",
  "quiero", "dame", "favor", "porfa",
]);

/** Tokens sin acentos ni simbolos y sin palabras vacias. */
function tokens(v) {
  return normalizarTexto(v)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !VACIAS.has(t));
}

/**
 * ¿El token del chat corresponde a alguno del producto?
 * Tolera sufijos y variaciones: "68" casa con "68v", "cra" con "carrera".
 */
function tokenCasa(t, conjunto) {
  for (const p of conjunto) {
    if (p === t) return true;
    if (p.startsWith(t) || t.startsWith(p)) return true;
    if (t.length >= 4 && p.includes(t)) return true;
  }
  return false;
}

/**
 * Palabras que hacen de un producto OTRO producto: un combo o kit no es la
 * pieza sola ("COMBO Cargador 12V PRO + KIT DE RACHES" no es "Cargador 12V PRO").
 */
const MARCAS_COMBO = /\b(combo|combos|kit|kits|pack|packs|set|sets|juego|juegos|paquete|paquetes|duo|trio|2x1|3x2)\b|\+/;

/** La marca de combo que trae el chat y no trae el producto del pedido (o null). */
function comboDeMas(chat, producto) {
  const m = normalizarTexto(chat).match(MARCAS_COMBO);
  if (!m) return null;
  const marca = m[0];
  const prod = normalizarTexto(producto);
  // el producto tambien es un combo/kit/pack: no es "de mas"
  if (MARCAS_COMBO.test(prod)) return null;
  return marca === "+" ? "un producto + otro" : `«${marca}»`;
}

/** Cuanto del chat aparece en el objetivo: 0..1. */
function cobertura(chat, objetivo) {
  const a = tokens(chat);
  if (!a.length) return { valor: 0, tokens: 0 };
  const conjunto = new Set(tokens(objetivo));
  if (!conjunto.size) return { valor: 0, tokens: a.length };
  const casa = a.filter((t) => tokenCasa(t, conjunto)).length;
  return { valor: casa / a.length, tokens: a.length };
}

/**
 * ¿El producto del chat se parece al del pedido?
 * Compara por solapamiento de palabras, no por igualdad exacta: la gente
 * escribe "el taladro ese" y el catalogo dice "Taladro Inalambrico 68V".
 */
export function coincideProducto(chat, catalogo) {
  // acepta ["Taladro"] o [{nombre:"Taladro", variante?:{nombre}}] (como viene en resumen.productos)
  const items = (Array.isArray(catalogo) ? catalogo : [catalogo])
    .map((x) =>
      x && typeof x === "object"
        ? { nombre: String(x.nombre ?? x.name ?? x.producto ?? ""), variante: String(x.variante?.nombre ?? "") }
        : { nombre: String(x ?? ""), variante: "" },
    )
    .filter((x) => x.nombre);
  if (!tokens(chat).length) {
    return { ok: false, razon: "no se entendio el producto del chat", nombre: "" };
  }
  if (!items.length) {
    return { ok: false, razon: "el pedido no trae productos para comparar", nombre: "" };
  }

  let mejor = null;
  for (const { nombre, variante } of items) {
    // con variante, sus valores tambien cuentan ("Arbol ... (Copa: Blanca - Tamaño: 150 cm)")
    const completo = variante ? `${nombre} ${variante}` : nombre;
    const c = cobertura(chat, completo);
    // y al reves: todo el nombre del catalogo esta en el chat (el chat trae de mas)
    const alReves = cobertura(nombre, chat);
    if (c.valor >= 0.5 || (alReves.valor >= 0.99 && alReves.tokens >= 2)) {
      const combo = comboDeMas(chat, completo);
      if (combo) {
        return {
          ok: false,
          razon: `el chat pide un combo (${combo}: "${String(chat).slice(0, 80)}") y el pedido es solo "${completo}"`,
          nombre,
        };
      }
      const v = varianteDistinta(chat, variante);
      if (v) return { ok: false, razon: v, nombre };
      return { ok: true, razon: "", nombre: completo };
    }
    if (!mejor || c.valor > mejor.valor) {
      mejor = { ok: false, razon: `sin coincidencia con "${nombre}"`, nombre, valor: c.valor };
    }
  }
  return mejor;
}

/**
 * Medidas de longitud del texto, pasadas a centimetros: "1,50 m" -> 150,
 * "150 cm" -> 150, "1.5 metros" -> 150, "90cm" -> 90.
 */
export function medidasCm(texto) {
  const out = [];
  const re = /(\d+(?:[.,]\d+)?)\s*(cm|cms|centimetros?|mts?|metros?|m)(?![a-z])/g;
  for (const m of normalizarTexto(texto).matchAll(re)) {
    const n = Number(m[1].replace(",", "."));
    if (!Number.isFinite(n)) continue;
    const cm = m[2].startsWith("c") ? n : n * 100;
    const r = Math.round(cm);
    if (r > 0 && !out.includes(r)) out.push(r);
  }
  return out;
}

/**
 * ¿El chat pide OTRA variante? Si menciona algun valor de la variante del
 * pedido ("blanca") pero no todos ("90 cm" en vez de "150 cm"), no es la misma.
 * Si no menciona ninguno, no se puede saber: no frena.
 */
function varianteDistinta(chat, variante) {
  if (!variante) return null;
  const valores = variante
    .split(";")
    .map((x) => x.split(":").slice(1).join(":") || x)
    .map((x) => normalizarTexto(x).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (!valores.length) return null;
  const t = ` ${normalizarTexto(chat).replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ")} `;
  const enChat = medidasCm(chat);
  const estan = valores.filter((v) => {
    if (t.includes(` ${v} `)) return true;
    // medidas en otra unidad: "1,50 m" = "150 cm" = "1.5 metros"
    const m = medidasCm(v);
    return m.length > 0 && m.every((x) => enChat.includes(x));
  });
  if (!estan.length || estan.length === valores.length) return null;
  return `variante: en el chat no coincide con la del pedido (${variante})`;
}

/**
 * ¿El precio del chat calza con el pedido?
 * Se acepta que el cliente haya citado el total (con envio) o solo el producto,
 * y tambien el precio del producto + el envio que se le dijo en el chat
 * ("99.900 y el envio 20.000" = 119.900) o el total que dijo el chat.
 */
export function coincidePrecio(precioChat, resumen, tolerancia = 0.01, { envio = null, total = null } = {}) {
  let p = parsearPrecio(precioChat);
  // el chat solo dio el total (con envio): se compara ese total
  let soloTotal = false;
  if (p === null) {
    const t = parsearPrecio(total);
    if (t === null || t <= 0) return { ok: false, razon: "no se entendio el precio del chat", valor: null };
    p = t;
    soloTotal = true;
  }

  const candidatos = [
    ["Total", parsearPrecio(resumen?.total)],
    ["SubTotal", parsearPrecio(resumen?.subtotal)],
  ];
  const envioChat = parsearPrecio(envio);
  const totalChat = parsearPrecio(total);
  const lecturas = [[p, soloTotal ? ` (total del chat ${p}; el chat no dio el precio del producto solo)` : ""]];
  if (!soloTotal && envioChat !== null && envioChat > 0) lecturas.push([p + envioChat, ` (${p} + envío ${envioChat} del chat)`]);
  if (!soloTotal && totalChat !== null && totalChat > 0 && totalChat !== p) lecturas.push([totalChat, ` (total del chat ${totalChat})`]);
  for (const [valor, como] of lecturas) {
    for (const [campo, v] of candidatos) {
      if (v === null || v === 0) continue;
      const dif = Math.abs(valor - v) / v;
      if (dif <= tolerancia) return { ok: true, razon: `coincide con ${campo}${como}`, valor: p };
    }
  }
  const detalle = candidatos
    .filter(([, v]) => v !== null)
    .map(([c, v]) => `${c}=${v}`)
    .join(" / ");
  const extra = soloTotal ? " (total del chat)" : envioChat ? ` (con envío ${envioChat}: ${p + envioChat})` : "";
  return { ok: false, razon: `el chat dice ${p}${extra} y el pedido ${detalle || "sin totales"}`, valor: p };
}

/** ¿La direccion del chat se parece a la del pedido? (contencion de palabras) */
export function coincideDireccion(chat, pedido, { referencias = "" } = {}) {
  // "25_63" o "25–63" = "25-63" (el guion bajo pegaba los numeros)
  const limpiar = (v) => String(v ?? "").replace(/[_–—]/g, "-");
  chat = limpiar(chat);
  pedido = limpiar(pedido);
  referencias = limpiar(referencias);
  if (!tokens(chat).length) {
    return { ok: false, razon: "no se entendio la direccion del chat" };
  }
  if (!tokens(pedido).length) {
    return { ok: false, razon: "el pedido no tiene direccion para comparar" };
  }
  // el mismo texto: coincide (aunque no se entienda su formato)
  if (tokens(chat).join(" ") === tokens(pedido).join(" ")) return { ok: true, razon: "" };
  // misma calle y numeros (aunque una traiga ciudad o barrio de mas): coincide
  const kChat = claveCalle(chat);
  if (kChat && kChat === claveCalle(pedido)) return { ok: true, razon: "" };
  // el pedido con sus referencias (barrio, conjunto...) es lo que se envia
  const objetivo = `${pedido} ${referencias ?? ""}`;
  // el chat suele traer de mas (nombre, ciudad, telefono): se mira tambien al
  // reves, si TODO lo del pedido esta en el chat
  const c = cobertura(chat, objetivo);
  const alReves = cobertura(objetivo, chat);
  // numeros de la direccion (no telefonos ni cedulas)
  // (con los de un digito: "casa 9")
  // (el tipo de via pegado al numero tambien: "Cr125B" = "Cr 125B")
  // (los barrios con fecha, "9 de Agosto", "20 de Julio", no son numeros de la direccion)
  const numeros = (v) =>
    new Set(
      normalizarTexto(v)
        .replace(/\b\d{1,2}\s+de\s+(enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|setiembre|octubre|noviembre|diciembre)\b/g, " ")
        .replace(/([a-z])(\d)/g, "$1 $2")
        .match(/\b\d{1,5}[a-z]?\b/g) ?? [],
    );
  const numerosChat = numeros(chat);
  const numerosPedido = numeros(objetivo);
  const numerosCoinciden =
    numerosChat.size > 0 &&
    numerosChat.size === numerosPedido.size &&
    [...numerosChat].every((n) => numerosPedido.has(n));
  // letras de manzana, bloque, torre... ("Manzana B" no es "Manzana C")
  const letras = (v) => {
    const m = new Map();
    for (const [, k, l] of normalizarTexto(v).matchAll(/\b(manzana|manz|mza|mz|bloque|bl|torre|tr|interior|int|etapa)\.?\s+([a-z])\b/g)) {
      const g = /^m/.test(k) ? "mz" : /^b/.test(k) ? "bl" : /^t/.test(k) ? "tr" : /^i/.test(k) ? "int" : "et";
      m.set(g, l);
    }
    return m;
  };
  const lChat = letras(chat);
  const lPedido = letras(objetivo);
  const letrasCoinciden = [...lChat].every(([g, l]) => !lPedido.has(g) || lPedido.get(g) === l);
  return numerosCoinciden && letrasCoinciden && (c.valor >= 0.75 || alReves.valor >= 0.9)
    ? { ok: true, razon: "" }
    : {
        ok: false,
        razon: `chat "${chat}" vs pedido "${[pedido, referencias].filter(Boolean).join(", ")}" (coincidencia ${Math.round(Math.max(c.valor, alReves.valor) * 100)}%)`,
      };
}

/** Productos distintos por pedido que se suben (una orden de Dropi por cada uno). */
export const MAX_LINEAS = 5;

/**
 * Pedido con varios productos: cada linea tiene que estar en lo que pidio el
 * cliente (uno a uno), con la misma cantidad y, si el chat da el precio de
 * ese producto, el mismo precio (unitario o total de la linea).
 */
export function compararLineas(lineas, extraido) {
  const delChat = Array.isArray(extraido?.productos) ? [...extraido.productos] : [];
  const usados = new Set();
  const faltan = [];
  const cantidadesMal = [];
  const preciosMal = [];
  const parejas = [];
  for (const [i, l] of lineas.entries()) {
    const nombreLinea = l.variante?.nombre ? `${l.nombre} (${l.variante.nombre})` : l.nombre;
    let k = -1;
    for (const [j, c] of delChat.entries()) {
      if (usados.has(j)) continue;
      if (coincideProducto(c.producto, [l]).ok) {
        k = j;
        break;
      }
    }
    if (k < 0) {
      faltan.push(nombreLinea || `línea ${i + 1}`);
      continue;
    }
    usados.add(k);
    const c = delChat[k];
    parejas.push(`"${c.producto}" -> ${nombreLinea}`);
    if (Number(c.cantidad) !== Number(l.cantidad)) {
      cantidadesMal.push(`${nombreLinea}: chat ${c.cantidad}, pedido ${l.cantidad}`);
    }
    if (c.precio !== null && c.precio !== undefined) {
      const unit = parsearPrecio(l.precio);
      const total = unit !== null ? unit * (Number(l.cantidad) || 1) : null;
      const cerca = (a, b) => a !== null && b !== null && b > 0 && Math.abs(a - b) / b <= 0.01;
      if (!cerca(Number(c.precio), unit) && !cerca(Number(c.precio), total)) {
        preciosMal.push(`${nombreLinea}: chat ${c.precio}, pedido ${unit ?? "sin precio"}${Number(l.cantidad) > 1 ? ` c/u (${total})` : ""}`);
      }
    }
  }
  const sobran = delChat.filter((_, j) => !usados.has(j)).map((c) => c.producto);
  const sinLista = delChat.length === 0;
  return {
    productos: {
      ok: !sinLista && !faltan.length && !sobran.length,
      detalle: sinLista
        ? "la IA no leyó la lista de productos del chat"
        : faltan.length || sobran.length
          ? [faltan.length ? `en el chat no aparece: ${faltan.join(", ")}` : "", sobran.length ? `el chat pide además: ${sobran.join(", ")}` : ""].filter(Boolean).join("; ")
          : `todos coinciden: ${parejas.join(" · ")}`,
    },
    cantidades: {
      ok: !sinLista && !faltan.length && !cantidadesMal.length,
      detalle: cantidadesMal.length ? cantidadesMal.join("; ") : faltan.length || sinLista ? "no se pudo comparar" : "coinciden en todos los productos",
    },
    precios: {
      ok: !sinLista && !faltan.length && !preciosMal.length,
      detalle: preciosMal.length
        ? `no coincide el precio de: ${preciosMal.join("; ")}`
        : faltan.length || sinLista
          ? "no se pudo comparar"
          : "el precio de cada producto coincide (o el chat no lo dio por separado)",
    },
  };
}

/**
 * Valida el pedido contra lo extraido del chat.
 * Devuelve {ok, checks:[{campo, ok, detalle}]} con TODO evaluado (no corta en
 * el primer fallo) para que el usuario vea el cuadro completo de una mirada.
 */
export function validarPedido(resumen, extraido, { oficina = null } = {}) {
  const checks = [];
  // direccion de ENVIO (la del pedido): formato colombiano; la IA solo la
  // descompone, las reglas y la verificacion de numeros son del codigo.
  // Si recoge en oficina no hay calle que validar: la oficina la elige Dropi.
  const dirEnvio = oficina
    ? { ok: true, detalle: `recoge en oficina de ${oficina}: no lleva calle, la oficina se elige en Dropi`, normalizada: null }
    : validarDireccion(resumen?.direccion, extraido?.direccionEnvio ?? null, {
        // + el barrio que el cliente dio en el chat si el pedido no lo trae
        referencias: conBarrioDelChat(resumen?.direccion, resumen?.referencias, extraido?.barrio),
        confirmadaEnChat: extraido?.direccion ?? "",
      });
  // numero pegado ("Cra 110AA #3021"): no se adivina aqui; el mapa decide
  // como se separa en el paso siguiente (si no lo confirma, no se sube)
  if (!oficina && !dirEnvio.ok) {
    const cands = candidatosNumeroPegado(resumen?.direccion);
    if (cands.length) {
      dirEnvio.ok = true;
      dirEnvio.numeroPegado = true;
      dirEnvio.normalizada = null;
      dirEnvio.detalle = `el número viene pegado: el mapa decide cómo se separa (se prueba ${cands.map((c) => `«${c}»`).join(" y ")})`;
    }
  }

  const lineas = Array.isArray(resumen?.productos) ? resumen.productos : [];
  const unaLinea = lineas.length === 1;
  const varias = lineas.length > 1 && lineas.length <= MAX_LINEAS;
  checks.push({
    campo: "productos",
    ok: unaLinea || varias,
    detalle: unaLinea
      ? "un producto: una orden en Dropi"
      : varias
        ? `${lineas.length} productos: se sube una orden de Dropi por cada uno, uno después del otro`
        : lineas.length
          ? `el pedido trae ${lineas.length} productos (máximo ${MAX_LINEAS})`
          : "el pedido no trae productos",
  });

  if (varias) {
    // cada linea del pedido tiene que estar en el chat: producto, cantidad y precio
    const r = compararLineas(lineas, extraido);
    checks.push({ campo: "producto", ok: r.productos.ok, detalle: r.productos.detalle });
    checks.push({ campo: "cantidad", ok: r.cantidades.ok, detalle: r.cantidades.detalle });
    checks.push({ campo: "precioLineas", ok: r.precios.ok, detalle: r.precios.detalle });
  } else {
    const prod = coincideProducto(extraido?.producto, resumen?.productos ?? []);
    checks.push({
      campo: "producto",
      ok: prod.ok,
      detalle: prod.ok
        ? `chat "${extraido?.producto}" -> pedido "${prod.nombre}"`
        : prod.razon,
    });

    const cantidadPedido = unaLinea ? Number(lineas[0]?.cantidad) : NaN;
    const cantidadChat = Number(extraido?.cantidad);
    const cantidadOk =
      unaLinea && Number.isInteger(cantidadPedido) && cantidadPedido > 0 &&
      Number.isInteger(cantidadChat) && cantidadChat === cantidadPedido;
    checks.push({
      campo: "cantidad",
      ok: cantidadOk,
      detalle: cantidadOk
        ? `coincide: ${cantidadPedido} unidad(es)`
        : `chat: ${Number.isFinite(cantidadChat) ? cantidadChat : "sin dato"}; pedido: ${Number.isFinite(cantidadPedido) ? cantidadPedido : "sin dato"}`,
    });
  }

  const precio = coincidePrecio(extraido?.precioAcordado, resumen, 0.01, {
    envio: extraido?.envioAcordado,
    total: extraido?.totalAcordado,
  });
  checks.push({
    campo: "precio",
    ok: precio.ok,
    detalle: precio.ok ? precio.razon : precio.razon,
  });

  // en oficina no hay numeros que comparar: basta con que el chat tambien
  // diga que recoge en la oficina de la misma transportadora
  const dir = oficina
    ? recogeEnOficina(extraido?.direccion) === oficina
      ? { ok: true, razon: "" }
      : { ok: false, razon: `el pedido dice recoger en oficina de ${oficina} pero en el chat la dirección es "${extraido?.direccion ?? "sin dato"}"` }
    : coincideDireccion(extraido?.direccion, resumen?.direccion, { referencias: resumen?.referencias ?? "" });
  checks.push({
    campo: "direccion",
    ok: dir.ok,
    detalle: dir.ok ? (oficina ? `el cliente pidió recoger en oficina de ${oficina}` : "coincide") : dir.razon,
  });

  checks.push({
    campo: "direccionValida",
    ok: dirEnvio.ok,
    detalle: dirEnvio.detalle,
    ...(dirEnvio.ok ? { normalizada: dirEnvio.normalizada, corregida: dirEnvio.corregida } : {}),
  });

  const confirmo = extraido?.clienteConfirmo === true;
  checks.push({
    campo: "confirmacion",
    ok: confirmo,
    detalle: confirmo ? "el cliente confirmo el pedido en el chat" : "el cliente NO confirmo el pedido",
  });

  const entregaEnFechaActual = extraido?.entregaFutura === false;
  checks.push({
    campo: "entregaFutura",
    ok: entregaEnFechaActual,
    detalle: extraido?.entregaFutura === true
      ? `el cliente pidió entrega futura${extraido?.fechaEntregaSolicitada ? ` (${extraido.fechaEntregaSolicitada})` : ""}`
      : extraido?.entregaFutura === false
        ? "el cliente no pidió aplazar la entrega"
        : "no se pudo determinar con certeza si pidió una entrega futura",
  });

  // cita del chat en la que se apoyo la IA para cada verificacion (solo para
  // que una persona lo revise: no cambia la decision)
  const CLAVE = { producto: "producto", cantidad: "cantidad", precio: "precioAcordado", direccion: "direccion", confirmacion: "clienteConfirmo", entregaFutura: "entregaFutura" };
  for (const c of checks) {
    const cita = extraido?.evidencia?.[CLAVE[c.campo]];
    if (typeof cita === "string" && cita.trim()) c.evidencia = cita.trim();
  }

  return { ok: checks.every((c) => c.ok), checks, direccionEnvio: dirEnvio };
}

/**
 * Decision final: solo se sube si todo calza. Si algo falla se frena y se
 * avisa (regla acordada: nada sube sin visto bueno).
 */
export function decidir(validacion) {
  const problemas = (validacion?.checks ?? []).filter((c) => !c.ok);
  return {
    ok: problemas.length === 0,
    accion: problemas.length === 0 ? "subir" : "frenar",
    problemas,
  };
}

/**
 * Ejecuta el agente sobre un pedido y su conversacion.
 * `extraer` es una funcion async (mensajes) => datos extraidos; se inyecta para
 * poder probar la logica sin LLM (ver llm.js para la implementacion real).
 */
const FECHA_FUTURA_EN_CHAT = /\b(?:para\s+(?:(?:el\s+)?(?:dia\s+)?)|el\s+dia\s+|lo\s+(?:quiero|quieres|quiere|necesito|necesita)\s+(?:para\s+)?(?:el\s+)?|entregar(?:lo)?\s+(?:para\s+)?(?:el\s+)?|recibir(?:lo)?\s+(?:para\s+)?(?:el\s+)?)(?:\d{1,2}(?:\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre))?|manana|pasado manana|lunes|martes|miercoles|jueves|viernes|sabado|domingo|proxima semana|proximo mes)\b/;

/**
 * Fecha de entrega futura pedida en un mensaje (texto ya normalizado), o null.
 * Un numero suelto (sin "el"/"dia" delante ni mes) no es fecha: "para 4 personas".
 */
export function fechaFuturaEnTexto(t) {
  const re = new RegExp(FECHA_FUTURA_EN_CHAT.source, "g");
  for (const m of String(t ?? "").matchAll(re)) {
    // un numero suelto ("para 4", "lo quiero para 2") es cantidad, no fecha
    if (/\d{1,2}$/.test(m[0]) && !/\b(?:el|dia)\s+\d{1,2}$/.test(m[0])) continue;
    return m[0];
  }
  return null;
}

/** Dia (ms, UTC) de la marca de un mensaje ("2026-10-28 12:54pm" o ISO); null si no se entiende. */
function diaDeMensaje(ts) {
  const m = String(ts ?? "").match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
}

/**
 * Los mensajes de la compra actual: los de los ultimos `dias` dias contados
 * desde el ultimo mensaje del chat. Sin fechas legibles, todos.
 */
export function mensajesRecientes(mensajes = [], dias = 3) {
  const conDia = mensajes.map((m) => diaDeMensaje(m?.ts));
  const ultimo = Math.max(...conDia.filter((d) => d !== null));
  if (!Number.isFinite(ultimo)) return mensajes;
  const desde = ultimo - dias * 86_400_000;
  return mensajes.filter((m, i) => conDia[i] === null || conDia[i] >= desde);
}

/**
 * Otros pedidos recientes del mismo cliente, en texto para la IA.
 * otros: [{ idPedido, producto, Total, fecha, estado, subido }]
 */
export function textoOtrosPedidos(otros = []) {
  return otros
    .map(
      (o) =>
        `- Pedido #${o.idPedido ?? o.id}: ${o.producto || "producto sin nombre"} · total ${o.Total ?? "?"}` +
        `${o.fecha ? ` · creado ${String(o.fecha).slice(0, 16).replace("T", " ")}` : ""}` +
        `${o.subido ? " · YA se subio a Dropi" : ""}`,
    )
    .join("\n");
}

/**
 * entregaProgramada: { fecha: "AAAA-MM-DD", toca: boolean } si el pedido tiene
 * una entrega programada (por la IA o a mano). Cuando ya toca enviarlo, que
 * el cliente haya pedido una fecha futura deja de frenar la subida.
 */
export async function ejecutarAgente({ resumen, mensajes, extraer, oficina = null, otrosPedidos = [], entregaProgramada = null, diasEntrega = null }) {
  // la IA tambien descompone la direccion del pedido (la que se envia) y, si
  // el cliente tiene otro pedido reciente, dice si el chat muestra una
  // segunda compra (el codigo decide)
  const hayOtros = Array.isArray(otrosPedidos) && otrosPedidos.length > 0;
  const lineasPedido = Array.isArray(resumen?.productos) ? resumen.productos : [];
  const extraido = await extraer(mensajes, {
    direccionPedido: resumen?.direccion ?? "",
    // si el chat tiene varias compras, la IA lee la de ESTE pedido
    ...(lineasPedido.length
      ? {
          pedidoActual:
            lineasPedido.map((l) => `${l.cantidad} x ${l.nombre}${l.variante?.nombre ? ` (${l.variante.nombre})` : ""}`).join("; ") +
            (parsearPrecio(resumen?.total) > 0 ? ` · total ${parsearPrecio(resumen.total)}` : ""),
        }
      : {}),
    // con varios productos la IA devuelve la lista de lo que pidio el cliente
    ...(lineasPedido.length > 1
      ? {
          productosPedido: lineasPedido
            .map((l) => `${l.cantidad} x ${l.nombre}${l.variante?.nombre ? ` (${l.variante.nombre})` : ""} a ${l.precio}`)
            .join("; "),
        }
      : {}),
    ...(hayOtros ? { otrosPedidos: textoOtrosPedidos(otrosPedidos) } : {}),
  });
  // solo los mensajes de ESTA compra: un "para el 30" de hace semanas (otra
  // conversacion que no termino en pedido) no programa este pedido
  const fechaSolicitadaEnChat = mensajesRecientes(Array.isArray(mensajes) ? mensajes : [])
    .filter((m) => m?.de === "cliente")
    .map((m) => normalizarTexto(m?.texto))
    .map((t) => fechaFuturaEnTexto(t))
    .find(Boolean);
  const extraidoSeguro = {
    ...extraido,
    entregaFutura: fechaSolicitadaEnChat ? true : extraido?.entregaFutura,
    fechaEntregaSolicitada: fechaSolicitadaEnChat ?? extraido?.fechaEntregaSolicitada,
    // si la regla del codigo detecto la fecha, la evidencia lo dice
    ...(fechaSolicitadaEnChat
      ? { evidencia: { ...(extraido?.evidencia ?? {}), entregaFutura: `regla del sistema: el cliente escribió "${fechaSolicitadaEnChat}"` } }
      : {}),
  };
  // ¿vive en un corregimiento? En Dropi algunos son municipio aparte; si no
  // lo es, no se sube (lo decide el formulario de Dropi). Si el cliente lo
  // dijo pero la IA no supo cual, frena.
  const dijoCorregimiento = (Array.isArray(mensajes) ? mensajes : [])
    .filter((m) => m?.de === "cliente")
    .map((m) => normalizarTexto(m?.texto))
    .find((t) => /\bcorregimiento\b/.test(t));
  extraidoSeguro.corregimiento = String(extraidoSeguro.corregimiento ?? "").trim();
  // fecha concreta de la entrega (la de la IA si es valida; si no, la del texto)
  const fechaEntrega = extraidoSeguro.entregaFutura === true ? fechaDeExtraccion(extraidoSeguro) : null;
  extraidoSeguro.fechaEntregaISO = fechaEntrega ?? "";
  const validacion = validarPedido(resumen, extraidoSeguro, { oficina });
  if (extraidoSeguro.corregimiento || dijoCorregimiento) {
    const nombre = extraidoSeguro.corregimiento;
    validacion.checks.push({
      campo: "corregimiento",
      ok: Boolean(nombre),
      detalle: nombre
        ? `el cliente vive en el corregimiento ${nombre}: en Dropi se busca como municipio y si no existe no se sube`
        : "el cliente dijo que vive en un corregimiento pero no se pudo saber cuál",
      ...(extraidoSeguro.evidencia?.corregimiento ? { evidencia: extraidoSeguro.evidencia.corregimiento } : dijoCorregimiento ? { evidencia: `CLIENTE: …${dijoCorregimiento.slice(0, 100)}` } : {}),
    });
    validacion.ok = validacion.checks.every((c) => c.ok);
  }
  // Pidio una fecha que cae dentro de lo que tarda un envio normal: no es una
  // entrega futura, se sube ya (llega mas o menos para ese dia).
  let dentroDelPlazo = false;
  if (fechaEntrega && Number.isFinite(Number(diasEntrega)) && Number(diasEntrega) >= 0 && !entregaProgramada?.toca) {
    const faltan = diasHasta(fechaEntrega);
    const ch = validacion.checks.find((c) => c.campo === "entregaFutura");
    if (ch && !ch.ok && faltan <= Number(diasEntrega)) {
      dentroDelPlazo = true;
      ch.ok = true;
      ch.detalle = `pidió la entrega para el ${fechaEntrega} (${faltan <= 0 ? "hoy" : faltan === 1 ? "mañana" : `en ${faltan} días`}): está dentro del tiempo normal de envío (hasta ${Number(diasEntrega)} días), se sube ya`;
      validacion.ok = validacion.checks.every((c) => c.ok);
    }
  }
  if (entregaProgramada?.toca) {
    const ch = validacion.checks.find((c) => c.campo === "entregaFutura");
    if (ch && !ch.ok) {
      ch.ok = true;
      ch.detalle = `entrega programada para el ${entregaProgramada.fecha}: ya toca enviarlo`;
      validacion.ok = validacion.checks.every((c) => c.ok);
    }
  }
  // ¿pedido repetido? Solo pasa si la IA vio en el chat una compra nueva
  if (hayOtros && !extraido?.falloTecnico) {
    const nuevo = extraidoSeguro.segundaCompra === true;
    const lista = otrosPedidos.map((o) => `#${o.idPedido ?? o.id}`).join(", ");
    validacion.checks = [
      ...(validacion.checks ?? []),
      {
        campo: "duplicado",
        ok: nuevo,
        detalle: nuevo
          ? `el cliente ya tenía el pedido ${lista}, pero en el chat pidió una compra nueva`
          : `posible pedido repetido: el cliente ya tiene el pedido ${lista} y en el chat no se ve una segunda compra`,
        ...(extraidoSeguro.evidencia?.segundaCompra ? { evidencia: extraidoSeguro.evidencia.segundaCompra } : {}),
      },
    ];
    validacion.ok = validacion.checks.every((c) => c.ok);
  }
  const decision = decidir(validacion);
  return {
    extraido: extraidoSeguro,
    validacion,
    ...decision,
    // direccion lista para Dropi (normalizada/corregida) si es valida
    direccionEnvio: validacion.direccionEnvio,
    direccionInvalida: decision.problemas.some((p) => p.campo === "direccionValida"),
    // la IA no respondio: no es que el chat este mal
    falloIA: extraido?.falloTecnico || null,
    // el cliente pidio otra fecha: { fecha: "AAAA-MM-DD" | null, texto }
    entrega:
      extraidoSeguro.entregaFutura === true && !dentroDelPlazo
        ? { fecha: fechaEntrega, texto: String(extraidoSeguro.fechaEntregaSolicitada ?? "").slice(0, 120) }
        : null,
  };
}

/** `Json` del pedido viene como string JSON o como arreglo. */
function aArreglo(v) {
  if (Array.isArray(v)) return v;
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p : [];
    } catch {
      return [];
    }
  }
  return [];
}

/**
 * Nombre de producto de una linea. En LucidSales el `Json` de cada linea suele
 * traer solo `product_id` (sin nombre), por eso el nombre legible puede venir
 * en el campo top-level `producto` del pedido; el `product_id` NO es un nombre
 * util para comparar (es un numero: "55772").
 */
/** Codigo interno en vez de nombre ("ls-prod-94923", "prod-123", "94923"): no sirve para comparar. */
export const esCodigoProducto = (t) => /^(?:[a-z]{1,4}-)*(?:prod(?:ucto)?-?)?\d+$/i.test(String(t ?? "").trim());

function nombreDeLinea(it) {
  const nombre = [it?.name, it?.nombre, it?.product_name, it?.productName, it?.title]
    .map((x) => String(x ?? "").trim())
    .find((x) => x && !esCodigoProducto(x));
  return nombre ?? "";
}

/** "2 x Copa: Blanca; Tamaño: 150 cm" si el pedido trae productos con variantes; "" si no. */
export function textoVariantes(resumen) {
  return (resumen?.productos ?? [])
    .filter((x) => x.variante)
    .map((x) => `${x.cantidad} x ${x.variante.nombre || `variante ${x.variante.id}`}`)
    .join(", ");
}

/** ¿La linea trae precio y cantidad en sus variantes? (la linea va en null) */
function conVariantes(it) {
  return (
    Array.isArray(it?.variations) &&
    it.variations.length > 0 &&
    it.variations.some((v) => v && (v.price !== undefined || v.quantity !== undefined))
  );
}

/**
 * Lineas del pedido -> productos. Un producto con variantes da un producto
 * por variante (precio y cantidad de la variante) con su nombre, que sale de
 * las observaciones de LucidSales ("2 x Arbol ... - Copa: Blanca; Tamaño: 150 cm").
 */
function productosDeLineas(lineas, productoTop, observaciones = []) {
  const nombresVar = observaciones
    .map((o) => String(o?.desc ?? "").match(/^\s*\d+\s*x\s+.+?\s+-\s+(.+:.+)$/i)?.[1]?.trim())
    .filter(Boolean);
  let k = 0;
  const out = [];
  for (const it of lineas) {
    const base = {
      id: String(it?.product_id ?? it?.id ?? ""),
      // el nombre de la linea manda; si no viene, el `producto` del pedido
      // (en un pedido de una sola linea es el nombre real del producto)
      nombre: nombreDeLinea(it) || (lineas.length === 1 && !esCodigoProducto(productoTop) ? productoTop : ""),
    };
    if (conVariantes(it)) {
      for (const v of it.variations) {
        out.push({
          ...base,
          cantidad: Number(v?.quantity ?? 1) || 1,
          precio: parsearPrecio(v?.price ?? it?.price ?? 0),
          variante: { id: String(v?.variation_id ?? ""), nombre: nombresVar[k] ?? "" },
        });
        k++;
      }
      continue;
    }
    out.push({
      ...base,
      cantidad: Number(it?.quantity ?? it?.cantidad ?? 1) || 1,
      precio: parsearPrecio(it?.price ?? it?.precio ?? 0),
    });
  }
  return out;
}

/**
 * Pedido crudo de LucidSales (get-pedido-by-id) -> resumen para el agente.
 * Los nombres de campo son los del update de LucidSales (ver
 * panel/src/api/pedidoBody.ts): Nombre, Movil, Direccion, Total, Json, etc.
 */
export function resumenDePedido(p) {
  const lineas = aArreglo(p?.Json);
  const productoTop = String(p?.producto ?? "").trim();
  return {
    id: String(p?.id ?? p?.idPedido ?? ""),
    idPedido: String(p?.idPedido ?? ""),
    // tienda de LucidSales: decide en que tienda de Dropi se crea la orden
    idEmpresa: String(p?.idEmpresa ?? ""),
    cliente: [p?.Nombre, p?.Apellido].filter(Boolean).join(" ").trim(),
    telefono: String(p?.Movil ?? ""),
    direccion: String(p?.Direccion ?? "").trim(),
    referencias: String(p?.Referencias ?? "").trim(),
    ciudad: String(p?.Ciudad ?? ""),
    departamento: String(p?.Departamento ?? ""),
    // Pais de LucidSales (47 = Colombia). Sirve para resolver ciudad/depto a
    // nombres cuando se sube a Dropi (los ids no le dicen nada al formulario).
    pais: Number(p?.Pais) || 47,
    // TipoPago: 1 = CON RECAUDO (contra entrega), 2 = SIN RECAUDO (prepago).
    // El tipo de recaudo depende del pedido; los "sin recaudo" los sube un humano.
    tipoPago: [1, 2].includes(Number(p?.TipoPago)) ? Number(p.TipoPago) : null,
    estadoPedido: Number(p?.EstadoPedido),
    total: p?.Total,
    subtotal: p?.SubTotal,
    costoEnvio: p?.CostoEnvio,
    productos: productosDeLineas(lineas, productoTop, aArreglo(p?.Observaciones)),
  };
}
