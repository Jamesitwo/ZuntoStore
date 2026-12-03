// Revision automatica de los creativos ANTES de mandarlos a TopView: lo que
// Meta/INVIMA rechazan o lo que la IA de imagen va a deformar. No cambia
// nada: devuelve avisos para que una persona decida (los "error" frenan el
// envio a TopView salvo que se confirme).

/** "$69.900" */
const precioTexto = (n) => `$${Math.round(Number(n) || 0).toLocaleString("es-CO").replace(/,/g, ".")}`;

/** Palabra completa (con tildes: el \\b de JS no las entiende). */
const pal = (src) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${src})(?![\\p{L}\\p{N}])`, "iu");

/** Promesas de salud y frases que Meta/INVIMA rechazan en suplementos. */
const SALUD = [
  [pal("cura|curan|curar|cúralo|sanar"), "promete curar"],
  [pal("elimina|eliminar|acaba con|adiós a|adiós al|adios a|adios al"), "«elimina / acaba con / adiós a»"],
  [pal("quema grasa|quemar grasa|quemagrasa"), "«quema grasa»"],
  [pal("adelgaza|adelgazar|adelgazante|baja de peso|bajar de peso|pierde peso|perder peso|kilos de más|kilos de mas|(baja|bajar|pierde|perder|bajó) \\d* ?kilos?"), "habla de peso"],
  [pal("desinflama|desinflamar|antiinflamatorio|antiinflamatoria"), "«desinflama»"],
  [pal("previene|prevenir|alivia|aliviar|trata la \\p{L}+|trata el \\p{L}+"), "previene / alivia / trata"],
  [pal("milagro|milagroso|milagrosa"), "«milagro»"],
  [/sin efectos secundarios/i, "«sin efectos secundarios»"],
  [/(aprobado|recomendado) por m[eé]dicos/i, "«aprobado por médicos»"],
  [/100\s?%/, "«100 %»"],
  [pal("al instante|en \\d+ días|en \\d+ dias|en \\d+ semanas|resultados en"), "plazo o resultado"],
  [pal("detox|desintoxica|desintoxicar|desintoxicante"), "«detox»"],
  [/\b(immune|liver|lymphatic|joint|heart|brain)\s+support\b/i, "afirmación de salud de la etiqueta (en inglés)"],
  [pal("defensas"), "«defensas»"],
];
/** Suponer algo de quien ve el anuncio (atributos personales). */
const PERSONALES = [
  [/¿\s*(sufres|padeces|tienes (sobrepeso|ansiedad|estr[eé]s|dolor|colesterol|diabetes)|te duele|est[aá]s (cansad|estresad|agotad))/i, "pregunta por la condición de quien lo ve"],
  [pal("tu ansiedad|tu sobrepeso|tu dolor|tu enfermedad|tu estrés|tu insomnio|tu diabetes|tu colesterol"), "supone la condición de quien lo ve"],
];

/** Frases de instruccion entre comillas que no son textos de la imagen. */
const NO_ES_TEXTO = /^(no deformar|deja libres|sin texto en pantalla|la misma persona|sin subt[ií]tulos)/i;

/** Textos que el prompt de una imagen pide poner (lo que va entre comillas despues de "Textos"). */
export function textosDeImagen(prompt = "") {
  const t = String(prompt);
  const i = t.search(/\btextos?\b[^:]{0,40}:/i);
  if (i < 0) return [];
  const fin = t.slice(i).search(/\b(look|luz|estilo final)\s*:/i);
  const tramo = fin > 0 ? t.slice(i, i + fin) : t.slice(i);
  return [...tramo.matchAll(/["“«]([^"”»]{1,200})["”»]/g)].map((m) => m[1].trim()).filter((x) => x && !NO_ES_TEXTO.test(x));
}

const palabras = (s) => String(s ?? "").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;

/**
 * @param {object} c          creativo { tipo, prompt, copy }
 * @param {object} o
 * @param {number} o.precio
 * @param {string} o.marca
 * @param {"general"|"bienestar"} o.rubro
 * @param {string} [o.leyenda]
 * @param {boolean} [o.textosVideo]
 * @param {{logo?:boolean, precio?:boolean, leyenda?:boolean}} [o.sobrepuesto]
 * @returns {Array<{nivel: "error"|"aviso", texto: string}>}
 */
export function revisarCreativo(c, { precio = 0, marca = "", rubro = "general", leyenda = "", textosVideo = false, sobrepuesto = {} } = {}) {
  const out = [];
  const add = (nivel, texto) => out.some((x) => x.texto === texto) || out.push({ nivel, texto });
  const prompt = String(c?.prompt ?? "");
  const copy = c?.copy ?? {};
  const textoCopy = [copy.texto, copy.titulo, copy.descripcion].filter(Boolean).join("\n");
  const imagen = c?.tipo !== "video";
  const enPantalla = imagen ? textosDeImagen(prompt) : [];
  const bien = rubro === "bienestar";

  // 1) salud y atributos personales (en lo que se ve y en el copy)
  if (bien) {
    const dondes = [
      ["en la imagen", enPantalla.join(" · ")],
      ["en el video", imagen ? "" : prompt],
      ["en el copy", textoCopy],
    ];
    for (const [donde, texto] of dondes) {
      if (!texto) continue;
      for (const [re, que] of [...SALUD, ...PERSONALES]) {
        const m = re.exec(texto);
        if (m) add("error", `${que} ${donde}: «${m[0]}»`);
      }
    }
  }

  // 2) precio: el del proyecto, y solo donde va
  const real = precio > 0 ? precioTexto(precio) : null;
  const precios = (s) => [...String(s ?? "").matchAll(/\$\s?\d{1,3}(?:[.,]\d{3})+/g)].map((m) => m[0].replace(/\s/g, "").replace(/,/g, "."));
  if (real) {
    for (const [donde, texto] of [["en el prompt", prompt], ["en el copy", textoCopy]]) {
      const malos = precios(texto).filter((x) => x !== real);
      if (malos.length) add("error", `precio distinto al del producto ${donde}: ${[...new Set(malos)].join(", ")} (es ${real})`);
    }
    if (!precios(textoCopy).length && !/\b(mil|pesos)\b/i.test(textoCopy)) add("aviso", "el copy no dice el precio");
  }
  if (imagen && sobrepuesto.precio && precios(enPantalla.join(" ")).length) {
    add("aviso", "la imagen pide escribir el precio, pero el sello del precio lo pone el sistema: saldría dos veces");
  }
  if (imagen && sobrepuesto.logo && marca && enPantalla.some((x) => x.toLowerCase().includes(marca.toLowerCase()))) {
    add("aviso", `la imagen pide escribir «${marca}», pero el logo lo pone el sistema: saldría dos veces`);
  }

  // 3) texto en pantalla (la IA de imagen deforma lo largo)
  if (imagen && enPantalla.length) {
    const ley = leyenda ? enPantalla.filter((x) => !x.includes(leyenda.slice(0, 30))) : enPantalla;
    const fijos = new RegExp(`^(${[marca, real, "pide por whatsapp", "pídelo por whatsapp", "escríbenos por whatsapp", "envío gratis"].filter(Boolean).map((x) => x.replace(/[.*+?^${}()|[\]\\$]/g, "\\$&")).join("|")})$`, "i");
    const editoriales = ley.filter((x) => !fijos.test(x));
    const total = editoriales.reduce((n, x) => n + palabras(x), 0);
    const tope = bien ? 35 : 45;
    if (total > tope) add("aviso", `${total} palabras de texto en la imagen (máx. ~${tope}): la IA las puede deformar`);
    const largo = editoriales.find((x) => palabras(x) > 12);
    if (largo) add("aviso", `texto de más de 12 palabras en la imagen: «${largo.slice(0, 60)}${largo.length > 60 ? "…" : ""}»`);
  }

  // 4) leyenda del suplemento
  if (bien && leyenda) {
    const corta = leyenda.slice(0, 40).toLowerCase();
    if (!String(copy.texto ?? "").toLowerCase().includes(corta)) add("error", "al copy le falta la leyenda del suplemento");
    if (imagen && !sobrepuesto.leyenda && !prompt.toLowerCase().includes(corta)) add("aviso", "la imagen no pide la leyenda del suplemento al pie");
  }

  // 5) videos sin texto
  if (!imagen && !textosVideo && !/sin texto en pantalla/i.test(prompt)) {
    add("aviso", "el video no dice «sin texto en pantalla»: la IA puede poner letras deformadas");
  }

  // 6) copy y titulo
  if (palabras(copy.texto) > 130) add("aviso", `copy de ${palabras(copy.texto)} palabras (máx. ~110)`);
  if (String(copy.titulo ?? "").length >= 40) add("aviso", "el título llegó al tope de 40 caracteres: revisa que no quedó cortado");
  return out;
}
