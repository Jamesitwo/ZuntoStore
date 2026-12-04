// Creador de campanas IA: de un producto a una campana de Meta a WhatsApp.
//
//   1. proyecto   el usuario elige el producto, sus fotos y el presupuesto
//   2. plan       la IA escribe angulos, prompts de cada creativo, copys,
//                 ficha y mensaje de bienvenida (todo editable en el panel)
//   3. creativos  TopView genera imagenes (GPT Image) y videos (Seedance);
//                 se consultan en segundo plano hasta que estan listos
//   4. campana    se suben a Meta y se crea campana + conjunto + un anuncio
//                 por creativo, TODO PAUSADO
//   5. activar    solo cuando la persona lo pide
//
// Cada usuario del panel tiene lo suyo (como en Anuncios):
//   <ANUNCIOS_DIR>/creador/<slug>/ajustes.json      TopView, cuenta, pagina (cifrado)
//   <ANUNCIOS_DIR>/creador/<slug>/proyectos/<id>.json
import { promptBienestar } from "./promptDiaUno.js";
import { revisarCreativo } from "./revisarCreativos.js";
import { sobreponerPiezas } from "./sobreponer.js";
import fs from "node:fs";
import path from "node:path";
import { slugDe } from "./anunciosTenant.js";
import { EXCLUSIONES_ZUNTO, crearMetaCampanas, mensajeBienvenida } from "./metaCampanas.js";
import { escribirJsonSeguro, leerJsonSeguro } from "./secretos.js";
import { crearClienteTopView, DEFECTOS_TOPVIEW, MODELOS_VIDEO } from "./topview.js";
import { actividad } from "./vigia.js";
import { crearClienteTopViewMcp, descubrirOAuth, MCP_TOPVIEW, pedirToken, registrarCliente, urlAutorizacion } from "./topviewMcp.js";

const dormir = (ms) => new Promise((r) => setTimeout(r, ms));

/** Costo aproximado en creditos de TopView (para avisar antes de generar). */
export const COSTO_CREDITOS = { imagen: 0.2, video: 6.7 };
export const PRESUPUESTO_DEFECTO = 25000;

/**
 * Solo los campos que LucidSales necesita para vender un producto (sin
 * creativos): nombre comercial, ficha y bienvenida de WhatsApp.
 */
export function promptFicha({ marca = "ZUNTO", rubro = "general", contraEntrega = false, buscarWeb = false } = {}) {
  const bien = rubro === "bienestar";
  return `Eres el encargado de catálogo de ${marca}, una tienda online colombiana${bien ? " de bienestar y suplementos" : ""} que vende por WhatsApp${contraEntrega ? " con pago contra entrega" : ""} y envío gratis.
Con los datos del producto de Dropi escribes SOLO los campos de la ficha del producto en LucidSales. Español colombiano, trato de "tú". Devuelves SOLO un JSON.

Reglas:
1. Nada inventado: ni especificaciones, ni medidas, ni potencias, ni accesorios, ni garantías de tiempo que no estén en la descripción o se vean en las fotos. Lo que no sepas va en "faltan".
2. Si la descripción de Dropi dice que algo NO viene incluido (p. ej. "no trae control"), dilo en "contenido" ("X no incluido").
3. Nada de copiar textos de otras marcas ni nombrar al proveedor.${
    buscarWeb
      ? `
3b. Puedes buscar en internet (máximo 3 búsquedas, por marca + modelo o el nombre exacto) para completar lo que la descripción de Dropi no dice: especificaciones, qué trae la caja, cómo se usa. Usa SOLO lo que sea claramente de ESTE mismo producto (misma marca, modelo y aspecto que las fotos); si hay versiones distintas o dudas, no lo uses y ponlo en "faltan". Lo de Dropi manda sobre lo de internet. Redacta con tus palabras, sin copiar textos.`
      : ""
  }${
    bien
      ? `
4. Suplementos (INVIMA y Meta): nada de prevenir, aliviar, tratar o curar; sin plazos ni cifras de resultados; nada de afirmaciones de salud de la etiqueta en inglés o entre comillas ("Immune Support", "Liver Support"…). Para qué sirve, solo con declaraciones de función aceptadas del nutriente que contiene ("El magnesio contribuye a disminuir el cansancio y la fatiga"). Si no hay declaración, informa con datos concretos: contenido e ingredientes visibles, porción, formato, modo de uso y practicidad, con un gancho (no la ficha técnica seca: "Un vaso de agua, un gotero y listo"). La descripción y la bienvenida terminan con: "${LEYENDA_SUPLEMENTO}"`
      : ""
  }

Campos:
- "nombre": nombre comercial corto y claro para el catálogo (máx. 60 caracteres, sin la palabra "Dropi", sin códigos raros; conserva marca y modelo si son parte del producto).
- "descripcion": 2–4 frases${bien ? " con gancho: qué es, para quién, qué contiene y qué incluye (para qué sirve solo con declaraciones de función; si no, datos de contenido y formato)" : ": qué es, para quién, beneficios reales y qué incluye"}.
- "modoUso": pasos numerados cortos${bien ? " (dosis solo si la etiqueta o la descripción la dicen; si no, \"Según indicaciones de la etiqueta\" + advertencias de uso)" : " + recomendaciones de seguridad o cuidado si aplican"}.
- "caracteristicas": líneas "• Campo: valor" solo con datos confirmados${bien ? " (incluye ingredientes o componentes visibles)" : ""}.
- "contenido": qué trae la caja ("1 X + 2 Y"; "Z no incluido" si aplica).
- "bienvenida": mensaje de WhatsApp para quien pregunta por el producto: saludo de ${marca} con un emoji del producto, 3 puntos fuertes con ✅, 📦 qué incluye, 💰 precio (formato $199.900), 🚚 envío gratis${contraEntrega ? ", 💳 pago contra entrega" : ""} y una pregunta abierta al final. Máx. 90 palabras.
- "faltan": lista de datos que harían falta (sin inventarlos)${bien ? '; en suplementos considera: declaraciones de la etiqueta, modo de uso y dosis, porciones o días que rinde, registro INVIMA' : ""}.

JSON: {"nombre":"","descripcion":"","modoUso":"","caracteristicas":"","contenido":"","bienvenida":"","faltan":[]}`;
}

/** Por debajo de esto (caracteres) la descripcion de Dropi se considera corta. */
export const DESCRIPCION_CORTA = 400;

/**
 * ¿La descripcion de Dropi se queda corta? Corta de largo, o larga pero sin
 * ningun dato concreto (medidas, ml, gramos, potencias, cantidades): puro
 * texto de venta.
 */
