// Novedades de Dropi, parte 2: las piezas puras de la solucion automatica.
//  - armar la solucion que se manda a Dropi (saveincidencesolution)
//  - el rango de fechas que Dropi deja elegir
//  - el punto Drop del municipio (lista propia, Dropi no la trae)
//  - leer la respuesta del cliente (IA) y decidir que hacer
//
// Formato de Dropi (visto al guardar soluciones reales):
//   fecha (id 13, componente 5 Calendario): fechaConfirma "AAAA-MM-DD"
//   nueva direccion (15) / corregir (24) (componente 6): direccionConfirma + solution (detalle)
//   punto Drop (12, componente 4): direccionConfirma (la del punto)
//   devolucion (8, componente 2): solo la opcion
//   texto (componente 1): solution

/** Hora de Colombia (UTC-5, sin horario de verano). */
const MS_H = 3600000;
/** Sin respuesta, a cuantas horas del vencimiento se aplica lo de por defecto. */
export const HORAS_DEFECTO = 6;
export const ahoraColombia = (ms = Date.now()) => new Date(ms - 5 * MS_H);
export const diaColombia = (ms = Date.now(), masDias = 0) => ahoraColombia(ms + masDias * 24 * MS_H).toISOString().slice(0, 10);
export const horaColombia = (ms = Date.now()) => ahoraColombia(ms).getUTCHours();
/** Se le escribe al cliente solo entre 8 a. m. y 8 p. m. */
export const horaDeEscribir = (ms = Date.now()) => {
  const h = horaColombia(ms);
  return h >= 8 && h < 20;
};

/** Fecha de Dropi ("2026-12-11 10:00:00", hora de Colombia) -> ms. */
export function msDeFechaDropi(s) {
  const t = String(s ?? "").trim();
  if (!t) return null;
  if (/^\d{4}-\d\d-\d\d[ T]\d\d:\d\d(:\d\d)?$/.test(t)) return Date.parse(`${t.replace(" ", "T")}-05:00`) || null;
  return Date.parse(t) || null;
}

/** Dias que Dropi deja elegir para volver a ofrecer: de manana a 5 dias. */
export function rangoFechas(ms = Date.now()) {
  return { min: diaColombia(ms, 1), max: diaColombia(ms, 5) };
}

/** Ajusta una fecha pedida al rango: -> { fecha, ajustada } | null */
export function fechaPermitida(pedida, ms = Date.now()) {
  const { min, max } = rangoFechas(ms);
  const f = /^\d{4}-\d\d-\d\d$/.test(String(pedida ?? "")) ? String(pedida) : null;
  if (!f) return null;
  if (f < min) return { fecha: min, ajustada: true };
  if (f > max) return { fecha: max, ajustada: true };
  return { fecha: f, ajustada: false };
}

/** Opcion de Dropi para un tipo de solucion (entre las permitidas). */
export function opcionPara(tipo, opciones = []) {
  const por = (re) => opciones.find((o) => re.test(String(o?.descripcion ?? "").toLowerCase()));
  const porId = (id) => opciones.find((o) => Number(o?.id) === id);
  switch (tipo) {
    case "fecha":
      return porId(13) ?? por(/fecha asignada/);
    case "direccion":
      return porId(15) ?? por(/nueva direcci/) ?? porId(24) ?? por(/completar|corregir/);
    case "corregir":
      return porId(24) ?? por(/completar|corregir/) ?? porId(15) ?? por(/nueva direcci/);
    case "punto":
      return porId(12) ?? por(/droop|punto drop/);
    case "devolucion":
      return porId(8) ?? por(/devoluci/);
    default:
      return null;
  }
}

/** El cuerpo para POST /orders/saveincidencesolution. */
export function cuerpoSolucion(orderId, opcion, { fecha = "", direccion = "", detalle = "" } = {}) {
  return {
    data: [
      {
        order_id: Number(orderId),
        direccionConfirma: [4, 6].includes(Number(opcion.id_componente)) ? String(direccion).trim() : "",
        nombreConfirma: "",
        datosAdicionalDir: "",
        telefonoBaseConfirma: "",
        fechaConfirma: Number(opcion.id_componente) === 5 ? String(fecha) : "",
        solution: [1, 6].includes(Number(opcion.id_componente)) ? String(detalle).trim().slice(0, 250) : "",
        essolucion: 1,
        tipocategoria: 0,
        selectValueConfirma: {
          id: Number(opcion.id),
          descripcion: String(opcion.descripcion),
          id_componente: Number(opcion.id_componente),
          nombre_componente: String(opcion.nombre_componente),
        },
        timeStart: "",
        timeEnd: "",
        location_url: null,
      },
    ],
  };
}

