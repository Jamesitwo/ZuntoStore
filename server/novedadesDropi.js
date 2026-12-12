// Novedades de Dropi (las ordenes en estado NOVEDAD): se traen, se clasifican
// por tipo y se propone la solucion, usando SOLO las soluciones que Dropi
// permite para cada una (vienen en la orden: history_new_orders[ultima]
// .solution_list). Parte 1: traer, clasificar y sugerir. El contacto con el
// cliente y la solucion automatica van encima de esto.
//
// API de app.dropi.co (con el token de la sesion del servidor):
//   GET  /orders/myorders/v2?status=NOVEDAD&result_number&start   lista
//   GET  /orders/myorders/v2/{id}                                 detalle
//   POST /orders/saveincidencesolution  { data: [ { order_id, fechaConfirma,
//        direccionConfirma, datosAdicionalDir, solution, telefonoBaseConfirma,
//        nombreConfirma, essolucion: 1, tipocategoria: 0,
//        selectValueConfirma: { id, descripcion, id_componente, nombre_componente },
//        timeStart, timeEnd, location_url } ] }   (visto el 11/12/2026)
import fs from "node:fs";
import path from "node:path";
import { API_DROPI, tel10 } from "./dropiOrdenes.js";

/** Horas que da la transportadora antes de devolver (24–48 h). */
export const HORAS_PLAZO = 48;
export const HORAS_URGENTE = 18;

/** Tipo de novedad segun el texto de la transportadora. */
export function clasificarNovedad(texto = "") {
  const t = String(texto).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  // "no cancela el recaudo" = no tiene el dinero: es de fecha, no de cancelado
  if (/recaudo|dinero|fecha posterior|otro dia|otra fecha|reprogram|aplaz/.test(t)) return "fecha";
  if (/cancel|rechaz|no (lo )?(quiere|acepta|recibe)|desiste|no solicito|no pidio/.test(t)) return "cancelado";
  if (/sector|no se cubre|zona|cobertura|zona roja|orden publico/.test(t)) return "cobertura";
  if (/direcc|no se localiza|no existe|incomplet|errad|nomenclatura|barrio|no ubica/.test(t)) return "direccion";
  if (/ausente|no se logra|se visita|no contesta|no responde|cerrado|nadie|no se encuentra|telefono/.test(t)) return "ausente";
  return "otro";
}

export const NOMBRE_TIPO = {
  direccion: "Dirección",
  ausente: "No lo encontraron",
  fecha: "Otra fecha / recaudo",
  cancelado: "Cancelado / rechazado",
  cobertura: "Sin cobertura",
  otro: "Otra",
};

/** Solucion sugerida para el tipo, entre las que Dropi permite. */
export function sugerirSolucion(tipo, opciones = []) {
  const por = (re) => opciones.find((o) => re.test(String(o?.descripcion ?? "").toLowerCase()));
  const drop = por(/droop|drop/);
  const orden = {
    direccion: [/completar|corregir/, /nueva direcci/],
    ausente: [/fecha asignada/, /misma direcci/, /nueva direcci/],
    fecha: [/fecha asignada/],
    cancelado: [/devoluci/],
    cobertura: [/droop|drop/, /cambio de ciudad/, /devoluci/],
    otro: [],
  }[tipo] ?? [];
  let principal = null;
  for (const re of orden) {
    principal = por(re);
    if (principal) break;
  }
  return { principal: principal ?? null, puntoDrop: drop ?? null };
}

/** Ultima novedad de la orden (detalle de Dropi). */
export function ultimaNovedad(orden = {}) {
  const h = Array.isArray(orden.history_new_orders) ? orden.history_new_orders : [];
  const u = h[h.length - 1] ?? null;
  if (!u) return null;
  let lista = u.solution_list;
  if (typeof lista === "string") {
    try {
      lista = JSON.parse(lista);
    } catch {
      lista = [];
    }
  }
  return {
    idNovedad: u.id ?? null,
    texto: String(u.novedad ?? "").trim(),
    aclaracion: String(u.aclaracion ?? u.comentario ?? "").trim(),
    desde: u.created_at ?? null,
    solucionada: Boolean(u.solution || u.date_solution || u.solved_by_user || u.user_solved),
    opciones: (Array.isArray(lista) ? lista : []).map((o) => ({
      id: Number(o.id),
      descripcion: String(o.descripcion ?? ""),
      id_componente: Number(o.id_componente),
      nombre_componente: String(o.nombre_componente ?? ""),
    })),
  };
}