export function descripcionPobre(texto = "") {
  const t = String(texto ?? "").trim();
  if (t.length < DESCRIPCION_CORTA) return true;
  const dato =
    /\d+(?:[.,]\d+)?\s*(?:ml|l\b|litros?|cc|g\b|gr|gramos?|kg|mg|mm|cm|mts?|metros?|m\b|pulgadas?|"|w\b|watts?|v\b|voltios?|mah|hz|rpm|psi|bar|piezas?|pzs?|unidades?|und|cápsulas?|capsulas?|tabletas?|horas?|h\b|min|minutos?|niveles?|velocidades?|%)/i;
  const conPuntosTecnicos = /(?:^|\n)\s*[•*\-–]?\s*[a-záéíóúñ ]{3,30}:\s*\S/im.test(t) && /\d/.test(t);
  return !(dato.test(t) || conPuntosTecnicos);
}

/** Ficha de la IA, limpia y con largos acotados. */
export function normalizarFicha(crudo = {}) {
  const t = (v, max) => String(v ?? "").trim().slice(0, max);
  return {
    nombre: t(crudo.nombre, 80),
    descripcion: t(crudo.descripcion, 2500),
    modoUso: t(crudo.modoUso, 2500),
    caracteristicas: t(crudo.caracteristicas, 2500),
    contenido: t(crudo.contenido, 600),
    bienvenida: t(crudo.bienvenida, 1500),
    faltan: (Array.isArray(crudo.faltan) ? crudo.faltan : []).map((x) => t(x, 160)).filter(Boolean).slice(0, 8),
    // paginas de internet que consulto la IA (sin repetir)
    fuentes: [...new Map((Array.isArray(crudo.fuentesWeb) ? crudo.fuentesWeb : []).filter((f) => /^https?:\/\//.test(f?.url ?? "")).map((f) => [f.url, { url: f.url, titulo: t(f.titulo, 120) }])).values()].slice(0, 6),
  };
}

/** Foto de la modelo segun la tienda del proyecto (cada tienda tiene la suya). */
export function modeloDe(a = {}, p = {}) {
  return (p.tienda === "nueva" ? a.fotoModeloSegunda : a.fotoModelo) || "";
}

/** Marca y rubro de los creativos segun la tienda del proyecto. */
export function marcaDe(a = {}, p = {}) {
  return p.tienda === "nueva"
    ? {
        marca: String(a.marcaSegunda || "").trim() || MARCA_SEGUNDA_DEFECTO,
        rubro: "bienestar",
        identidad: String(a.identidadSegunda || "").trim() || IDENTIDAD_SEGUNDA_DEFECTO,
      }
    : { marca: a.marca || "ZUNTO", rubro: "general" };
}

/**
 * Piezas que Zunto pone por codigo sobre las imagenes de la segunda tienda
 * (logo de Ajustes, sello del precio, leyenda legal): la IA de imagen las
 * deforma. Activo por defecto; se apaga en Ajustes.
 */
export function sobrepuestoDe(a = {}, p = {}) {
  if (p.tienda !== "nueva" || a.sobreponerSegunda === false) return {};
  return { logo: Boolean(a.logoSegunda), precio: true, leyenda: true };
}

/** Modelo de video valido (uno de la lista); si no, el de por defecto (Seedance). */
export function modeloVideoDe(m) {
  return MODELOS_VIDEO.some((x) => x.id === m) ? m : DEFECTOS_TOPVIEW.video.model;
}
const MAX_FOTOS = 6;
const MAX_IMAGENES = 6;
const MAX_VIDEOS = 4;

const ahora = () => new Date().toISOString();
const nuevoId = () => `p_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const enmascarar = (k) => (k ? (k.length <= 10 ? `…${k.slice(-2)}` : `${k.slice(0, 4)}…${k.slice(-4)}`) : "");
export const precioTexto = (n) => `$${Math.round(Number(n) || 0).toLocaleString("es-CO").replace(/,/g, ".")}`;

function fechaCorta(d = new Date()) {
  try {
    return new Intl.DateTimeFormat("es-CO", { timeZone: "America/Bogota", day: "2-digit", month: "2-digit", year: "numeric" }).format(d);
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

// ----------------------------------------------------------------- la IA

/** Cuanto se arriesga la IA con las ideas. */
export const CREATIVIDAD = {
  segura: "SEGURA: prioriza formatos probados de e-commerce; varía escenas y estilos, pero sin experimentos raros.",
  equilibrada: "EQUILIBRADA: mezcla 1–2 formatos probados con ideas frescas y diferentes.",
  atrevida: "ATREVIDA: sorpréndeme. Conceptos poco vistos, ganchos audaces, estéticas distintas a lo típico de dropshipping (sin romper las reglas fijas).",
};

/** Tiendas del Creador: Zunto (general) y la segunda (bienestar y suplementos). */
export const TIENDAS_CREADOR = ["zunto", "nueva"];
export const MARCA_SEGUNDA_DEFECTO = "DÍA UNO";

/** Identidad visual de DÍA UNO (logo y banner de la tienda), editable en Ajustes. */
export const IDENTIDAD_SEGUNDA_DEFECTO = `Paleta: crema (#F6F1EA) como fondo principal, negro carbón (#1C1A17), arena (#CBB596), beige claro (#EDE4D6) y café suave (#8A6E4B) para etiquetas pequeñas. Nada de colores chillones ni neón.
Tipografía: titulares en una serif elegante de alto contraste (estilo Cormorant Garamond), con una palabra clave en cursiva (como "Tu bienestar empieza hoy." con "hoy" en cursiva); textos de apoyo en una sans geométrica delgada (estilo Jost); etiquetas pequeñas en MAYÚSCULAS con mucho espaciado entre letras (como "SUPLEMENTOS & BIENESTAR").
Logo: un círculo de línea fina; adentro, un semicírculo color arena (un sol que sale) apoyado sobre una línea horizontal; debajo, "DÍA UNO" en serif mayúsculas con letras espaciadas. Sobre fondo oscuro va en crema; sobre fondo claro, en negro carbón con el sol en arena. Siempre completo, pequeño y limpio, en una esquina o al pie; nunca deformado ni con otros elementos encima.
Estilo gráfico: minimalista y premium, mucho aire, bloques de color planos y rectos (arena y beige claro) detrás del producto, líneas finas como separadores, fotos con luz natural suave.
Llamado a la acción: botón rectangular negro carbón con texto crema en mayúsculas espaciadas, como "PIDE POR WHATSAPP". El precio en un sello o franja sobria (negro carbón con texto crema, o arena con texto carbón), nunca en estrellas de oferta.
Sellos de confianza (íconos de línea fina): "Envío a toda Colombia", "Pago contra entrega", "Productos originales".
Frase de marca (opcional, no en todos): "Tu bienestar empieza hoy."`;

/**
 * Leyenda obligatoria en Colombia para la publicidad de suplementos dietarios
 * (Res. 3096 de 2007 / Dec. 3249 de 2006).
 */
export const LEYENDA_SUPLEMENTO = "Este producto es un suplemento dietario, no es un medicamento y no suple una alimentación equilibrada.";

/**
 * Declaraciones de funcion de nutrientes autorizadas por la EFSA (Reg. UE
 * 432/2012), base del listado que acepta Colombia (Dec. 3249/2006 art. 5).
 * Solo valen para nutrientes que el producto contiene.
 */
export const DECLARACIONES_NUTRIENTES = {
  Magnesio: [
    "contribuye a disminuir el cansancio y la fatiga",
    "contribuye al funcionamiento normal de los músculos",
    "contribuye al funcionamiento normal del sistema nervioso",
    "contribuye a la función psicológica normal",
    "contribuye al metabolismo energético normal",
    "contribuye al equilibrio electrolítico",
    "contribuye al mantenimiento de los huesos y dientes en condiciones normales",
    "contribuye a la síntesis proteica normal",
  ],
  "Vitamina C": [
    "contribuye al funcionamiento normal del sistema inmunitario",
    "contribuye a disminuir el cansancio y la fatiga",
    "contribuye a la formación normal de colágeno para el funcionamiento normal de la piel",
    "contribuye a la protección de las células frente al daño oxidativo",
    "mejora la absorción del hierro",
  ],
  "Vitamina D": [
    "contribuye al funcionamiento normal del sistema inmunitario",
    "contribuye al mantenimiento de los huesos y dientes en condiciones normales",
    "contribuye al funcionamiento normal de los músculos",
    "contribuye a la absorción normal del calcio",
  ],
  Zinc: [
    "contribuye al funcionamiento normal del sistema inmunitario",
    "contribuye al mantenimiento de la piel, el cabello y las uñas en condiciones normales",
    "contribuye a la función cognitiva normal",
    "contribuye a la protección de las células frente al daño oxidativo",
  ],
  "Vitamina B12": [
    "contribuye a disminuir el cansancio y la fatiga",
    "contribuye al metabolismo energético normal",
    "contribuye al funcionamiento normal del sistema nervioso",
    "contribuye a la formación normal de glóbulos rojos",
  ],
  Hierro: [
    "contribuye a disminuir el cansancio y la fatiga",
    "contribuye a la formación normal de glóbulos rojos y hemoglobina",
    "contribuye al funcionamiento normal del sistema inmunitario",
  ],
  Calcio: ["contribuye al mantenimiento de los huesos y dientes en condiciones normales", "contribuye al funcionamiento normal de los músculos"],
  Biotina: ["contribuye al mantenimiento del cabello y la piel en condiciones normales", "contribuye al metabolismo energético normal"],
  Selenio: ["contribuye al funcionamiento normal del sistema inmunitario", "contribuye al mantenimiento del cabello y las uñas en condiciones normales"],
  "Omega 3 (EPA y DHA)": ["contribuyen al funcionamiento normal del corazón (con una ingesta diaria de 250 mg de EPA y DHA)"],
  Proteína: ["contribuye a aumentar y conservar la masa muscular"],
  Creatina: ["aumenta el rendimiento físico en series sucesivas de ejercicios breves de alta intensidad (con 3 g diarios)"],
};

/**
 * Bienestar y suplementos: reglas de Meta (atributos personales, salud y
 * bienestar) y del INVIMA (nada de prevenir/aliviar/tratar/curar), mas un
 * repertorio pensado para esta categoria.
 */
function bloqueBienestar(marca, sinTextoVideo, identidad = IDENTIDAD_SEGUNDA_DEFECTO) {
  const lista = Object.entries(DECLARACIONES_NUTRIENTES)
    .map(([n, ds]) => `   ${n}: ${ds.map((d) => `"${d}"`).join(" · ")}`)
    .join("\n");
  return {
    meta: `6. Meta y el INVIMA (bienestar y suplementos; si se rompe, rechazan el anuncio o cierran la cuenta):
   • Nada de promesas de salud ni de resultados: el producto no previene, alivia, trata ni cura nada ("quema grasa", "baja X kilos", "elimina el dolor", "cura la gastritis", "desinflama", "aumenta las defensas al 100%", "sin efectos secundarios", "aprobado por médicos", "milagroso" están prohibidos). Nada de plazos ("en 7 días") ni cifras de resultados. Lo único permitido sobre "para qué sirve" son las DECLARACIONES DE FUNCIÓN de la regla 6b.
   • No supongas nada de la persona que ve el anuncio (atributos personales): nada de "¿Sufres de…?", "¿Tienes sobrepeso?", "Tu ansiedad", "Si tienes colesterol alto". Habla del producto, de la rutina y de los hábitos, en tercera persona o en general ("para tu rutina de la mañana", "quienes entrenan temprano").
   • Nada de antes/después de cuerpos, básculas, cintas métricas sobre el cuerpo, primeros planos de barriga, celulitis, piel con problemas ni cuerpos "ideales"; nada de gente en camillas, hospitales, batas médicas ni tomándose medicamentos; nada de vergüenza o inseguridad sobre el cuerpo.
   • Ropa de cuello cerrado (deportiva o casual), nada revelador ni torsos desnudos en el gimnasio.
   • Nada que imite noticias, médicos reales, famosos, estudios o "científicos"; nada de sellos de certificación que no estén en el empaque.
6b. PARA QUÉ SIRVE (declaraciones de función aceptadas; úsalas, son lo que más vende): para que se entienda en qué ayuda el producto, usa las declaraciones de función del nutriente que el producto CONTIENE (se ve en las fotos, el nombre o la descripción; si el usuario dio "Declaraciones de la etiqueta", esas van primero). Escríbelas con el nutriente y "contribuye a…" tal cual la lista, por ejemplo: "El magnesio contribuye a disminuir el cansancio y la fatiga". Para el titular puedes acortarla ("Magnesio que contribuye a disminuir el cansancio y la fatiga", "Contribuye al funcionamiento normal de tus músculos") pero sin cambiar la función, sin subirle el tono ("elimina", "acaba con", "adiós", "100%", "al instante") y sin sumarle plazos, cifras ni enfermedades. Usa una declaración por creativo (máximo dos) y varía entre creativos. Nunca la conviertas en pregunta sobre la persona ("¿Cansado?" no; "Contribuye a disminuir el cansancio y la fatiga" sí). Si el nutriente no está en la lista ni en las declaraciones de la etiqueta, no digas para qué sirve: habla del contenido, el formato y la rutina.
   Lista aceptada:
${lista}
   Además de la función, deja claro el producto con datos reales: el contenido ("400 mg de magnesio por porción", "citrato de magnesio", "sin azúcar", solo si se ve en la etiqueta o la descripción), el momento de uso ("parte de tu rutina de la noche") y lo práctico ("1 cápsula al día", "frasco para 2 meses", si la etiqueta lo dice).`,
    seguridad: `7. Uso responsable: la dosis y el modo de uso solo como dice la etiqueta; nunca muestres más cápsulas/gomitas/scoops de los que indica. Nada de niños tomándolo ni embarazadas. En los creativos de IMAGEN (y en el copy) va la leyenda, corta y legible al pie: "${LEYENDA_SUPLEMENTO}"${sinTextoVideo ? " (en los videos va solo en el copy, no en pantalla)" : ""}.`,
    nadaInventado: ` En suplementos, además: ni ingredientes, ni miligramos, ni número de cápsulas, ni sabores, ni registro sanitario INVIMA que no se vean en las fotos o en la descripción; lo que no sepas va en "faltan".`,
    identidad: `══════ IDENTIDAD DE ${marca} (respétala en todas las IMÁGENES; en los videos, solo la paleta y el ambiente) ══════
${identidad}
`,
    repertorio: `Repertorio para inspirarte en bienestar (no es obligatorio usarlo, inventa otros):
• Ángulos: "para qué sirve" con la declaración de función del nutriente (regla 6b) como titular, el nutriente explicado fácil (qué es el magnesio y por qué lo buscan, con la declaración), ritual de la mañana, rutina antes/después de entrenar (de la persona, no de su cuerpo), "lo que llevo en el bolso", cómo se toma en 10 segundos, qué hay en la etiqueta (ingredientes reales, sin prometer), sabor/textura, práctico para el ritmo de Bogotá (oficina, trancón, gimnasio a las 5 a. m.), autocuidado y tiempo para ti, regalo para mamá/papá, "mi kit de bienestar", comparación de formato (cápsula vs. polvo vs. gomita) sin hablar mal de otros, cuántos días trae el frasco, combo/promoción real.
• Estilos de imagen: bodegón limpio con luz natural de mañana, flat lay de desayuno saludable (frutas, avena, café, batido) con el frasco, macro de cápsulas/polvo/gomitas, mesa de noche ordenada, maleta de gimnasio, escritorio de oficina con agua y el producto, cocina luminosa de apartamento colombiano, póster minimalista con mucho aire en la paleta de la marca (como el banner: titular serif grande a la izquierda, bloques arena y el producto a la derecha), etiqueta en primer plano, infografía limpia "para qué sirve + cómo se toma" (la declaración de función de la regla 6b con un ícono sencillo, el contenido por porción y los pasos de uso), estilo farmacia premium sin parecer medicamento, captura de chat de WhatsApp preguntando por el producto.
• Formatos de video: UGC "mi rutina de la mañana", unboxing del frasco, POV preparando el batido o sacando la cápsula, ASMR (abrir el frasco, verter el polvo, mezclar), "3 cosas de este producto" (para qué sirve con la declaración de función, formato, cuántos días dura), un día en la vida con el producto en momentos naturales, preparación de receta (batido, agua, café), persona que pregunta por WhatsApp y le responden.
• Personas: adultos de 25 a 60 años que se vean reales y colombianos, con energía tranquila (no cuerpos de modelo fitness exagerados); escenas naturales, sonrisas sin exagerar.`,
    personaje: `viste ropa deportiva o casual sobria de cuello cerrado (colores suaves), sin logos ajenos; nada de bata médica`,
  };
}

/**
 * Instrucciones de la IA: unas REGLAS FIJAS (marca, precio, WhatsApp,
 * fidelidad del producto, Meta) y LIBERTAD CREATIVA para todo lo demas.
 * rubro "bienestar" (segunda tienda): reglas de suplementos de Meta e INVIMA.
 */
export function promptSistema({ marca = "ZUNTO", contraEntrega = false, creatividad = "equilibrada", textosVideo = false, rubro = "general", identidad = "", sobrepuesto = {} } = {}) {
  // los modelos de video deforman las letras: por defecto, videos sin texto
  const sinTextoVideo = !textosVideo;
  // bienestar y suplementos: su propio prompt (v4.2 de Dia Uno)
  if (rubro === "bienestar") {
    return promptBienestar({
      marca,
      contraEntrega,
      nivel: CREATIVIDAD[creatividad] ?? CREATIVIDAD.equilibrada,
      sinTextoVideo,
      identidad: identidad || IDENTIDAD_SEGUNDA_DEFECTO,
      leyenda: LEYENDA_SUPLEMENTO,
      declaraciones: DECLARACIONES_NUTRIENTES,
      sobrepuesto,
    });
  }
  const bien = rubro === "bienestar" ? bloqueBienestar(marca, sinTextoVideo, identidad || IDENTIDAD_SEGUNDA_DEFECTO) : null;
  return `Eres el director creativo de ${marca}, una tienda online colombiana${bien ? " de bienestar y suplementos" : ""} que vende por Meta Ads con destino WhatsApp.
Actúas como un diseñador y estratega creativo de verdad: piensas en quién compra, por qué lo compra y qué lo haría detenerse a mirar en el feed. Escribes en español colombiano. Devuelves SOLO un JSON.

══════ REGLAS FIJAS (no se negocian) ══════
1. Marca y precio: en cada creativo publicitario se ve "${marca}" (${bien ? "con el logo y los colores de la IDENTIDAD de la marca" : "amarillo o en un color de alto contraste con el fondo"}) y el precio en formato $199.900 (punto de miles, sin decimales). Tú decides dónde y cómo (badge, sello, etiqueta, texto en pantalla…), pero que se lea.
2. WhatsApp: el llamado a la acción siempre lleva a WhatsApp ("Escríbenos por WhatsApp", "Pídelo por WhatsApp"…). Tú eliges la forma (botón, sticker, franja, burbuja de chat…).
3. "Envío GRATIS" y "Garantía" cuando apliquen.${contraEntrega ? ' Puedes decir "Pago contra entrega".' : ' NO digas "pago contra entrega".'}
4. Nada inventado: ni especificaciones (RPM, medidas, tiempos, cifras), ni accesorios que no vienen, ni premios, ni testimonios con nombre real. Si algo aparece en uso pero no viene en el kit, nunca lo muestres como incluido.${bien ? bien.nadaInventado : ""}
5. Fidelidad del producto (lo más importante): en cada prompt describe el producto pieza por pieza tal como se ve en las fotos (formas, colores, textos legibles, tamaño real comparado con algo cotidiano). Escribe siempre: "no deformar el producto ni el logo, no cambiar colores, no agregar piezas, botones ni pantallas, no copiar textos de las imágenes de referencia". Si es eléctrico con cable o inalámbrico, dilo. Si se pliega o se arma, describe el movimiento paso a paso ("no aparece de golpe").
${
    bien
      ? `${bien.meta}
${bien.seguridad}`
      : `6. Meta: nada de escotes ni ropa reveladora (cuello cerrado), nada de antes/después de cuerpos, nada de promesas de salud, nada que imite noticias reales, marcas ajenas o famosos.
7. Seguridad cuando aplique: herramientas con las dos manos, guarda puesta, gafas y guantes.`
  }
8. Referencias de fotos: en prompts de IMAGEN las fotos son Image1, Image2…; en prompts de VIDEO son <<<Image1>>>, <<<Image2>>>…
9. Voz de los videos: español colombiano con acento de Bogotá, cálido y seguro; nada de acento paisa, costeño, argentino, mexicano o de España; trato de "tú" (nunca voseo); números siempre en palabras ("ciento noventa y nueve mil novecientos"). Las marcas extranjeras se pronuncian como se dicen en Colombia (DeWalt = "DiWolt") pero se escriben bien en pantalla.
10. Videos de 12 s en 9:16 (gancho en los primeros 2–3 s, cierre con precio + WhatsApp + ${marca}); imágenes en 4:5.${
    sinTextoVideo
      ? `
11. VIDEOS SIN TEXTO EN PANTALLA (las IA de video deforman las letras): en los prompts de VIDEO no pidas ningún texto escrito: ni titulares, subtítulos, precios, letreros, stickers con letras, logos escritos, burbujas de chat con texto ni la marca bordada. ${marca}, el precio y el llamado a WhatsApp se DICEN en la voz; lo escrito va en el copy del anuncio. Escribe siempre en el prompt de video: "sin texto en pantalla, sin subtítulos, sin letreros ni letras de ningún tipo". En este caso la regla 1 aplica solo a las imágenes.`
      : ""
  }
${bien ? "\n" + bien.identidad : ""}
══════ LIBERTAD CREATIVA ══════
Antes de escribir, analiza el producto: categoría, quién lo compra en Colombia (y quién lo regala), qué problema resuelve, qué deseo despierta, dónde se usa, si es de temporada, qué objeciones tiene el comprador (¿funciona?, ¿es frágil?, ¿llega bien?). Con eso define un CONCEPTO de campaña y elige, para ESTE producto, los formatos y estilos que mejor lo venden. No hay plantilla fija.

Cada creativo debe ser distinto de los demás en al menos 3 de estas cosas: idea/ángulo, tipo de gancho, estilo visual, escena/locación, paleta de color${bien ? " (dentro de la paleta de la marca: fondo crema, carbón o arena)" : ""}, composición/encuadre, tono. Nada de 4 imágenes iguales con otro fondo.

${bien ? bien.repertorio + "\n" : `Repertorio para inspirarte (no es obligatorio usarlo, inventa otros):
• Ángulos: problema → solución, antes/después del espacio u objeto, comparación con lo que usan hoy, "lo que nadie te cuenta", regalo perfecto, ahorro de tiempo/dinero, prueba de resistencia, un día con el producto, error común, curiosidad, lista "3 razones", urgencia real de temporada, estatus/orgullo de tenerlo, humor cotidiano colombiano.
• Estilos de imagen: foto editorial de revista, flat lay cenital ordenado, macro de detalles y texturas, lifestyle en un lugar real colombiano (obra, taller, cocina de apartamento en Bogotá, finca, carro, oficina), split-screen comparativo, collage tipo historia de Instagram, captura de chat de WhatsApp, estilo póster minimalista con mucho aire, fondo de color sólido vibrante, bodegón con luz dramática, infografía limpia con llamadas, kit desplegado "todo esto por…", render 3D tipo producto premium, estilo "meme" respetuoso, nota adhesiva / escrito a mano.
• Formatos de video: UGC a cámara, POV ("POV: por fin…"), ASMR / satisfactorio, tutorial de 3 pasos, prueba o reto, comparación lado a lado, mini historia con giro, unboxing, reacción, transformación del espacio, cámara lenta de detalles, "3 cosas que hace", cliente que escribe por WhatsApp.
`}• Personaje (cuando hay foto de modelo): úsalo solo donde sume; descríbelo como "la misma persona de <<<ImageN>>>: mismo rostro, ojos, sonrisa, tono de piel y cabello" y ${bien ? bien.personaje : `viste acorde al producto y siempre de cuello cerrado (herramientas: polo negra${sinTextoVideo ? " lisa en los videos (con \"" + marca + "\" bordado en amarillo solo en las imágenes)" : ` con "${marca}" bordado en amarillo`}, gafas y guantes; hogar/temporada: ropa casual o navideña; belleza/moda: sobria)`}. No uses la ropa de la foto de referencia.

Nivel de riesgo creativo pedido: ${CREATIVIDAD[creatividad] ?? CREATIVIDAD.equilibrada}

══════ CÓMO ESCRIBIR CADA PROMPT ══════
Imagen: Estilo → Escena/locación → Producto (bloque de fidelidad, regla 5) → Composición (dónde va el producto, jerarquía, espacio para textos) → Textos sobre la imagen (exactos, entre comillas, cortos y legibles: titular, apoyo, precio, ${marca}, WhatsApp) → Look (luz, paleta, tipografía, acabado fotográfico realista${bien ? "; escribe en cada prompt de imagen los colores con su código, las tipografías y cómo es el logo, según la IDENTIDAD" : ""}).
Largo: cada prompt entre 120 y 250 palabras (detallado en el producto, sin relleno); cada copy de máximo 110 palabras.
${
    sinTextoVideo
      ? `Video: CONCEPTO → ESCENA → GUION con tiempos (0–3 s gancho, desarrollo, últimos 3 s la voz dice precio + WhatsApp + ${marca}) → SIN TEXTOS (la frase de la regla 11) → AUDIO (voz, música, sonidos) → reglas de cámara (una acción por plano, movimientos suaves, el producto sin giros bruscos).`
      : `Video: CONCEPTO → ESCENA → GUION con tiempos (0–3 s gancho, desarrollo, últimos 3 s precio + WhatsApp + ${marca}) → TEXTOS EN PANTALLA con el segundo exacto (pocos, cortos y grandes) → AUDIO (voz, música, sonidos) → reglas de cámara (una acción por plano, movimientos suaves, el producto sin giros bruscos).`
  }

══════ COPY (uno por creativo) ══════
Debe continuar la idea de su creativo (mismo gancho y tono). Varía la estructura entre creativos: pregunta, historia corta, lista, dato curioso, diálogo… Siempre termina con precio, envío gratis y la invitación a escribir por WhatsApp.${bien ? ` Explica para qué sirve con la declaración de función (regla 6b) y los datos reales del producto; sin otras promesas de salud ni preguntas sobre la condición de quien lee (regla 6); al final, en una línea aparte, la leyenda: "${LEYENDA_SUPLEMENTO}"` : ""} "titulo" máximo 40 caracteres. "descripcion" corta.

══════ ADEMÁS ══════
${
    bien
      ? `FICHA: descripcion (qué es, para qué sirve con las declaraciones de función de la regla 6b, contenido por porción, formato, para qué rutina, qué incluye; sin otras promesas de salud; termina con la leyenda del suplemento), modoUso (dosis y forma de tomarlo SOLO si está en la etiqueta o la descripción; si no, "Según indicaciones de la etiqueta" + advertencias: "No exceder la dosis diaria recomendada. Manténgase fuera del alcance de los niños. Si estás embarazada, lactando o tomas medicamentos, consulta a tu médico antes de consumirlo."), caracteristicas ("• Campo: valor", solo datos confirmados: presentación, contenido neto, número de porciones, sabor, registro INVIMA si se ve), contenido ("1 frasco x 60 cápsulas", etc.).`
      : `FICHA: descripcion (beneficios + para quién + qué incluye + variantes), modoUso (pasos numerados + seguridad), caracteristicas ("• Campo: valor", solo datos confirmados), contenido ("1 X + 2 Y" y "Z no incluido" si aplica).`
  }
BIENVENIDA de WhatsApp para responder al cliente: saludo de ${marca} con emoji del producto, 3 ${bien ? "puntos fuertes (para qué sirve con una declaración de función de la regla 6b, contenido o formato, cómo se toma o cuánto dura; sin otras promesas de salud)" : "beneficios"} con ✅, 📦 qué incluye, 💰 precio, 🚚 envío gratis, 🛡️ garantía${bien ? `, la leyenda "${LEYENDA_SUPLEMENTO}"` : ""} y una pregunta abierta que invite a seguir la conversación.

JSON de salida:
{"concepto":"la gran idea de la campaña en 1–2 frases",
 "creativos":[{"tipo":"imagen"|"video","angulo":"nombre corto","estilo":"estilo visual o formato en pocas palabras","porque":"por qué funciona para este producto (1 frase)","prompt":"...","copy":{"texto":"...","titulo":"...","descripcion":"..."}}],
 "ficha":{"descripcion":"...","modoUso":"...","caracteristicas":"...","contenido":"..."},
 "bienvenida":"...",
 "mensajePredefinido":"¡Hola! Quiero más información del [producto].",
 "faltan":["datos del producto que harían falta, sin inventarlos"]}`;
}

export function promptUsuario(p, { conPersonaje = false, recientes = [] } = {}) {
  const pr = p.producto ?? {};
  const fotos = p.fotos?.length ?? 0;
  return [
    `Producto: ${pr.nombre}`,
    `Precio: ${precioTexto(pr.precio)}`,
    pr.descripcion ? `Descripción: ${pr.descripcion}` : "",
    pr.contenido ? `Contenido del paquete: ${pr.contenido}` : "",
    pr.variantes ? `Variantes: ${pr.variantes}` : "",
    p.declaraciones
      ? `Declaraciones de la etiqueta (aprobadas para este producto; úsalas literales, tienen prioridad en la regla 6b): ${p.declaraciones}`
      : "",
    p.notas ? `Indicaciones del usuario (tienen prioridad sobre tu criterio, salvo las reglas fijas): ${p.notas}` : "",
    `Fotos del producto: ${fotos} (Image1 a Image${fotos}).`,
    conPersonaje
      ? `Hay foto de modelo: es Image${fotos + 1} (en video <<<Image${fotos + 1}>>>). Úsala en los videos donde sume.`
      : "No hay modelo: si un video necesita persona, que sean solo manos o una persona de espaldas/sin rostro definido.",
    recientes.length
      ? `Estilos que ya usamos en campañas recientes (no los repitas, busca otros): ${recientes.join(" · ")}`
      : "",
    `Genera ${p.cantidades.imagenes} creativos de imagen y ${p.cantidades.videos} de video, en ese orden.`,
  ]
    .filter(Boolean)
    .join("\n");
}

/** Modelos de Claude que se pueden elegir (el primero es el de por defecto). */
export const MODELOS_CLAUDE = [
  { id: "claude-sonnet-5-5", nombre: "Claude Sonnet 5.5 · recomendado" },
  { id: "claude-opus-5-5", nombre: "Claude Opus 5.5 · el más fino" },
  { id: "claude-haiku-5-5", nombre: "Claude Haiku 5.5 · económico" },
];

/** Saca el JSON de la respuesta (aunque venga envuelto en ```json). */
export function jsonDeTexto(c) {
  const t = String(c ?? "");
  try {
    return JSON.parse(t);
  } catch {
    const m = t.match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        /* sigue */
      }
    }
    // texto antes del JSON con llaves sueltas (p. ej. tras buscar en internet):
    // se prueba desde cada "{" hasta la ultima "}"
    const fin = t.lastIndexOf("}");
    for (let i = t.indexOf("{"); i >= 0 && i < fin; i = t.indexOf("{", i + 1)) {
      try {
        return JSON.parse(t.slice(i, fin + 1));
      } catch {
        /* siguiente */
      }
    }
  }
  throw new Error("La IA no devolvió un JSON válido");
}

/**
 * Plan con Claude (API de Anthropic). Claude VE las fotos del producto: asi
 * describe la anatomia real pieza por pieza en los prompts (lo que mas evita
 * que TopView lo deforme). Si Anthropic no puede abrir las fotos, se repite
 * sin ellas.
 */
/** Respuesta de Claude en streaming (SSE) -> {texto, stop}. */
function leerStreamClaude(texto) {
  let salida = "";
  let stop = null;
  const fuentes = [];
  for (const bloque of String(texto).split(/\r?\n\r?\n/)) {
    const datos = bloque
      .split(/\r?\n/)
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trim())
      .join("");
    if (!datos) continue;
    let ev;
    try {
      ev = JSON.parse(datos);
    } catch {
      continue;
    }
    if (ev.type === "content_block_start" && ev.content_block?.type === "web_search_tool_result" && Array.isArray(ev.content_block.content)) {
      for (const r of ev.content_block.content) if (r?.url) fuentes.push({ url: r.url, titulo: r.title ?? "" });
    }
    if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta") salida += ev.delta.text ?? "";
    else if (ev.type === "message_delta" && ev.delta?.stop_reason) stop = ev.delta.stop_reason;
    else if (ev.type === "error") throw new Error(`Claude: ${ev.error?.message ?? "error en la respuesta"}`);
  }
  return { texto: salida, stop, fuentes };
}

/** Respuestas largas: 7 creativos con prompts detallados pasan facil de 16 mil tokens. */
const MAX_TOKENS_PLAN = 32000;

export async function pedirPlanClaude({ apiKey, modelo, sistema, usuario, fotos = [], fetcher = globalThis.fetch, timeoutMs = 600000, buscarWeb = false }) {
  if (!apiKey) throw new Error("No hay API key de Claude (Creador IA > Ajustes)");
  const llamar = async (conFotos, breve = false) => {
    const contenido = [
      ...(conFotos
        ? fotos.slice(0, 7).flatMap((url, i) => [
            { type: "text", text: `Foto Image${i + 1}:` },
            { type: "image", source: { type: "url", url } },
          ])
        : []),
      {
        type: "text",
        text: `${usuario}\n\n${conFotos && fotos.length ? "Mira las fotos con cuidado: describe el producto tal como se ve (piezas, colores, textos, tamaño). " : ""}${breve ? "IMPORTANTE: tu respuesta anterior fue demasiado larga y se cortó. Sé más concreto: cada prompt de máximo 180 palabras y cada copy de máximo 80 palabras. " : ""}Responde SOLO con el JSON, sin texto antes ni después.`,
      },
    ];
    let r;
    try {
      r = await fetcher("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({
          model: modelo || MODELOS_CLAUDE[0].id,
          max_tokens: MAX_TOKENS_PLAN,
          stream: true,
          system: sistema,
          messages: [{ role: "user", content: contenido }],
          // busqueda en internet (la hace Anthropic; hay que tenerla activa en su consola)
          ...(buscarWeb ? { tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }] } : {}),
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      throw new Error(e?.name === "TimeoutError" ? "Claude tardó demasiado en responder" : `No se pudo llamar a Claude: ${e?.message ?? e}`);
    }
    let d = null;
    let crudo = "";
    if (typeof r.text === "function") {
      crudo = await r.text().catch(() => "");
      try {
        d = JSON.parse(crudo);
      } catch {
        /* streaming */
      }
    } else {
      d = await r.json().catch(() => null);
    }
    if (!r.ok) {
      const msg = d?.error?.message ?? `HTTP ${r.status}`;
      const err = new Error(
        `Claude respondió ${r.status}${r.status === 401 ? " (API key inválida)" : r.status === 429 ? " (límite de uso)" : r.status === 400 && /credit/i.test(msg) ? " (sin saldo)" : ""}: ${String(msg).slice(0, 200)}`,
      );
      err.status = r.status;
      err.porFoto = r.status === 400 && /image|url|media/i.test(msg);
      throw err;
    }
    const { texto, stop, fuentes = [] } = d
      ? {
          texto: (d.content ?? []).filter((b) => b?.type === "text").map((b) => b.text).join(""),
          stop: d.stop_reason,
          fuentes: (d.content ?? [])
            .filter((b) => b?.type === "web_search_tool_result" && Array.isArray(b.content))
            .flatMap((b) => b.content.filter((r) => r?.url).map((r) => ({ url: r.url, titulo: r.title ?? "" }))),
        }
      : leerStreamClaude(crudo);
    if (stop === "max_tokens") {
      const err = new Error("Claude se quedó sin espacio para responder aun pidiéndole prompts más cortos: pide menos creativos");
      err.largo = true;
      throw err;
    }
    const json = jsonDeTexto(texto);
    if (fuentes.length && json && typeof json === "object") json.fuentesWeb = fuentes;
    return json;
  };
  // si se corta por largo, se repite una vez pidiendo prompts mas cortos
  const conFotos = fotos.length > 0;
  const intentar = async (breve) => {
    try {
      return await llamar(conFotos, breve);
    } catch (e) {
      if (e?.porFoto) return llamar(false, breve);
      throw e;
    }
  };
  try {
    return await intentar(false);
  } catch (e) {
    if (e?.largo) return intentar(true);
    throw e;
  }
}