/** Lo que falta para poder mandar esa solucion (o "" si esta completa). */
export function faltaParaSolucion(opcion, { fecha = "", direccion = "" } = {}, ms = Date.now()) {
  if (!opcion) return "Dropi no permite esa solución para esta orden";
  const comp = Number(opcion.id_componente);
  if (comp === 5) {
    const { min, max } = rangoFechas(ms);
    if (!/^\d{4}-\d\d-\d\d$/.test(fecha)) return "falta la fecha";
    if (fecha < min || fecha > max) return `la fecha debe estar entre ${min} y ${max}`;
  }
  if ((comp === 4 || comp === 6) && String(direccion).trim().length < 6) return "falta la dirección";
  return "";
}

// ---- puntos Drop (lista propia) ----
const norm = (t) =>
  String(t ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Filas pegadas ("Departamento | Municipio | Nombre | Dirección", o con tab/;) -> puntos */
export function leerPuntos(texto = "") {
  const puntos = [];
  for (const linea of String(texto).split(/\r?\n/)) {
    const p = linea.split(/\t|\||;/).map((x) => x.trim());
    if (p.length < 3 || !p.some(Boolean)) continue;
    if (/^departamento$/i.test(p[0])) continue; // encabezado
    const [departamento, municipio, a, b] = p;
    const nombre = b !== undefined ? a : "";
    const direccion = b !== undefined ? b : a;
    if (!municipio || !direccion) continue;
    puntos.push({ departamento, municipio, nombre, direccion });
  }
  return puntos;
}

/** Puntos del municipio de la orden. */
export function puntosDelMunicipio(puntos = [], ciudad = "", departamento = "") {
  const c = norm(ciudad);
  const d = norm(departamento);
  return puntos.filter((p) => norm(p.municipio) === c && (!d || !p.departamento || norm(p.departamento) === d));
}

export function textoPunto(p) {
  return [p.nombre, p.direccion].filter(Boolean).join(" - ");
}

// ---- la respuesta del cliente ----
const MARCA_PLANTILLA = /transportadora nos report/i;

/** Mensajes del cliente despues de la plantilla de la novedad. */
export function respuestaDelCliente(mensajes = []) {
  const lista = Array.isArray(mensajes) ? mensajes : [];
  let desde = -1;
  for (let i = lista.length - 1; i >= 0; i--) {
    if (lista[i]?.de !== "cliente" && MARCA_PLANTILLA.test(String(lista[i]?.texto ?? ""))) {
      desde = i;
      break;
    }
  }
  if (desde < 0) return { plantilla: false, mensajes: [] };
  const despues = lista.slice(desde + 1).filter((m) => m?.de === "cliente" && String(m?.texto ?? "").trim());
  return { plantilla: true, mensajes: despues };
}

export const PROMPT_NOVEDAD = `Eres el asistente de una tienda en Colombia. Un pedido tuvo una NOVEDAD con la transportadora y le escribimos al cliente para saber cómo quiere recibirlo. Lee lo que respondió el cliente y devuelve SOLO un JSON:
{"intencion": "fecha"|"direccion"|"punto"|"devolucion"|"misma"|"asesor"|"nada",
 "fechaISO": "AAAA-MM-DD" o "",
 "direccion": "" ,
 "referencias": "",
 "frase": "la frase exacta del cliente que lo muestra",
 "resumen": "una frase con lo que pidió",
 "seguro": true|false}
- "fecha": quiere que se lo lleven otro día (fechaISO con el día exacto si se puede saber; "mañana", "el viernes"... se calculan con la fecha de hoy).
- "direccion": da una dirección nueva o corregida (pon la dirección completa en "direccion" y barrio, apto, color de la casa, etc. en "referencias").
- "punto": prefiere recogerlo en un punto / oficina de la transportadora.
- "devolucion": SOLO si el cliente dice EXPLÍCITAMENTE que ya no lo quiere, que lo cancela o que lo devuelvan (pon su frase exacta en "frase"). Si solo duda, se queja, no tiene el dinero hoy o no contesta, NO es devolución.
- "misma": que lo vuelvan a llevar a la misma dirección sin dar fecha.
- "asesor": pide hablar con una persona o pregunta algo que no se puede resolver solo.
- "nada": no respondió nada útil todavía.
"seguro" es false si hay dudas o mensajes contradictorios.`;

/** Decide la accion con lo que entendio la IA. -> { accion, tipo?, fecha?, direccion?, detalle?, motivo } */
export function decidir(interp, fila, ms = Date.now()) {
  const i = interp && typeof interp === "object" ? interp : {};
  const opciones = fila?.opciones ?? [];
  const resumen = String(i.resumen ?? "").trim();
  if (!i.intencion || i.intencion === "nada") return { accion: "esperar", motivo: "el cliente aún no responde algo útil" };
  if (i.seguro === false) return { accion: "revisar", motivo: `respuesta con dudas: ${resumen}` };
  if (i.intencion === "asesor") return { accion: "revisar", motivo: `el cliente pide un asesor: ${resumen}` };
  if (i.intencion === "fecha" || i.intencion === "misma") {
    const f = i.intencion === "misma" ? { fecha: diaColombia(ms, 1), ajustada: false } : fechaPermitida(i.fechaISO, ms);
    if (!f) return { accion: "revisar", motivo: `pide otra fecha pero no se sabe el día: ${resumen}` };
    const op = opcionPara("fecha", opciones);
    if (!op) return { accion: "revisar", motivo: "Dropi no permite reprogramar la fecha en esta novedad" };
    return { accion: "resolver", tipo: "fecha", fecha: f.fecha, motivo: f.ajustada ? `pidió ${i.fechaISO}; Dropi solo deja hasta ${f.fecha}` : resumen };
  }
  if (i.intencion === "direccion") {
    if (!String(i.direccion ?? "").trim()) return { accion: "revisar", motivo: `dice que cambia la dirección pero no la escribió: ${resumen}` };
    const op = opcionPara(fila?.tipo === "direccion" ? "corregir" : "direccion", opciones);
    if (!op) return { accion: "revisar", motivo: "Dropi no permite cambiar la dirección en esta novedad" };
    return { accion: "validar-direccion", tipo: fila?.tipo === "direccion" ? "corregir" : "direccion", direccion: String(i.direccion).trim(), detalle: String(i.referencias ?? "").trim(), motivo: resumen };
  }
  if (i.intencion === "punto") {
    if (!opcionPara("punto", opciones)) return { accion: "revisar", motivo: "pide recoger en un punto, pero Dropi no permite punto Drop en esta orden" };
    return { accion: "punto", tipo: "punto", motivo: resumen };
  }
  if (i.intencion === "devolucion") {
    // solo con la frase del cliente pidiendolo
    if (!String(i.frase ?? "").trim()) return { accion: "revisar", motivo: `parece que no lo quiere, pero no lo dijo claramente: ${resumen}` };
    if (!opcionPara("devolucion", opciones)) return { accion: "revisar", motivo: "pide devolución, pero Dropi no la ofrece en esta novedad" };
    return { accion: "resolver", tipo: "devolucion", motivo: `el cliente pidió la devolución: «${String(i.frase).trim().slice(0, 150)}»` };
  }
  return { accion: "revisar", motivo: resumen || "respuesta no reconocida" };
}

/** Si el cliente no responde a tiempo: que se hace por tipo de novedad. */
export function porDefecto(fila, ms = Date.now()) {
  const opciones = fila?.opciones ?? [];
  if (fila?.tipo === "fecha" || fila?.tipo === "ausente") {
    if (opcionPara("fecha", opciones)) return { accion: "resolver", tipo: "fecha", fecha: diaColombia(ms, 1), motivo: "sin respuesta: se vuelve a ofrecer mañana" };
  }
  return { accion: "revisar", motivo: "el cliente no respondió: decide tú" };
}