export function crearNovedadesDropi({ ruta, obtenerSesion, fetchImpl = (...a) => fetch(...a), base = API_DROPI, log = console, buscarPedido = null } = {}) {
  const leer = () => {
    try {
      return { novedades: {}, ultima: null, ...JSON.parse(fs.readFileSync(ruta, "utf8")) };
    } catch {
      return { novedades: {}, ultima: null };
    }
  };
  const guardar = (d) => {
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    fs.writeFileSync(`${ruta}.tmp`, JSON.stringify(d, null, 1));
    fs.renameSync(`${ruta}.tmp`, ruta);
  };

  async function get(sesion, ruta2) {
    const r = await fetchImpl(`${base}${ruta2}`, {
      headers: { accept: "application/json", "x-authorization": `Bearer ${sesion.token}`, origin: "https://app.dropi.co", referer: "https://app.dropi.co/" },
      signal: AbortSignal.timeout(30000),
    });
    if (r.status === 401 || r.status === 403) throw new Error("La sesión de Dropi del servidor venció: actualízala en Ajustes → Subida a Dropi");
    const j = await r.json().catch(() => null);
    return j;
  }

  let corriendo = false;
  /** Trae las ordenes en NOVEDAD y su detalle. -> { ok, total, nuevas } */
  async function sincronizar() {
    if (corriendo) return { ok: false, detalle: "Ya se están trayendo las novedades" };
    corriendo = true;
    try {
      const s = await obtenerSesion();
      if (!s?.ok || !s.token) throw new Error(s?.detalle || "No hay sesión de Dropi en el servidor");
      const ids = [];
      for (let start = 0; start < 2000; start += 100) {
        const j = await get(s, `/orders/myorders/v2?result_number=100&start=${start}&status=NOVEDAD`);
        const l = Array.isArray(j?.objects) ? j.objects : [];
        for (const o of l) ids.push(o);
        if (l.length < 100) break;
      }
      const d = leer();
      const vistas = new Set();
      let nuevas = 0;
      for (const o of ids) {
        const id = String(o.id);
        vistas.add(id);
        const previa = d.novedades[id];
        // detalle (trae la novedad y las soluciones que Dropi permite)
        let det = null;
        try {
          det = (await get(s, `/orders/myorders/v2/${id}?warranty=false`))?.objects ?? null;
        } catch (e) {
          log.warn?.("[novedades] detalle", id, e?.message ?? e);
        }
        const nov = det ? ultimaNovedad(det) : null;
        if (!nov) continue;
        const tipo = clasificarNovedad(nov.texto);
        const fila = {
          ...(previa ?? {}),
          id,
          guia: String(o.shipping_guide ?? det?.shipping_guide ?? ""),
          transportadora: String(o.distribution_company?.name ?? ""),
          cliente: [o.name, o.surname].filter(Boolean).join(" ").trim(),
          telefono: tel10(o.phone),
          ciudad: String(o.city?.name ?? o.city ?? ""),
          departamento: String(o.state?.name ?? o.state ?? ""),
          direccion: String(o.dir ?? ""),
          total: Number(o.total_order) || null,
          novedad: nov.texto,
          aclaracion: nov.aclaracion,
          idNovedad: nov.idNovedad,
          desde: nov.desde,
          tipo,
          opciones: nov.opciones,
          sugerida: sugerirSolucion(tipo, nov.opciones),
          solucionadaEnDropi: nov.solucionada,
          estado: previa?.idNovedad === nov.idNovedad ? previa.estado ?? "nueva" : "nueva",
          visto: new Date().toISOString(),
        };
        if (!previa || previa.idNovedad !== nov.idNovedad) nuevas++;
        if (buscarPedido && !fila.pedido) {
          try {
            fila.pedido = (await buscarPedido(fila.telefono, id)) ?? null;
          } catch {
            /* sin pedido */
          }
        }
        d.novedades[id] = fila;
      }
      // las que ya no estan en NOVEDAD: resueltas (se guardan 15 dias)
      for (const [id, n] of Object.entries(d.novedades)) {
        if (!vistas.has(id) && n.estado !== "cerrada") {
          n.estado = "cerrada";
          n.cerrada = new Date().toISOString();
        }
        if (n.estado === "cerrada" && Date.now() - Date.parse(n.cerrada ?? 0) > 15 * 864e5) delete d.novedades[id];
      }
      d.ultima = new Date().toISOString();
      guardar(d);
      log.log?.(`[novedades] ${vistas.size} en novedad (${nuevas} nuevas)`);
      return { ok: true, total: vistas.size, nuevas };
    } finally {
      corriendo = false;
    }
  }

  /** Para el panel: abiertas primero, las mas urgentes arriba. */
  function lista() {
    const d = leer();
    const ahora = Date.now();
    const filas = Object.values(d.novedades).map((n) => {
      const desde = Date.parse(String(n.desde ?? "").replace(" ", "T")) || null;
      const horas = desde ? (ahora - desde) / 3600000 : null;
      return { ...n, horas: horas === null ? null : Math.round(horas * 10) / 10, quedan: horas === null ? null : Math.round((HORAS_PLAZO - horas) * 10) / 10 };
    });
    filas.sort((a, b) => (a.estado === "cerrada") - (b.estado === "cerrada") || (a.quedan ?? 999) - (b.quedan ?? 999));
    return { ok: true, ultima: d.ultima, corriendo, filas };
  }

  let timer = null;
  return {
    sincronizar,
    lista,
    arrancar(cadaMin = 120) {
      if (timer) return;
      timer = setInterval(() => sincronizar().catch((e) => log.warn?.("[novedades]", e?.message ?? e)), cadaMin * 60000);
      timer.unref?.();
    },
    detener() {
      clearInterval(timer);
      timer = null;
    },
  };
}