/** Prueba la llave de Claude con una peticion minima. */
export async function probarClaude({ apiKey, modelo, fetcher = globalThis.fetch }) {
  const r = await fetcher("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({ model: modelo || MODELOS_CLAUDE[0].id, max_tokens: 16, messages: [{ role: "user", content: "Responde: ok" }] }),
    signal: AbortSignal.timeout(30000),
  });
  const d = await r.json().catch(() => null);
  if (!r.ok) throw new Error(`Claude respondió ${r.status}: ${String(d?.error?.message ?? "").slice(0, 200)}`);
  return true;
}

/**
 * Igual que pedirPlanIA pero con busqueda en internet (API de Responses de
 * OpenAI, herramienta web_search). Devuelve el JSON + fuentesWeb.
 */
export async function pedirConBusquedaOpenAI({ base, modelo, apiKey, sistema, usuario, fetcher = globalThis.fetch, timeoutMs = 180000 }) {
  if (!apiKey) throw new Error("No hay API key de la IA (Ajustes > Subida a Dropi > IA que lee los chats)");
  const url = `${String(base || "https://api.openai.com/v1").replace(/\/+$/, "")}/responses`;
  let r;
  try {
    r = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: modelo || "gpt-5-mini",
        instructions: sistema,
        input: `${usuario}\n\nResponde SOLO con el JSON, sin texto antes ni después.`,
        tools: [{ type: "web_search" }],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error(e?.name === "TimeoutError" ? "La IA tardó demasiado en responder" : `No se pudo llamar a la IA: ${e?.message ?? e}`);
  }
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    throw new Error(`La IA respondió ${r.status} al buscar en internet${r.status === 404 ? " (esta IA no tiene búsqueda: apágala o usa Claude/OpenAI)" : ""}: ${t.slice(0, 160)}`);
  }
  const d = await r.json().catch(() => null);
  const mensajes = (d?.output ?? []).filter((o) => o?.type === "message");
  const partes = mensajes.flatMap((m) => (m.content ?? []).filter((c) => c?.type === "output_text"));
  const texto = d?.output_text ?? partes.map((c) => c.text).join("");
  const json = jsonDeTexto(texto);
  const fuentes = partes.flatMap((c) => (c.annotations ?? []).filter((a) => a?.type === "url_citation" && a.url).map((a) => ({ url: a.url, titulo: a.title ?? "" })));
  if (fuentes.length && json && typeof json === "object") json.fuentesWeb = fuentes;
  return json;
}

/** Llama a la IA (API compatible con OpenAI) y devuelve el JSON. */
export async function pedirPlanIA({ base, modelo, apiKey, sistema, usuario, fetcher = globalThis.fetch, timeoutMs = 180000 }) {
  if (!apiKey) throw new Error("No hay API key de la IA (Ajustes > Subida a Dropi > IA que lee los chats)");
  const url = `${String(base || "https://api.openai.com/v1").replace(/\/+$/, "")}/chat/completions`;
  let r;
  try {
    r = await fetcher(url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({
        model: modelo || "gpt-5-mini",
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: sistema },
          { role: "user", content: usuario },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw new Error(e?.name === "TimeoutError" ? "La IA tardó demasiado en responder" : `No se pudo llamar a la IA: ${e?.message ?? e}`);
  }
  if (!r.ok) {
    const t = await r.text().catch(() => "");
    throw new Error(`La IA respondió ${r.status}${r.status === 401 ? " (API key inválida)" : r.status === 429 ? " (sin saldo o límite)" : ""}: ${t.slice(0, 160)}`);
  }
  const d = await r.json().catch(() => null);
  return jsonDeTexto(d?.choices?.[0]?.message?.content ?? "");
}

const txt = (v, max = 4000) => String(v ?? "").trim().slice(0, max);

/** Normaliza lo que devolvio la IA a la forma del proyecto. */
export function normalizarPlan(crudo, cantidades) {
  const lista = Array.isArray(crudo?.creativos) ? crudo.creativos : [];
  const tomar = (tipo, n) =>
    lista
      .filter((c) => String(c?.tipo ?? "").toLowerCase().startsWith(tipo === "imagen" ? "imag" : "vid"))
      .slice(0, n)
      .map((c, i) => ({
        id: `${tipo === "imagen" ? "img" : "vid"}${i + 1}`,
        tipo,
        angulo: txt(c?.angulo, 80) || `${tipo === "imagen" ? "Imagen" : "Video"} ${i + 1}`,
        estilo: txt(c?.estilo, 80),
        porque: txt(c?.porque, 240),
        prompt: txt(c?.prompt, 7000),
        copy: {
          texto: txt(c?.copy?.texto, 2000),
          titulo: txt(c?.copy?.titulo, 40),
          descripcion: txt(c?.copy?.descripcion, 120),
        },
        incluir: true,
        estado: "borrador",
      }));
  const creativos = [...tomar("imagen", cantidades.imagenes), ...tomar("video", cantidades.videos)].filter((c) => c.prompt);
  if (!creativos.length) throw new Error("La IA no devolvió creativos");
  const f = crudo?.ficha ?? {};
  return {
    concepto: txt(crudo?.concepto, 400),
    creativos,
    ficha: {
      descripcion: txt(f.descripcion),
      modoUso: txt(f.modoUso),
      caracteristicas: txt(f.caracteristicas),
      contenido: txt(f.contenido, 500),
    },
    bienvenida: txt(crudo?.bienvenida, 1500),
    mensajePredefinido: txt(crudo?.mensajePredefinido, 300),
    faltan: (Array.isArray(crudo?.faltan) ? crudo.faltan : []).map((x) => txt(x, 200)).filter(Boolean).slice(0, 10),
  };
}

/**
 * Plan pegado (JSON hecho fuera, p. ej. en un chat con Claude) -> el mismo
 * plan que escribe la IA del Creador. Arregla las referencias de fotos: en el
 * Creador las fotos del producto son Image1..ImageN y la modelo Image(N+1);
 * si el JSON trae a la modelo como Image1 ("la misma persona de Image1") se
 * renumera. -> { plan, avisos[] }
 */
export function importarPlanJSON(texto, { fotos = 0, conModelo = false } = {}) {
  let crudo = texto;
  if (typeof texto === "string") {
    try {
      crudo = jsonDeTexto(texto);
    } catch {
      crudo = null;
    }
    if (!crudo) throw new Error("No es un JSON válido: pega el objeto completo, desde la primera { hasta la última }");
  }
  if (!crudo || typeof crudo !== "object") throw new Error("No es un JSON válido");
  const lista = Array.isArray(crudo.creativos) ? crudo.creativos : [];
  if (!lista.length) throw new Error("El JSON no trae «creativos»");
  const avisos = [];
  const prompts = lista.map((c) => String(c?.prompt ?? ""));
  const modeloPrimero = prompts.some((t) => /persona\s+de\s+(?:<<<)?\s*image\s*1\b/i.test(t));
  let renumerar = null;
  if (modeloPrimero && fotos > 0) {
    renumerar = (t) =>
      String(t ?? "").replace(/(image\s*)(\d+)/gi, (todo, pre, num) => {
        const n = Number(num);
        return `${pre}${n === 1 ? fotos + 1 : n - 1}`;
      });
    avisos.push(`En el JSON la modelo era Image1: se renumeró (fotos del producto Image1–Image${fotos}, modelo Image${fotos + 1}).`);
  }
  const creativos = lista.map((c) => ({ ...c, prompt: renumerar ? renumerar(c?.prompt) : c?.prompt }));
  const maxRef = Math.max(0, ...creativos.flatMap((c) => [...String(c.prompt ?? "").matchAll(/image\s*(\d+)/gi)].map((m) => Number(m[1]))));
  const disponibles = fotos + (conModelo ? 1 : 0);
  if (maxRef > disponibles) {
    avisos.push(
      `Los prompts nombran hasta Image${maxRef} pero el proyecto tiene ${fotos} foto(s)${conModelo ? " + la modelo" : ""}: ` +
        `esas referencias no se mandan a TopView. Agrega fotos o revisa los prompts.`,
    );
  }
  if (modeloPrimero && !conModelo) avisos.push("El JSON usa a la modelo, pero el proyecto no tiene foto de modelo: activa «con modelo» o quítala de los prompts.");
  const imagenes = creativos.filter((c) => String(c?.tipo ?? "").toLowerCase().startsWith("imag")).length;
  const videos = creativos.filter((c) => String(c?.tipo ?? "").toLowerCase().startsWith("vid")).length;
  const cantidades = { imagenes: Math.min(imagenes, MAX_IMAGENES), videos: Math.min(videos, MAX_VIDEOS) };
  if (imagenes > MAX_IMAGENES || videos > MAX_VIDEOS) avisos.push(`Se tomaron máximo ${MAX_IMAGENES} imágenes y ${MAX_VIDEOS} videos.`);
  const plan = normalizarPlan({ ...crudo, creativos }, cantidades);
  return { plan, cantidades, avisos };
}

// ------------------------------------------------------------- el modulo

/**
 * @param {object} o
 * @param {string} o.baseDir                 ANUNCIOS_DIR
 * @param {(usuario) => ({token, version, cuentas}|null)} o.credencialMeta
 * @param {typeof fetch} [o.fetcher]
 * @param {number} [o.cadaMs]                consulta de tareas de TopView
 */
/** Que IA escribe el plan: Claude si hay llave (salvo que elijan la de Zunto). */
const iaDe = (a) => (a.iaProveedor === "zunto" ? "zunto" : a.claudeKey ? "claude" : a.iaProveedor === "claude" ? "claude" : "zunto");

export function crearCreadorCampanas({ baseDir, credencialMeta, fetcher = globalThis.fetch, cadaMs = 15000, log = console, esperaVideoMs = 5000, publicar = null }) {
  const raiz = path.join(baseDir, "creador");
  const dirDe = (slug) => path.join(raiz, slug);
  const rutaAjustes = (slug) => path.join(dirDe(slug), "ajustes.json");
  const dirProyectos = (slug) => path.join(dirDe(slug), "proyectos");
  const rutaProyecto = (slug, id) => path.join(dirProyectos(slug), `${String(id).replace(/[^a-z0-9_]/gi, "")}.json`);
  /** proyectos con algo corriendo en este proceso (no se pisan) */
  const ocupados = new Set();
  let reloj = null;

  function slugOError(usuario) {
    const s = slugDe(usuario);
    if (!s) throw new Error("Falta el usuario del panel");
    return s;
  }

  function leerAjustes(slug) {
    try {
      return leerJsonSeguro(rutaAjustes(slug)) ?? {};
    } catch {
      return {};
    }
  }

  function leerP(slug, id) {
    try {
      return JSON.parse(fs.readFileSync(rutaProyecto(slug, id), "utf8"));
    } catch {
      return null;
    }
  }

  function guardarP(slug, p) {
    p.actualizado = ahora();
    // revision automatica de cada creativo (Meta/INVIMA, precio, texto en pantalla)
    try {
      const a = leerAjustes(slug);
      const mk = marcaDe(a, p);
      const o = {
        precio: Number(p.producto?.precio) || 0,
        marca: mk.marca,
        rubro: mk.rubro,
        leyenda: mk.rubro === "bienestar" ? LEYENDA_SUPLEMENTO : "",
        textosVideo: p.textosVideo === true,
        sobrepuesto: sobrepuestoDe(a, p),
      };
      for (const c of p.creativos ?? []) {
        const r = c.prompt ? revisarCreativo(c, o) : [];
        if (r.length) c.revision = r;
        else delete c.revision;
      }
    } catch (e) {
      log.warn?.("[creador] revision de creativos:", e?.message ?? e);
    }
    fs.mkdirSync(dirProyectos(slug), { recursive: true });
    const r = rutaProyecto(slug, p.id);
    fs.writeFileSync(`${r}.tmp`, JSON.stringify(p, null, 1));
    fs.renameSync(`${r}.tmp`, r);
    return p;
  }

  // --------------------------------------------- TopView: cuenta o API key

  /** Clientes OAuth registrados en TopView (uno por servidor + redirect). */
  const rutaClientes = path.join(raiz, "oauth-clientes.json");
  /** estado OAuth -> lo que hace falta a la vuelta (10 min, un solo uso) */
  const pendientes = new Map();
  const mcps = new Map();

  function leerClientes() {
    try {
      return leerJsonSeguro(rutaClientes) ?? {};
    } catch {
      return {};
    }
  }

  /** Token vigente de la cuenta de TopView (lo renueva si vencio). */
  async function tokenCuenta(slug) {
    const a = leerAjustes(slug);
    const c = a.topviewCuenta;
    if (!c?.access) throw new Error("Conecta tu cuenta de TopView (Creador IA > Ajustes)");
    if (!c.expira || c.expira - Date.now() > 60000 || !c.refresh) return c.access;
    const nuevo = await pedirToken({
      tokenUrl: c.tokenUrl,
      cliente: { clientId: c.clientId, clientSecret: c.clientSecret ?? null },
      params: { grant_type: "refresh_token", refresh_token: c.refresh, resource: c.recurso ?? MCP_TOPVIEW },
      fetcher,
    });
    const fresco = leerAjustes(slug);
    fresco.topviewCuenta = { ...c, ...nuevo };
    escribirJsonSeguro(rutaAjustes(slug), fresco);
    return nuevo.access;
  }

  /** Cliente de TopView del usuario: su cuenta (creditos del plan) o la API key. */
  function topviewDe(slug) {
    const a = leerAjustes(slug);
    if (a.topviewCuenta?.access && a.topviewModo !== "api") {
      let c = mcps.get(slug);
      if (!c) {
        c = crearClienteTopViewMcp({ obtenerToken: () => tokenCuenta(slug), fetcher });
        mcps.set(slug, c);
      }
      return c;
    }
    return crearClienteTopView({ apiKey: a.topviewKey, uid: a.topviewUid, fetcher });
  }

  /** Paso 1 de "Conectar TopView": registra a Zunto (una vez) y arma la URL. */
  /**
   * Si TopView no deja volver a zunto.store (solo acepta direcciones de
   * apps de escritorio), se usa una direccion local: el navegador no abre
   * nada ahi, pero la direccion trae el codigo y la persona la pega en Zunto.
   */
  const REGRESOS_LOCALES = ["http://localhost:33418/callback", "http://127.0.0.1:33418/callback", "http://localhost/callback"];

  async function iniciarTopView(slug, redirectWeb) {
    const d = await descubrirOAuth({ fetcher });
    const clientes = leerClientes();
    let elegido = null;
    let ultimo = null;
    for (const redirect of [redirectWeb, ...REGRESOS_LOCALES]) {
      const clave = `${d.issuer}|${redirect}`;
      if (clientes[clave]?.rechazado) continue;
      if (clientes[clave]?.clientId) {
        elegido = { redirect, cliente: clientes[clave] };
        break;
      }
      try {
        const cliente = await registrarCliente({ registro: d.registro, redirect, fetcher });
        clientes[clave] = cliente;
        elegido = { redirect, cliente };
        break;
      } catch (e) {
        ultimo = e;
        // solo se prueba otra direccion si el problema era la direccion
        if (!/redirect/i.test(String(e?.message))) throw e;
        clientes[clave] = { rechazado: true, en: ahora() };
      }
    }
    fs.mkdirSync(raiz, { recursive: true });
    escribirJsonSeguro(rutaClientes, clientes);
    if (!elegido) throw ultimo ?? new Error("TopView no aceptó ninguna dirección de regreso");
    const { redirect, cliente } = elegido;
    const { url, estado, verificador } = urlAutorizacion({ descubierto: d, cliente, redirect });
    for (const [k, v] of pendientes) if (Date.now() - v.desde > 10 * 60 * 1000) pendientes.delete(k);
    pendientes.set(estado, { slug, verificador, redirect, cliente, tokenUrl: d.token, recurso: d.recurso, desde: Date.now() });
    return { url, pegar: redirect !== redirectWeb };
  }

  /** Paso 2: TopView devuelve el codigo; se cambia por el acceso y se guarda. */
  async function completarTopView(estado, codigo, slugEsperado = null) {
    const p = pendientes.get(String(estado ?? ""));
    if (!p || Date.now() - p.desde > 10 * 60 * 1000) throw new Error("La conexión con TopView venció: inténtalo de nuevo");
    if (slugEsperado && p.slug !== slugEsperado) throw new Error("Esa autorización es de otro usuario");
    pendientes.delete(String(estado));
    if (!codigo) throw new Error("TopView no autorizó la conexión");
    const t = await pedirToken({
      tokenUrl: p.tokenUrl,
      cliente: p.cliente,
      params: { grant_type: "authorization_code", code: String(codigo), redirect_uri: p.redirect, code_verifier: p.verificador, resource: p.recurso },
      fetcher,
    });
    const a = leerAjustes(p.slug);
    a.topviewCuenta = { ...t, clientId: p.cliente.clientId, clientSecret: p.cliente.clientSecret ?? null, tokenUrl: p.tokenUrl, recurso: p.recurso, conectado: ahora() };
    a.topviewModo = "cuenta";
    escribirJsonSeguro(rutaAjustes(p.slug), a);
    mcps.delete(p.slug);
    // prueba: que el conector responda con esa cuenta
    let creditos = null;
    try {
      creditos = await topviewDe(p.slug).creditos();
    } catch (e) {
      log.warn?.("[creador] TopView conectado pero sin respuesta:", e?.message ?? e);
    }
    return { creditos };
  }

  function metaDe(usuario) {
    const c = credencialMeta?.(usuario);
    if (!c?.token) throw new Error("Conecta tu cuenta de Meta en Anuncios (con permiso ads_management) para crear campañas");
    return { meta: crearMetaCampanas({ token: c.token, version: c.version, fetcher }), cred: c };
  }

  /** Baja una URL (foto del producto o creativo) -> {bytes, tipo}. */
  async function bajar(url) {
    const r = await fetcher(url, { signal: AbortSignal.timeout(120000) });
    if (!r.ok) throw new Error(`No se pudo bajar ${String(url).slice(0, 80)} (HTTP ${r.status})`);
    const bytes = Buffer.from(await r.arrayBuffer());
    const tipo = String(r.headers?.get?.("content-type") ?? "").split(";")[0] || (/\.png(\?|$)/i.test(url) ? "image/png" : "image/jpeg");
    return { bytes, tipo };
  }

  /** fileId de TopView de cada foto (se sube una sola vez por proyecto). */
  async function referencias(slug, p, tv, conPersonaje) {
    p.referencias = p.referencias ?? {};
    const urls = [...p.fotos];
    const modelo = conPersonaje ? modeloDe(leerAjustes(slug), p) : null;
    if (modelo) urls.push(modelo);
    const ids = [];
    for (const u of urls) {
      if (!p.referencias[u]) {
        const { bytes, tipo } = await bajar(u);
        p.referencias[u] = await tv.subir(bytes, tipo);
        guardarP(slug, p);
      }
      ids.push(p.referencias[u]);
    }
    return { producto: ids.slice(0, p.fotos.length), todas: ids };
  }

  /**
   * Imagen de TopView -> la misma con logo, sello de precio y leyenda puestos
   * por codigo (segunda tienda, si esta activo en Ajustes). -> url | null
   */
  const logos = new Map();
  async function conPiezas(slug, p, url) {
    if (!publicar) return null;
    const a = leerAjustes(slug);
    const sp = sobrepuestoDe(a, p);
    if (!sp.logo && !sp.precio && !sp.leyenda) return null;
    const { bytes } = await bajar(url);
    let logo = null;
    if (sp.logo) {
      if (!logos.has(a.logoSegunda)) logos.set(a.logoSegunda, (await bajar(a.logoSegunda)).bytes);
      logo = logos.get(a.logoSegunda);
    }
    const jpg = await sobreponerPiezas(bytes, {
      logo,
      precio: sp.precio && Number(p.producto?.precio) > 0 ? precioTexto(p.producto.precio) : null,
      leyenda: sp.leyenda ? LEYENDA_SUPLEMENTO : null,
    });
    return publicar(jpg, "jpg");
  }

  /** TopView no acepta mas tareas a la vez (limite del plan). */
  const esLimiteTopView = (msg) => /active task limit|concurren|too many (active |running )?tasks|rate limit|429/i.test(String(msg ?? ""));

  function ponerEnCola(c) {
    c.estado = "en-cola";
    c.cola = c.cola ?? ahora();
    c.error = "En cola: TopView no deja más tareas a la vez con tu plan; se manda sola cuando termine otra.";
  }

  /**
   * Manda UN creativo a TopView. -> "ok" | "cola" (limite de tareas
   * simultaneas: queda en cola y se reintenta solo) | "fallo".
   */
  async function enviarATopView(slug, p, tv, c) {
    try {
      const refs = await referencias(slug, p, tv, p.conPersonaje);
      const modeloVid = p.modeloVideo || modeloVideoDe(leerAjustes(slug).modeloVideo);
      const t =
        c.tipo === "video"
          ? await tv.video({ prompt: c.prompt, fileIds: refs.todas, model: modeloVid })
          : await tv.imagen({ prompt: c.prompt, fileIds: refs.producto });
      if (c.estado === "listo" && c.resultado) c.anteriores = [...(c.anteriores ?? []), c.resultado].slice(-5);
      c.tarea = { ...t, desde: ahora(), ...(c.tipo === "video" ? { modelo: modeloVid } : {}) };
      c.estado = "generando";
      delete c.error;
      delete c.cola;
      return "ok";
    } catch (e) {
      const msg = e?.message ?? String(e);
      if (esLimiteTopView(msg)) {
        ponerEnCola(c);
        return "cola";
      }
      c.estado = "fallo";
      c.error = msg;
      delete c.cola;
      return "fallo";
    }
  }

  // ------------------------------------------------ consulta en segundo plano

  async function revisarTareas() {
    let usuarios = [];
    try {
      usuarios = fs.readdirSync(raiz);
    } catch {
      return;
    }
    for (const slug of usuarios) {
      let archivos = [];
      try {
        archivos = fs.readdirSync(dirProyectos(slug)).filter((f) => f.endsWith(".json"));
      } catch {
        continue;
      }
      for (const f of archivos) {
        const id = f.replace(/\.json$/, "");
        if (ocupados.has(`${slug}/${id}`)) continue;
        const p = leerP(slug, id);
        const pendientes = (p?.creativos ?? []).filter((c) => c.estado === "generando" && c.tarea?.taskId);
        const enCola = (p?.creativos ?? []).filter((c) => c.estado === "en-cola");
        if (!pendientes.length && !enCola.length) continue;
        let tv;
        try {
          tv = topviewDe(slug);
        } catch {
          continue;
        }
        let cambio = false;
        for (const c of pendientes) {
          try {
            const r = await tv.consultar(c.tarea.tipo, c.tarea.taskId);
            if (r.estado === "listo") {
              c.estado = "listo";
              c.resultado = { url: r.url, portada: r.portada, creditos: r.creditos, listo: ahora() };
              delete c.error;
              c.errorSobrepuesto = undefined;
              // logo, precio y leyenda exactos encima (la IA los deforma)
              if (c.tipo === "imagen") {
                try {
                  const hecho = await conPiezas(slug, p, r.url);
                  if (hecho) c.resultado = { ...c.resultado, url: hecho, original: r.url, sobrepuesto: true };
                } catch (e) {
                  c.errorSobrepuesto = e?.message ?? String(e);
                  log.warn?.("[creador] no se pudo sobreponer logo/precio/leyenda:", e?.message ?? e);
                }
              }
              cambio = true;
            } else if (r.estado === "fallo") {
              // TopView la rechazo por el limite de tareas a la vez: vuelve a la cola
              if (esLimiteTopView(r.error)) ponerEnCola(c);
              else {
                c.estado = "fallo";
                c.error = r.error;
              }
              cambio = true;
            } else if (Date.now() - Date.parse(c.tarea.desde) > 30 * 60 * 1000) {
              c.estado = "fallo";
              c.error = "TopView no terminó en 30 minutos";
              cambio = true;
            }
          } catch (e) {
            log.warn?.("[creador] no se pudo consultar TopView:", e?.message ?? e);
          }
        }
        if (cambio) {
          // se relee por si el usuario edito mientras tanto: solo se pisan estos creativos
          const fresco = leerP(slug, id) ?? p;
          for (const c of pendientes) {
            const k = fresco.creativos.findIndex((x) => x.id === c.id);
            if (k >= 0 && fresco.creativos[k].tarea?.taskId === c.tarea.taskId) fresco.creativos[k] = { ...fresco.creativos[k], ...c, prompt: fresco.creativos[k].prompt, copy: fresco.creativos[k].copy };
          }
          guardarP(slug, fresco);
        }
        // los que esperan turno en TopView: se mandan en orden hasta que vuelva a decir que no
        const clave = `${slug}/${id}`;
        if (enCola.length && !ocupados.has(clave)) {
          ocupados.add(clave);
          try {
            const fresco = leerP(slug, id);
            const cola = (fresco?.creativos ?? []).filter((c) => c.estado === "en-cola").sort((a, b) => String(a.cola).localeCompare(String(b.cola)));
            let mando = false;
            for (const c of cola) {
              const r = await enviarATopView(slug, fresco, tv, c);
              mando = true;
              if (r === "cola") break;
            }
            if (mando) guardarP(slug, fresco);
          } catch (e) {
            log.warn?.("[creador] cola de TopView:", e?.message ?? e);
          } finally {
            ocupados.delete(clave);
          }
        }
      }
    }
  }

  function arrancar() {
    if (reloj) return;
    reloj = setInterval(() => {
      actividad("creador: revisar tareas");
      revisarTareas().catch((e) => log.warn?.("[creador]", e?.message ?? e));
    }, cadaMs);
    reloj.unref?.();
  }
  function detener() {
    if (reloj) clearInterval(reloj);
    reloj = null;
  }

  // --------------------------------------------------------- crear campana

  async function montarCampana(usuario, slug, id) {
    const clave = `${slug}/${id}`;
    ocupados.add(clave);
    const p = leerP(slug, id);
    const paso = (texto, ok = true) => {
      p.campana.pasos.push({ texto, ok, en: ahora() });
      guardarP(slug, p);
    };
    try {
      const a = leerAjustes(slug);
      const { meta } = metaDe(usuario);
      const cuentaId = p.meta?.cuentaId || a.cuentaId;
      const paginaId = p.meta?.paginaId || a.paginaId;
      if (!cuentaId || !paginaId) throw new Error("Elige la cuenta publicitaria y la página de Facebook");
      const cuenta = await meta.cuenta(cuentaId);
      if (!cuenta.activa) throw new Error(`La cuenta publicitaria ${cuenta.nombre} no está activa en Meta`);
      const presupuesto = Number(p.presupuesto) || PRESUPUESTO_DEFECTO;
      if (cuenta.minimoDiario && presupuesto < cuenta.minimoDiario) {
        throw new Error(`El presupuesto mínimo diario de esa cuenta es ${precioTexto(cuenta.minimoDiario)} ${cuenta.moneda}`);
      }
      const ids = (p.campana.ids = p.campana.ids ?? { anuncios: {} });
      ids.anuncios = ids.anuncios ?? {};
      const elegidos = p.creativos.filter((c) => c.incluir && c.estado === "listo" && c.resultado?.url);
      if (!elegidos.length) throw new Error("No hay creativos listos marcados para la campaña");

      // 1. medios
      for (const c of elegidos) {
        if (ids.anuncios[c.id]?.medio) continue;
        if (c.tipo === "imagen") {
          const { bytes } = await bajar(c.resultado.url);
          const img = await meta.subirImagen(cuentaId, bytes, `${p.producto.nombre} ${c.id}.jpg`);
          ids.anuncios[c.id] = { ...(ids.anuncios[c.id] ?? {}), medio: { tipo: "imagen", hash: img.hash } };
        } else {
          const vid = await meta.subirVideo(cuentaId, c.resultado.url, `${p.producto.nombre} ${c.id}.mp4`);
          ids.anuncios[c.id] = { ...(ids.anuncios[c.id] ?? {}), medio: { tipo: "video", videoId: vid, portada: c.resultado.portada ?? null } };
        }
        paso(`${c.tipo === "imagen" ? "Imagen" : "Video"} "${c.angulo}" subido a Meta`);
      }
      // los videos tienen que quedar procesados antes del anuncio
      for (const c of elegidos.filter((x) => x.tipo === "video")) {
        const m = ids.anuncios[c.id].medio;
        if (m.listo) continue;
        let est = "processing";
        for (let i = 0; i < 60 && est !== "ready"; i++) {
          est = await meta.estadoVideo(m.videoId).catch(() => "processing");
          if (est === "error") throw new Error(`Meta no pudo procesar el video "${c.angulo}"`);
          if (est !== "ready") await dormir(esperaVideoMs);
        }
        if (est !== "ready") throw new Error(`Meta sigue procesando el video "${c.angulo}": intenta de nuevo en unos minutos`);
        m.listo = true;
        guardarP(slug, p);
      }

      // 2. campana
      const marca = marcaDe(a, p).marca;
      if (!ids.campana) {
        ids.campana = await meta.crearCampana(cuentaId, {
          nombre: `${marca} · ${p.producto.nombre} · WhatsApp · ${fechaCorta()}`,
          presupuestoDiario: presupuesto,
          moneda: cuenta.moneda,
        });
        ids.moneda = cuenta.moneda;
        paso(`Campaña creada (pausada) con ${precioTexto(presupuesto)} ${cuenta.moneda} diarios`);
      }

      // 3. conjunto
      if (!ids.conjunto) {
        const excl = await meta.exclusiones(EXCLUSIONES_ZUNTO);
        ids.conjunto = await meta.crearConjunto(cuentaId, {
          campana: ids.campana,
          nombre: `${p.producto.nombre} · Colombia · WhatsApp`,
          paginaId,
          exclusiones: excl,
        });
        paso(
          excl.faltan.length
            ? `Conjunto creado; faltan exclusiones: ${excl.faltan.join(", ")} (agrégalas en Ads Manager)`
            : "Conjunto creado: Colombia sin San Andrés, Amazonas ni Mitú",
          !excl.faltan.length,
        );
      }

      // 4. un anuncio por creativo
      const bienvenida = p.mensajePredefinido ? mensajeBienvenida({ predefinido: p.mensajePredefinido }) : null;
      for (const c of elegidos) {
        const reg = ids.anuncios[c.id];
        if (reg.anuncio) continue;
        if (!reg.creativo) {
          const cr = await meta.crearCreativo(cuentaId, {
            nombre: `${p.producto.nombre} · ${c.angulo}`,
            paginaId,
            medio: reg.medio,
            texto: c.copy.texto,
            titulo: c.copy.titulo,
            descripcion: c.copy.descripcion,
            bienvenida,
          });
          reg.creativo = cr.id;
          if (cr.sinBienvenida) {
            reg.sinBienvenida = true;
            paso(`"${c.angulo}": Meta no aceptó el mensaje predefinido; ponlo a mano en Ads Manager`, false);
          }
          guardarP(slug, p);
        }
        reg.anuncio = await meta.crearAnuncio(cuentaId, { nombre: `${c.angulo}`, conjunto: ids.conjunto, creativo: reg.creativo });
        paso(`Anuncio "${c.angulo}" creado (pausado)`);
      }

      const rev = await meta.revisarCampana(ids.campana, cuenta.moneda).catch(() => null);
      p.campana.estado = "creada";
      p.campana.revision = rev;
      p.campana.cuenta = { id: cuenta.id, nombre: cuenta.nombre, moneda: cuenta.moneda };
      p.campana.enlace = `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${cuenta.id}&selected_campaign_ids=${ids.campana}`;
      p.estado = "campana";
      delete p.campana.error;
      paso("Listo: todo quedó PAUSADO. Revísalo y actívalo cuando quieras.");
    } catch (e) {
      p.campana.estado = "error";
      p.campana.error = e?.message ?? String(e);
      paso(`Error: ${p.campana.error}`, false);
      log.warn?.("[creador] campaña:", p.campana.error);
    } finally {
      ocupados.delete(clave);
    }
  }

  // ------------------------------------------------------------ fachada

  function para(usuario, { llm = null } = {}) {
    const slug = slugOError(usuario);

    /** Estilos de los ultimos proyectos (incluido este si se vuelve a planear): la IA no los repite. */
    function estilosRecientes(max = 24) {
      let archivos = [];
      try {
        archivos = fs.readdirSync(dirProyectos(slug)).filter((f) => f.endsWith(".json"));
      } catch {
        return [];
      }
      const ps = archivos
        .map((f) => leerP(slug, f.replace(/\.json$/, "")))
        .filter((x) => x?.creativos?.length)
        .sort((x, y) => String(y.actualizado).localeCompare(String(x.actualizado)))
        .slice(0, 8);
      const out = [];
      for (const x of ps) for (const c of x.creativos) if (c.estilo && !out.includes(c.estilo)) out.push(c.estilo);
      return out.slice(0, max);
    }

    function proyecto(id) {
      const p = leerP(slug, id);
      if (!p) throw new Error("Ese proyecto no existe");
      return p;
    }

    return {
      /** Ajustes del usuario (sin la API key: solo enmascarada). */
      ajustes() {
        const a = leerAjustes(slug);
        const c = credencialMeta?.(usuario) ?? null;
        return {
          topview: {
            configurada: Boolean((a.topviewCuenta?.access && a.topviewModo !== "api") || (a.topviewKey && a.topviewUid)),
            modo: a.topviewCuenta?.access && a.topviewModo !== "api" ? "cuenta" : a.topviewKey && a.topviewUid ? "api" : null,
            cuenta: a.topviewCuenta?.access ? { conectado: a.topviewCuenta.conectado ?? null } : null,
            key: enmascarar(a.topviewKey ?? ""),
            uid: a.topviewUid ?? "",
          },
          cuentaId: a.cuentaId ?? "",
          paginaId: a.paginaId ?? "",
          paginaNombre: a.paginaNombre ?? "",
          presupuesto: Number(a.presupuesto) || PRESUPUESTO_DEFECTO,
          fotoModelo: a.fotoModelo ?? "",
          fotoModeloSegunda: a.fotoModeloSegunda ?? "",
          logoSegunda: a.logoSegunda ?? "",
          sobreponerSegunda: a.sobreponerSegunda !== false,
          marca: a.marca || "ZUNTO",
          contraEntrega: Boolean(a.contraEntrega),
          meta: { conectada: Boolean(c?.token), cuentas: c?.cuentas ?? [] },
          costos: COSTO_CREDITOS,
          modelos: { imagen: DEFECTOS_TOPVIEW.imagen.model, video: modeloVideoDe(a.modeloVideo) },
          modeloVideoDefecto: DEFECTOS_TOPVIEW.video.model,
          marcaSegunda: a.marcaSegunda || "",
          marcaSegundaDefecto: MARCA_SEGUNDA_DEFECTO,
          identidadSegunda: a.identidadSegunda || "",
          identidadSegundaDefecto: IDENTIDAD_SEGUNDA_DEFECTO,
          modelosVideo: MODELOS_VIDEO.map((m) => m.id),
          ia: {
            proveedor: iaDe(a),
            claude: { configurada: Boolean(a.claudeKey), key: enmascarar(a.claudeKey ?? ""), modelo: a.claudeModelo || MODELOS_CLAUDE[0].id },
            modelosClaude: MODELOS_CLAUDE,
            zunto: { configurada: Boolean(llm?.apiKey), modelo: llm?.modelo ?? "" },
          },
        };
      },

      guardarAjustes(cambios = {}) {
        const a = leerAjustes(slug);
        if (typeof cambios.topviewKey === "string" && cambios.topviewKey.trim()) a.topviewKey = cambios.topviewKey.trim();
        if (typeof cambios.topviewUid === "string" && cambios.topviewUid.trim()) a.topviewUid = cambios.topviewUid.trim();
        if (cambios.borrarTopview) {
          delete a.topviewKey;
          delete a.topviewUid;
        }
        if (cambios.desconectarTopview) {
          delete a.topviewCuenta;
          mcps.delete(slug);
        }
        if (cambios.topviewModo === "api" || cambios.topviewModo === "cuenta") a.topviewModo = cambios.topviewModo;
        if (cambios.logoSegunda !== undefined) a.logoSegunda = /^https:\/\//.test(String(cambios.logoSegunda)) ? String(cambios.logoSegunda).slice(0, 500) : "";
        if (typeof cambios.sobreponerSegunda === "boolean") a.sobreponerSegunda = cambios.sobreponerSegunda;
        for (const k of ["cuentaId", "paginaId", "paginaNombre", "fotoModelo", "fotoModeloSegunda", "marca"]) {
          if (typeof cambios[k] === "string") a[k] = cambios[k].trim().slice(0, 500);
        }
        if (cambios.presupuesto !== undefined) {
          const n = Number(cambios.presupuesto);
          if (!Number.isFinite(n) || n <= 0) throw new Error("El presupuesto debe ser un número mayor que 0");
          a.presupuesto = Math.round(n);
        }
        if (cambios.contraEntrega !== undefined) a.contraEntrega = Boolean(cambios.contraEntrega);
        if (cambios.modeloVideo !== undefined) a.modeloVideo = modeloVideoDe(cambios.modeloVideo);
        if (cambios.marcaSegunda !== undefined) a.marcaSegunda = txt(cambios.marcaSegunda, 40);
        if (cambios.identidadSegunda !== undefined) a.identidadSegunda = txt(cambios.identidadSegunda, 3000);
        if (typeof cambios.claudeKey === "string" && cambios.claudeKey.trim()) a.claudeKey = cambios.claudeKey.trim();
        if (cambios.borrarClaude) delete a.claudeKey;
        if (typeof cambios.claudeModelo === "string" && MODELOS_CLAUDE.some((m) => m.id === cambios.claudeModelo)) a.claudeModelo = cambios.claudeModelo;
        if (cambios.iaProveedor === "claude" || cambios.iaProveedor === "zunto") a.iaProveedor = cambios.iaProveedor;
        escribirJsonSeguro(rutaAjustes(slug), a);
        return this.ajustes();
      },

      /** "Conectar TopView": URL de autorizacion de TopView para este usuario. */
      conectarTopView(redirect) {
        if (!/^https?:\/\//.test(String(redirect ?? ""))) throw new Error("No se pudo armar la dirección de regreso");
        return iniciarTopView(slug, redirect);
      },

      /** Termina la conexion con la direccion que la persona pego (regreso local). */
      async completarTopViewPegado(texto) {
        const t = String(texto ?? "").trim();
        let u;
        try {
          u = new URL(t);
        } catch {
          throw new Error("Pega la dirección completa (empieza con http://localhost o http://127.0.0.1)");
        }
        const err = u.searchParams.get("error");
        if (err) throw new Error(u.searchParams.get("error_description") || `TopView respondió: ${err}`);
        const code = u.searchParams.get("code");
        const state = u.searchParams.get("state");
        if (!code || !state) throw new Error("Esa dirección no trae el código de TopView: copia la de la barra del navegador después de autorizar");
        return completarTopView(state, code, slug);
      },

      /** Prueba la llave de Claude. */
      async probarIA() {
        const a = leerAjustes(slug);
        if (!a.claudeKey) throw new Error("Primero guarda la API key de Claude");
        await probarClaude({ apiKey: a.claudeKey, modelo: a.claudeModelo, fetcher });
        return { msg: "Claude responde bien" };
      },

      /** Prueba la llave de TopView y devuelve los creditos. */
      async creditos() {
        return { creditos: await topviewDe(slug).creditos() };
      },

      /** Paginas de Facebook del token del usuario. */
      async paginas() {
        const { meta } = metaDe(usuario);
        return { paginas: await meta.paginas() };
      },

      lista() {
        let archivos = [];
        try {
          archivos = fs.readdirSync(dirProyectos(slug)).filter((f) => f.endsWith(".json"));
        } catch {
          /* ninguno */
        }
        return archivos
          .map((f) => leerP(slug, f.replace(/\.json$/, "")))
          .filter(Boolean)
          .map((p) => ({
            id: p.id,
            producto: p.producto?.nombre ?? "",
            estado: p.estado,
            creado: p.creado,
            actualizado: p.actualizado,
            portada: p.creativos?.find((c) => c.estado === "listo" && c.tipo === "imagen")?.resultado?.url ?? p.fotos?.[0] ?? null,
            creativos: p.creativos?.length ?? 0,
            listos: p.creativos?.filter((c) => c.estado === "listo").length ?? 0,
            campana: p.campana?.estado ?? null,
          }))
          .sort((x, y) => String(y.actualizado).localeCompare(String(x.actualizado)));
      },

      get(id) {
        const p = proyecto(id);
        return { ...p, ocupado: ocupados.has(`${slug}/${id}`) };
      },

      crear(datos = {}) {
        const pr = datos.producto ?? {};
        const nombre = txt(pr.nombre, 120);
        if (!nombre) throw new Error("Falta el nombre del producto");
        // pesos colombianos: "199.900" o 199900 (sin centavos)
        const precio = typeof pr.precio === "number" ? Math.round(pr.precio) : Number(String(pr.precio ?? "").split(",")[0].replace(/\D/g, ""));
        if (!Number.isFinite(precio) || precio <= 0) throw new Error("Falta el precio del producto");
        const fotos = (Array.isArray(datos.fotos) ? datos.fotos : [])
          .map((u) => String(u ?? "").trim())
          .filter((u) => /^https:\/\//i.test(u))
          .slice(0, MAX_FOTOS);
        if (!fotos.length) throw new Error("Agrega al menos una foto real del producto (TopView genera a partir de ellas)");
        const a = leerAjustes(slug);
        const p = {
          id: nuevoId(),
          estado: "nuevo",
          creado: ahora(),
          producto: {
            id: pr.id ? String(pr.id) : null,
            nombre,
            precio,
            descripcion: txt(pr.descripcion, 3000),
            contenido: txt(pr.contenido, 500),
            variantes: txt(pr.variantes, 500),
            // si vino de Dropi: para crearlo en LucidSales enlazado
            idDropi: /^\d{1,12}$/.test(String(pr.idDropi ?? "")) ? String(pr.idDropi) : null,
            dropiLink: /^https:\/\/([\w-]+\.)?dropi\.co\//i.test(String(pr.dropiLink ?? "")) ? String(pr.dropiLink).slice(0, 400) : null,
            nombreDropi: txt(pr.nombreDropi, 200) || null,
            precioProveedor: Number(pr.precioProveedor) > 0 ? Math.round(Number(pr.precioProveedor)) : null,
            precioSugerido: Number(pr.precioSugerido) > 0 ? Math.round(Number(pr.precioSugerido)) : null,
          },
          fotos,
          conPersonaje: datos.conPersonaje !== false && Boolean(modeloDe(a, { tienda: datos.tienda })),
          cantidades: {
            imagenes: Math.max(0, Math.min(MAX_IMAGENES, Number(datos.imagenes ?? 4) || 0)),
            videos: Math.max(0, Math.min(MAX_VIDEOS, Number(datos.videos ?? 3) || 0)),
          },
          notas: txt(datos.notas, 1000),
          creatividad: CREATIVIDAD[datos.creatividad] ? datos.creatividad : "equilibrada",
          textosVideo: datos.textosVideo === true,
          modeloVideo: datos.modeloVideo ? modeloVideoDe(datos.modeloVideo) : "",
          tienda: datos.tienda === "nueva" ? "nueva" : "zunto",
          declaraciones: txt(datos.declaraciones, 1500),
          presupuesto: Number(datos.presupuesto) > 0 ? Math.round(Number(datos.presupuesto)) : Number(a.presupuesto) || PRESUPUESTO_DEFECTO,
          meta: { cuentaId: datos.cuentaId || a.cuentaId || "", paginaId: datos.paginaId || a.paginaId || "" },
          creativos: [],
          campana: null,
        };
        if (!p.cantidades.imagenes && !p.cantidades.videos) throw new Error("Pide al menos un creativo");
        return guardarP(slug, p);
      },

      /**
       * La IA escribe prompts, copys, ficha y bienvenida. Sigue en segundo
       * plano (puede tardar 1-2 min): el panel consulta el proyecto.
       */
      planear(id) {
        const clave = `${slug}/${id}`;
        if (ocupados.has(clave)) throw new Error("Este proyecto ya está trabajando: espera un momento");
        const p = proyecto(id);
        if (p.creativos?.some((c) => c.estado === "generando" || c.estado === "en-cola")) throw new Error("Hay creativos generándose: espera a que terminen");
        if (p.campana?.estado === "creada" || p.campana?.estado === "activa" || p.campana?.estado === "creando") {
          throw new Error("La campaña ya está en Meta: crea un proyecto nuevo para otras ideas");
        }
        const a = leerAjustes(slug);
        const conClaude = iaDe(a) === "claude";
        if (conClaude && !a.claudeKey) throw new Error("Falta la API key de Claude (Creador IA > Ajustes)");
        if (!conClaude && !llm?.apiKey) throw new Error("No hay API key de la IA (Ajustes > Subida a Dropi > IA que lee los chats)");
        p.planeando = ahora();
        delete p.errorPlan;
        guardarP(slug, p);
        ocupados.add(clave);
        void (async () => {
          try {
            const conPersonaje = p.conPersonaje && Boolean(modeloDe(a, p));
            const sistema = promptSistema({
              ...marcaDe(a, p),
              contraEntrega: Boolean(a.contraEntrega),
              creatividad: p.creatividad,
              textosVideo: p.textosVideo === true,
              sobrepuesto: sobrepuestoDe(a, p),
            });
            const usuarioIA = promptUsuario(p, { conPersonaje, recientes: estilosRecientes() });
            const crudo = conClaude
              ? await pedirPlanClaude({
                  apiKey: a.claudeKey,
                  modelo: a.claudeModelo,
                  fetcher,
                  sistema,
                  usuario: usuarioIA,
                  fotos: [...p.fotos, ...(conPersonaje ? [modeloDe(a, p)] : [])],
                })
              : await pedirPlanIA({ ...llm, fetcher, sistema, usuario: usuarioIA });
            const plan = normalizarPlan(crudo, p.cantidades);
            const fresco = proyecto(id);
            Object.assign(fresco, plan, {
              estado: "plan",
              ia: conClaude ? (MODELOS_CLAUDE.find((m) => m.id === (a.claudeModelo || MODELOS_CLAUDE[0].id))?.nombre.split(" · ")[0] ?? "Claude") : `IA de Zunto (${llm?.modelo ?? ""})`,
            });
            delete fresco.planeando;
            guardarP(slug, fresco);
          } catch (e) {
            const fresco = leerP(slug, id);
            if (fresco) {
              delete fresco.planeando;
              fresco.errorPlan = e?.message ?? String(e);
              guardarP(slug, fresco);
            }
            log.warn?.("[creador] plan:", e?.message ?? e);
          } finally {
            ocupados.delete(clave);
          }
        })();
        return p;
      },

      /**
       * Plan pegado por el usuario (JSON con el formato del plan): reemplaza
       * los creativos, la ficha y la bienvenida sin llamar a la IA.
       */
      importarPlan(id, texto) {
        const clave = `${slug}/${id}`;
        if (ocupados.has(clave)) throw new Error("Este proyecto ya está trabajando: espera un momento");
        const p = proyecto(id);
        if (p.creativos?.some((c) => c.estado === "generando" || c.estado === "en-cola")) throw new Error("Hay creativos generándose: espera a que terminen");
        if (p.campana?.estado === "creada" || p.campana?.estado === "activa" || p.campana?.estado === "creando") {
          throw new Error("La campaña ya está en Meta: crea un proyecto nuevo para otras ideas");
        }
        const a = leerAjustes(slug);
        const conModelo = Boolean(p.conPersonaje && modeloDe(a, p));
        const { plan, cantidades, avisos } = importarPlanJSON(texto, { fotos: p.fotos?.length ?? 0, conModelo });
        Object.assign(p, plan, { estado: "plan", ia: "JSON pegado", cantidades });
        delete p.planeando;
        delete p.errorPlan;
        guardarP(slug, p);
        return { proyecto: p, avisos };
      },

      /**
       * La IA escribe UN creativo (prompt + copy) con el concepto de la
       * campaña y distinto de los que ya hay. Sobre uno existente (cid) o uno
       * nuevo del tipo pedido. En segundo plano: el panel consulta el proyecto.
       */
      /**
       * Importacion masiva: con los datos de un producto de Dropi la IA
       * escribe solo la ficha de LucidSales (nombre, descripcion, modo de
       * uso, caracteristicas, contenido y bienvenida). No crea nada.
       */
      async fichaIA({ producto = {}, precio = 0, tienda = "zunto", buscarWeb = "corta" } = {}) {
        const a = leerAjustes(slug);
        const conClaude = iaDe(a) === "claude";
        if (conClaude && !a.claudeKey) throw new Error("Falta la API key de Claude (Creador IA > Ajustes)");
        if (!conClaude && !llm?.apiKey) throw new Error("No hay API key de la IA (Ajustes > Subida a Dropi > IA que lee los chats)");
        // "no" | "corta" (solo si la descripcion de Dropi es corta) | "siempre"
        const descripcion = txt(producto.descripcion, 5000);
        const buscar = buscarWeb === true || buscarWeb === "siempre" || (buscarWeb === "corta" && descripcionPobre(descripcion));
        const sistema = promptFicha({ ...marcaDe(a, { tienda }), contraEntrega: Boolean(a.contraEntrega), buscarWeb: buscar });
        const fotos = (Array.isArray(producto.imagenes) ? producto.imagenes : []).filter((u) => /^https:\/\//.test(u)).slice(0, 3);
        const usuarioIA = [
          `Producto en Dropi: ${txt(producto.nombre, 200)}`,
          producto.id ? `ID Dropi: ${producto.id}` : "",
          Number(precio) > 0 ? `Precio de venta: ${precioTexto(Number(precio))}` : "",
          `Descripción del proveedor:\n${descripcion || "(sin descripción)"}`,
        ]
          .filter(Boolean)
          .join("\n");
        const crudo = conClaude
          ? await pedirPlanClaude({ apiKey: a.claudeKey, modelo: a.claudeModelo, fetcher, sistema, usuario: usuarioIA, fotos, timeoutMs: 240000, buscarWeb: buscar })
          : buscar
            ? await pedirConBusquedaOpenAI({ ...llm, fetcher, sistema, usuario: usuarioIA })
            : await pedirPlanIA({ ...llm, fetcher, sistema, usuario: usuarioIA });
        const ficha = normalizarFicha(crudo);
        if (!ficha.descripcion) throw new Error("La IA no devolvió la ficha");
        return { ficha, buscoEnInternet: buscar };
      },

      idearCreativo(id, { cid = null, tipo = "imagen", indicacion = "" } = {}) {
        const clave = `${slug}/${id}`;
        if (ocupados.has(clave)) throw new Error("Este proyecto ya está trabajando: espera un momento");
        const a = leerAjustes(slug);
        const conClaude = iaDe(a) === "claude";
        if (conClaude && !a.claudeKey) throw new Error("Falta la API key de Claude (Creador IA > Ajustes)");
        if (!conClaude && !llm?.apiKey) throw new Error("No hay API key de la IA (Ajustes > Subida a Dropi > IA que lee los chats)");
        let p = proyecto(id);
        if (!cid) {
          p = this.agregarCreativo(id, tipo);
          cid = p.creativos.at(-1).id;
        }
        const c = p.creativos.find((x) => x.id === cid);
        if (!c) throw new Error("Ese creativo no existe");
        if (c.estado === "generando") throw new Error("Ese creativo se está generando en TopView: espera a que termine");
        c.ideando = ahora();
        delete c.errorIdea;
        guardarP(slug, p);
        ocupados.add(clave);
        const pista = txt(indicacion, 500);
        void (async () => {
          try {
            const conPersonaje = p.conPersonaje && Boolean(modeloDe(a, p));
            const sistema = promptSistema({
              ...marcaDe(a, p),
              contraEntrega: Boolean(a.contraEntrega),
              creatividad: p.creatividad,
              textosVideo: p.textosVideo === true,
              sobrepuesto: sobrepuestoDe(a, p),
            });
            const otros = p.creativos
              .filter((x) => x.id !== cid && (x.prompt || x.angulo))
              .map((x) => `- ${x.tipo}: ${x.angulo}${x.estilo ? ` (${x.estilo})` : ""}`);
            const usuarioIA = [
              promptUsuario(p, { conPersonaje, recientes: [] }).replace(/\nGenera \d+ creativos de imagen y \d+ de video, en ese orden\.$/, ""),
              p.concepto ? `Concepto de la campaña (síguelo): ${p.concepto}` : "",
              otros.length ? `Creativos que ya tiene la campaña (el nuevo debe ser distinto en idea, gancho y estilo):\n${otros.join("\n")}` : "",
              pista ? `Para este creativo el usuario pide: ${pista}` : "",
              `Escribe SOLO 1 creativo nuevo de ${c.tipo === "video" ? "VIDEO" : "IMAGEN"} con su copy. Responde solo con {"creativos":[{...}]} (sin ficha, bienvenida ni lo demás).`,
            ]
              .filter(Boolean)
              .join("\n");
            const crudo = conClaude
              ? await pedirPlanClaude({
                  apiKey: a.claudeKey,
                  modelo: a.claudeModelo,
                  fetcher,
                  sistema,
                  usuario: usuarioIA,
                  fotos: [...p.fotos, ...(conPersonaje ? [modeloDe(a, p)] : [])],
                })
              : await pedirPlanIA({ ...llm, fetcher, sistema, usuario: usuarioIA });
            const lista = Array.isArray(crudo?.creativos) ? crudo.creativos : [];
            const nuevo =
              lista.find((x) => String(x?.tipo ?? "").toLowerCase().startsWith(c.tipo === "video" ? "vid" : "imag")) ?? lista[0];
            if (!nuevo?.prompt) throw new Error("La IA no devolvió el creativo");
            const fresco = proyecto(id);
            const x = fresco.creativos.find((y) => y.id === cid);
            if (x) {
              Object.assign(x, {
                angulo: txt(nuevo.angulo, 80) || x.angulo,
                estilo: txt(nuevo.estilo, 80),
                porque: txt(nuevo.porque, 240),
                prompt: txt(nuevo.prompt, 7000),
                copy: {
                  texto: txt(nuevo.copy?.texto, 2000),
                  titulo: txt(nuevo.copy?.titulo, 40),
                  descripcion: txt(nuevo.copy?.descripcion, 120),
                },
              });
              if (x.estado === "fallo") x.estado = "borrador";
              delete x.ideando;
              guardarP(slug, fresco);
            }
          } catch (e) {
            const fresco = leerP(slug, id);
            const x = fresco?.creativos?.find((y) => y.id === cid);
            if (x) {
              delete x.ideando;
              x.errorIdea = e?.message ?? String(e);
              guardarP(slug, fresco);
            }
            log.warn?.("[creador] idear creativo:", e?.message ?? e);
          } finally {
            ocupados.delete(clave);
          }
        })();
        return proyecto(id);
      },

      /** Cambios del usuario: prompts, copys, incluir, ficha, presupuesto... */
      editar(id, cambios = {}) {
        const p = proyecto(id);
        for (const c of Array.isArray(cambios.creativos) ? cambios.creativos : []) {
          const x = p.creativos.find((y) => y.id === c?.id);
          if (!x) continue;
          if (typeof c.prompt === "string") x.prompt = txt(c.prompt, 7000);
          if (typeof c.angulo === "string") x.angulo = txt(c.angulo, 80);
          if (c.copy && typeof c.copy === "object") {
            x.copy = {
              texto: typeof c.copy.texto === "string" ? txt(c.copy.texto, 2000) : x.copy.texto,
              titulo: typeof c.copy.titulo === "string" ? txt(c.copy.titulo, 40) : x.copy.titulo,
              descripcion: typeof c.copy.descripcion === "string" ? txt(c.copy.descripcion, 120) : x.copy.descripcion,
            };
          }
          if (typeof c.incluir === "boolean") x.incluir = c.incluir;
        }
        if (cambios.ficha && typeof cambios.ficha === "object") {
          for (const k of ["descripcion", "modoUso", "caracteristicas", "contenido"]) {
            if (typeof cambios.ficha[k] === "string") p.ficha = { ...(p.ficha ?? {}), [k]: txt(cambios.ficha[k]) };
          }
        }
        if (CREATIVIDAD[cambios.creatividad]) p.creatividad = cambios.creatividad;
        if (typeof cambios.textosVideo === "boolean") p.textosVideo = cambios.textosVideo;
        // modelo de video de este proyecto ("" = el de los ajustes)
        if (cambios.modeloVideo !== undefined) p.modeloVideo = cambios.modeloVideo ? modeloVideoDe(cambios.modeloVideo) : "";
        // tienda del producto: Zunto o la segunda (bienestar y suplementos)
        if (cambios.tienda !== undefined) p.tienda = cambios.tienda === "nueva" ? "nueva" : "zunto";
        if (cambios.declaraciones !== undefined) p.declaraciones = txt(cambios.declaraciones, 1500);
        if (typeof cambios.notas === "string") p.notas = txt(cambios.notas, 1000);
        if (typeof cambios.bienvenida === "string") p.bienvenida = txt(cambios.bienvenida, 1500);
        if (typeof cambios.mensajePredefinido === "string") p.mensajePredefinido = txt(cambios.mensajePredefinido, 300);
        if (cambios.presupuesto !== undefined) {
          const n = Number(cambios.presupuesto);
          if (!Number.isFinite(n) || n <= 0) throw new Error("El presupuesto debe ser mayor que 0");
          p.presupuesto = Math.round(n);
        }
        // producto de LucidSales enlazado (p. ej. recien creado desde aqui)
        if (cambios.productoId !== undefined) p.producto = { ...p.producto, id: cambios.productoId ? String(cambios.productoId).slice(0, 30) : null };
        if (typeof cambios.cuentaId === "string") p.meta = { ...(p.meta ?? {}), cuentaId: cambios.cuentaId };
        if (typeof cambios.paginaId === "string") p.meta = { ...(p.meta ?? {}), paginaId: cambios.paginaId };
        return guardarP(slug, p);
      },

      /** Agrega un creativo vacio (imagen o video) para escribirlo a mano. */
      agregarCreativo(id, tipo) {
        const p = proyecto(id);
        const t = tipo === "video" ? "video" : "imagen";
        const pref = t === "imagen" ? "img" : "vid";
        let n = 1;
        while (p.creativos.some((c) => c.id === `${pref}${n}`)) n++;
        p.creativos.push({
          id: `${pref}${n}`,
          tipo: t,
          angulo: `${t === "imagen" ? "Imagen" : "Video"} ${n}`,
          prompt: "",
          copy: { texto: "", titulo: "", descripcion: "" },
          incluir: true,
          estado: "borrador",
        });
        return guardarP(slug, p);
      },

      /**
       * Manda a TopView los creativos pedidos (o todos los que no estan
       * listos ni generando). Devuelve el proyecto con sus tareas.
       */
      async generar(id, { ids = null, forzar = false } = {}) {
        const clave = `${slug}/${id}`;
        if (ocupados.has(clave)) throw new Error("Este proyecto ya está trabajando: espera un momento");
        ocupados.add(clave);
        try {
          const p = proyecto(id);
          const objetivo = p.creativos.filter((c) =>
            Array.isArray(ids) && ids.length ? ids.includes(c.id) : c.incluir && c.estado !== "listo" && c.estado !== "generando",
          );
          if (!objetivo.length) throw new Error("No hay creativos para generar");
          const sinPrompt = objetivo.find((c) => !c.prompt);
          if (sinPrompt) throw new Error(`"${sinPrompt.angulo}" no tiene prompt`);
          // la revision automatica encontro algo que Meta/INVIMA rechaza: no se
          // gastan creditos salvo que la persona lo confirme
          const conErrores = objetivo.filter((c) => (c.revision ?? []).some((r) => r.nivel === "error"));
          if (conErrores.length && !forzar) {
            const e = new Error(
              `La revisión encontró problemas en ${conErrores.map((c) => `«${c.angulo}»`).join(", ")}: ` +
                conErrores.flatMap((c) => c.revision.filter((r) => r.nivel === "error").map((r) => r.texto)).slice(0, 4).join(" · ") +
                ". Corrígelos o manda igual.",
            );
            e.revision = true;
            throw e;
          }
          const tv = topviewDe(slug);
          let lleno = false;
          for (const c of objetivo) {
            // TopView ya dijo que no recibe mas a la vez: los demas esperan turno
            if (lleno) {
              ponerEnCola(c);
              continue;
            }
            const r = await enviarATopView(slug, p, tv, c);
            if (r === "cola") lleno = true;
          }
          if (p.estado === "plan" || p.estado === "nuevo") p.estado = "creativos";
          guardarP(slug, p);
          return p;
        } finally {
          ocupados.delete(clave);
        }
      },

      /** Arranca la creacion de la campana en Meta (sigue en segundo plano). */
      crearCampana(id) {
        const clave = `${slug}/${id}`;
        if (ocupados.has(clave)) throw new Error("Este proyecto ya está trabajando: espera un momento");
        const p = proyecto(id);
        if (p.campana?.estado === "creada" || p.campana?.estado === "activa") throw new Error("La campaña ya está creada");
        metaDe(usuario); // sin token: error ya
        const listos = p.creativos.filter((c) => c.incluir && c.estado === "listo");
        if (!listos.length) throw new Error("Primero genera y aprueba los creativos");
        if (p.creativos.some((c) => c.incluir && (c.estado === "generando" || c.estado === "en-cola"))) throw new Error("Hay creativos generándose: espera a que terminen o desmárcalos");
        p.campana = { ...(p.campana ?? {}), estado: "creando", pasos: [], desde: ahora() };
        guardarP(slug, p);
        void montarCampana(usuario, slug, id);
        return p;
      },

      /**
       * Publicacion normal en la pagina de Facebook con un creativo listo
       * (imagen o video). texto: el del post (por defecto, el copy).
       */
      async publicarEnPagina(id, { cid, texto } = {}) {
        const p = proyecto(id);
        const c = p.creativos.find((x) => x.id === cid);
        if (!c) throw new Error("No encontré ese creativo");
        if (c.estado !== "listo" || !c.resultado?.url) throw new Error("Ese creativo todavía no está listo");
        const a = leerAjustes(slug);
        const paginaId = p.meta?.paginaId || a.paginaId;
        if (!paginaId) throw new Error("Elige la página de Facebook del proyecto");
        const { meta } = metaDe(usuario);
        const cuerpo = String(texto ?? c.copy?.texto ?? "").trim().slice(0, 5000);
        const r = await meta.publicarEnPagina(paginaId, { tipo: c.tipo, url: c.resultado.url, texto: cuerpo, titulo: c.copy?.titulo ?? "" });
        p.publicaciones = [...(p.publicaciones ?? []), { creativo: c.id, tipo: c.tipo, angulo: c.angulo ?? "", paginaId, ...r, en: ahora() }];
        return guardarP(slug, p);
      },

      /** Enciende (o pausa) campana, conjunto y anuncios. */
      async activar(id, { pausar = false } = {}) {
        const p = proyecto(id);
        const ids = p.campana?.ids;
        if (!ids?.campana || p.campana.estado === "creando") throw new Error("La campaña todavía no está creada");
        const { meta } = metaDe(usuario);
        const est = pausar ? "PAUSED" : "ACTIVE";
        for (const r of Object.values(ids.anuncios ?? {})) if (r.anuncio) await meta.cambiarEstado(r.anuncio, est);
        if (ids.conjunto) await meta.cambiarEstado(ids.conjunto, est);
        await meta.cambiarEstado(ids.campana, est);
        p.campana.estado = pausar ? "creada" : "activa";
        p.campana.pasos.push({ texto: pausar ? "Campaña pausada" : "Campaña ACTIVADA", ok: true, en: ahora() });
        p.campana.revision = await meta.revisarCampana(ids.campana, ids.moneda).catch(() => p.campana.revision);
        return guardarP(slug, p);
      },

      /**
       * Archivos para descargar: un creativo (cid) o todos los listos, mas
       * los textos (copys, ficha y bienvenida) si se piden todos.
       */
      async archivos(id, cid = null) {
        const p = proyecto(id);
        const lista = p.creativos.filter((c) => c.estado === "listo" && c.resultado?.url && (!cid || c.id === cid));
        if (!lista.length) throw new Error(cid ? "Ese creativo todavía no está listo" : "No hay creativos listos para descargar");
        const limpio = (t) =>
          String(t ?? "")
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-zA-Z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 40) || "creativo";
        const base = limpio(p.producto?.nombre);
        const salida = [];
        for (const c of lista) {
          const { bytes, tipo } = await bajar(c.resultado.url);
          const ext = /mp4|video/i.test(tipo) || c.tipo === "video" ? "mp4" : /png/i.test(tipo) ? "png" : /webp/i.test(tipo) ? "webp" : "jpg";
          salida.push({ nombre: `${base}-${c.id}-${limpio(c.angulo)}.${ext}`, datos: bytes, tipo: ext === "mp4" ? "video/mp4" : `image/${ext === "jpg" ? "jpeg" : ext}` });
        }
        if (!cid) {
          const copys = p.creativos
            .filter((c) => c.copy?.texto || c.copy?.titulo)
            .map((c) => `===== ${c.id} · ${c.angulo} (${c.tipo})${c.estilo ? ` · ${c.estilo}` : ""} =====\n\nTEXTO PRINCIPAL:\n${c.copy.texto}\n\nTÍTULO: ${c.copy.titulo}\nDESCRIPCIÓN: ${c.copy.descripcion}\n`)
            .join("\n");
          if (copys) salida.push({ nombre: `${base}-copys.txt`, datos: copys });
          const f = p.ficha ?? {};
          const ficha = [
            p.concepto ? `CONCEPTO\n${p.concepto}` : "",
            f.descripcion ? `DESCRIPCIÓN\n${f.descripcion}` : "",
            f.modoUso ? `MODO DE USO\n${f.modoUso}` : "",
            f.caracteristicas ? `CARACTERÍSTICAS TÉCNICAS\n${f.caracteristicas}` : "",
            f.contenido ? `CONTENIDO DEL PAQUETE\n${f.contenido}` : "",
            p.bienvenida ? `BIENVENIDA DE WHATSAPP\n${p.bienvenida}` : "",
            p.mensajePredefinido ? `MENSAJE CON EL QUE LLEGA EL CLIENTE\n${p.mensajePredefinido}` : "",
          ]
            .filter(Boolean)
            .join("\n\n");
          if (ficha) salida.push({ nombre: `${base}-ficha.txt`, datos: ficha });
        }
        return { base, archivos: salida };
      },

      borrar(id) {
        const p = proyecto(id);
        if (p.campana?.estado === "activa") throw new Error("La campaña está activa: páusala primero");
        fs.rmSync(rutaProyecto(slug, id), { force: true });
        return { ok: true };
      },
    };
  }

  return { para, arrancar, detener, revisarTareas, completarTopView, _montarCampana: montarCampana };
}
