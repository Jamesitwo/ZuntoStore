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
import {
  HORAS_DEFECTO,
  PROMPT_NOVEDAD,
  cuerpoSolucion,
  decidir,
  diaColombia,
  faltaParaSolucion,
  horaDeEscribir,
  msDeFechaDropi,
  opcionPara,
  porDefecto,
  puntosDelMunicipio,
  rangoFechas,
  respuestaDelCliente,
  textoPunto,
  leerPuntos,
} from "./novedadesAuto.js";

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

/**
 * La novedad en palabras simples para el cliente: va en {{2}} de la plantilla
 * ("La transportadora nos reportó lo siguiente: {{2}}."), sin punto final.
 */
export function textoParaCliente(tipo, novedad = "") {
  const fijos = {
    direccion: "no lograron encontrar tu dirección de entrega",
    ausente: "fueron a entregarlo pero no lograron encontrarte",
    fecha: "nos indicaron que prefieres recibirlo en otra fecha",
    cancelado: "nos reportaron que el pedido no fue recibido",
    cobertura: "la transportadora no llega hasta tu sector",
  };
  if (fijos[tipo]) return fijos[tipo];
  const t = String(novedad ?? "").replace(/\s+/g, " ").trim().replace(/[.\s]+$/, "");
  if (!t) return "hubo un inconveniente con la entrega";
  return t.charAt(0).toLowerCase() + t.slice(1);
}

/** Solucion sugerida para el tipo, entre las que Dropi permite. */
export function sugerirSolucion(tipo, opciones = []) {
  const por = (re) => opciones.find((o) => re.test(String(o?.descripcion ?? "").toLowerCase()));
  const drop = por(/droop|drop/);
  const orden = {
    direccion: [/completar|corregir/, /nueva direcci/],
    ausente: [/fecha asignada/, /misma direcci/, /nueva direcci/],
    fecha: [/fecha asignada/],
    // la devolucion NUNCA se sugiere: solo si el cliente la pide explicitamente
    cancelado: [],
    cobertura: [/droop|drop/, /cambio de ciudad/],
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

export function crearNovedadesDropi({ ruta, obtenerSesion, llamarEnNavegador = null, enviarAviso = null, avisoAutomatico = () => false, dropiDePedido = null, leerChat = null, preguntarIA = null, validarDireccion = null, ahora = () => Date.now(), fetchImpl = (...a) => fetch(...a), base = API_DROPI, log = console, buscarPedido = null } = {}) {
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

  /** POST a Dropi (directo; si lo rechaza, desde la pagina del navegador). -> { status, j } */
  async function post(ruta2, body) {
    const s = await obtenerSesion();
    if (!s?.ok || !s.token) throw new Error(s?.detalle || "No hay sesión de Dropi en el servidor");
    const r = await fetchImpl(`${base}${ruta2}`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json", "x-authorization": `Bearer ${s.token}`, origin: "https://app.dropi.co", referer: "https://app.dropi.co/" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
    });
    if ((r.status === 401 || r.status === 403) && llamarEnNavegador) {
      const n = await llamarEnNavegador(ruta2, { method: "POST", body });
      if (n && n.ok !== false) {
        let j = null;
        try {
          j = JSON.parse(n.texto);
        } catch {
          /* no es JSON */
        }
        return { status: n.status, j };
      }
    }
    const j = await r.json().catch(() => null);
    return { status: r.status, j };
  }

  async function get(sesion, ruta2) {
    const r = await fetchImpl(`${base}${ruta2}`, {
      headers: { accept: "application/json", "x-authorization": `Bearer ${sesion.token}`, origin: "https://app.dropi.co", referer: "https://app.dropi.co/" },
      signal: AbortSignal.timeout(30000),
    });
    if (r.status === 401 || r.status === 403) {
      // la llamada directa puede fallar aunque la sesion sirva: desde la pagina
      if (llamarEnNavegador) {
        const n = await llamarEnNavegador(ruta2, {});
        if (n && n.ok !== false && n.status !== 401 && n.status !== 403) {
          try {
            return JSON.parse(n.texto);
          } catch {
            return null;
          }
        }
      }
      throw new Error(`Dropi rechazó la sesión del servidor (HTTP ${r.status}): vuelve a ponerla en Ajustes → Subida a Dropi`);
    }
    const j = await r.json().catch(() => null);
    return j;
  }

  function armarFila(id, o, nov, previa, origen = "dropi") {
    if (!nov) return null;
    const tipo = clasificarNovedad(nov.texto);
    return {
      ...(previa ?? {}),
      id,
      guia: String(o.shipping_guide ?? o.guia ?? previa?.guia ?? ""),
      transportadora: String(o.distribution_company?.name ?? o.transportadora ?? previa?.transportadora ?? ""),
      cliente: [o.name, o.surname].filter(Boolean).join(" ").trim() || String(o.cliente ?? previa?.cliente ?? ""),
      telefono: tel10(o.phone ?? o.telefono ?? previa?.telefono),
      ciudad: String(o.city?.name ?? o.city ?? o.ciudad ?? previa?.ciudad ?? ""),
      departamento: String(o.state?.name ?? o.state ?? o.departamento ?? previa?.departamento ?? ""),
      direccion: String(o.dir ?? o.direccion ?? previa?.direccion ?? ""),
      total: Number(o.total_order ?? o.total) || previa?.total || null,
      novedad: nov.texto,
      aclaracion: nov.aclaracion,
      idNovedad: nov.idNovedad,
      desde: nov.desde,
      tipo,
      opciones: nov.opciones,
      sugerida: sugerirSolucion(tipo, nov.opciones),
      solucionadaEnDropi: nov.solucionada,
      estado: previa && previa.idNovedad === nov.idNovedad && previa.estado !== "cerrada" ? previa.estado ?? "nueva" : "nueva",
      origen,
      visto: new Date().toISOString(),
    };
  }

  /**
   * Aviso de que una orden entro en novedad (lo manda una integracion por API).
   * Basta el id de la orden de Dropi; Zunto lee el detalle en Dropi (la novedad
   * y las soluciones permitidas). Si Dropi no responde, se guarda con lo que
   * venga en el aviso y se completa en el siguiente intento.
   * -> { ok, id, nueva, tipo, completa }
   */
  async function recibir(aviso = {}) {
    const a = aviso && typeof aviso === "object" ? aviso : {};
    // order_id = orden de Dropi; pedido_id = pedido de LucidSales (se busca
    // con que orden de Dropi se subio). "id" suelto: primero como pedido.
    const limpio = (v) => String(v ?? "").replace(/\D/g, "");
    const pedidoId = limpio(a.pedido_id ?? a.pedidoId ?? a.id_pedido ?? a.idPedido ?? a.pedido);
    let id = limpio(a.order_id ?? a.orderId ?? a.orden);
    let pedido = null;
    if (!id && pedidoId) {
      id = limpio(dropiDePedido?.(pedidoId));
      if (!id) return { ok: false, detalle: `El pedido ${pedidoId} de LucidSales no tiene orden de Dropi registrada en Zunto (¿se subió a mano?). Manda el order_id de Dropi.` };
      pedido = pedidoId;
    }
    // un order_id corto (7 digitos) suele ser el id del pedido de LucidSales
    if (id && !pedido && id.length < 8) {
      const porPedido = limpio(dropiDePedido?.(id));
      if (porPedido) {
        pedido = id;
        id = porPedido;
      }
    }
    if (!id && a.id !== undefined) {
      const suelto = limpio(a.id);
      const porPedido = limpio(dropiDePedido?.(suelto));
      id = porPedido || suelto;
      if (porPedido) pedido = suelto;
    }
    if (id.length < 5) return { ok: false, detalle: "Falta el id: order_id (orden de Dropi) o pedido_id (pedido de LucidSales)" };
    const d = leer();
    const previa = d.novedades[id] ?? null;
    let det = null;
    let falla = null;
    try {
      const s = await obtenerSesion();
      if (!s?.ok || !s.token) throw new Error(s?.detalle || "No hay sesión de Dropi en el servidor");
      const j = await get(s, `/orders/myorders/v2/${id}?warranty=false`);
      det = j?.objects ?? null;
      // Dropi dice que la orden no existe o no es de esta cuenta: no se guarda
      if (j && j.isSuccess === false) {
        if (previa) marcar(id, { falla: `Dropi: ${j.message || "no encontró la orden"}`, reintentoDetalle: new Date(ahora()).toISOString() });
        return { ok: false, id, detalle: `Dropi: ${j.message || "no encontró la orden"} (¿es el id de Dropi? si es el del pedido de LucidSales mándalo como pedido_id)` };
      }
      if (!det) falla = "Dropi no devolvió la orden";
    } catch (e) {
      falla = e?.message ?? String(e);
    }
    let nov = det ? ultimaNovedad(det) : null;
    if (!nov) {
      const texto = String(a.novedad ?? a.novelty ?? a.descripcion ?? a.texto ?? "").trim();
      nov = {
        idNovedad: a.id_novedad ?? a.idNovedad ?? previa?.idNovedad ?? `aviso-${Date.now()}`,
        texto: texto || previa?.novedad || "(sin texto)",
        aclaracion: String(a.aclaracion ?? a.comentario ?? "").trim(),
        desde: a.fecha ?? a.created_at ?? previa?.desde ?? new Date().toISOString(),
        solucionada: false,
        opciones: previa?.opciones ?? [],
      };
    }
    const fila = armarFila(id, { ...a, ...(det ?? {}) }, nov, previa, "aviso");
    if (pedido) fila.pedidoLucid = pedido;
    fila.pendienteDetalle = det ? false : true;
    fila.reintentoDetalle = new Date(ahora()).toISOString();
    if (falla) fila.falla = falla;
    else delete fila.falla;
    // la misma novedad que llego sin detalle (id "aviso-...") y ahora se
    // completo: no es nueva (no se le vuelve a escribir al cliente)
    const completada = previa && String(previa.idNovedad ?? "").startsWith("aviso-") && det && previa.estado !== "cerrada";
    const nueva = !completada && (!previa || previa.idNovedad !== fila.idNovedad || previa.estado === "cerrada");
    if (nueva) delete fila.aviso;
    if (completada && !previa.aviso?.ok) fila.avisoPendiente = true;
    d.novedades[id] = fila;
    guardar(d);
    // aviso al cliente por Lucid Bot (si esta encendido el aviso automatico);
    // sin el detalle de Dropi no hay telefono ni novedad: espera a tenerlo
    const conDatos = Boolean(det) || Boolean(fila.telefono && fila.novedad && fila.novedad !== "(sin texto)");
    if (nueva && conDatos && enviarAviso && avisoAutomatico()) {
      if (horaDeEscribir(ahora())) await avisar(id).catch(() => {});
      else marcar(id, { avisoPendiente: true });
    }
    log.log?.(`[novedades] aviso ${id}: ${fila.novedad}${falla ? ` (sin detalle: ${falla})` : ""}`);
    return { ok: true, id, ...(pedido ? { pedido } : {}), nueva, tipo: fila.tipo, completa: Boolean(det), ...(falla ? { detalle: falla } : {}) };
  }

  /** Vuelve a pedir a Dropi el detalle de una novedad que llego sin el. */
  async function releer(id) {
    const k = String(id ?? "").replace(/\D/g, "");
    const n = leer().novedades[k];
    if (!n) return { ok: false, detalle: "No está en novedades" };
    const r = await recibir({ order_id: k });
    const f = leer().novedades[k];
    return r.ok && f && !f.pendienteDetalle ? { ok: true, detalle: "Se leyó la orden en Dropi" } : { ok: false, detalle: r.detalle ?? f?.falla ?? "Dropi no devolvió la orden" };
  }

  /** Le escribe al cliente con la plantilla de novedades. -> { ok, detalle? } */
  async function avisar(id) {
    if (!enviarAviso) return { ok: false, detalle: "El aviso por Lucid Bot no está disponible" };
    const k = String(id ?? "").replace(/\D/g, "");
    const n = leer().novedades[k];
    if (!n) return { ok: false, detalle: "No está en novedades" };
    const texto = textoParaCliente(n.tipo, n.novedad);
    const r = await enviarAviso({ telefono: n.telefono, texto }).catch((e) => ({ ok: false, detalle: e?.message ?? String(e) }));
    const d = leer();
    if (d.novedades[k]) {
      const aviso = { ts: new Date(ahora()).toISOString(), ok: Boolean(r?.ok), texto, ...(r?.ok ? {} : { detalle: String(r?.detalle ?? "falló") }) };
      d.novedades[k].aviso = aviso;
      d.novedades[k].avisos = [...(d.novedades[k].avisos ?? []), aviso].slice(-10);
      if (r?.ok && d.novedades[k].estado === "nueva") d.novedades[k].estado = "avisada";
      guardar(d);
    }
    log.log?.(`[novedades] aviso a ${n.telefono} (${k}): ${r?.ok ? "enviado" : r?.detalle}`);
    return r?.ok ? { ok: true, texto } : { ok: false, detalle: r?.detalle ?? "falló" };
  }

  function marcar(id, cambios) {
    const d = leer();
    if (!d.novedades[id]) return null;
    Object.assign(d.novedades[id], cambios);
    guardar(d);
    return d.novedades[id];
  }
  const historia = (id, texto) => {
    const d = leer();
    const n = d.novedades[id];
    if (!n) return;
    n.historia = [...(n.historia ?? []), { ts: new Date(ahora()).toISOString(), texto: String(texto).slice(0, 300) }].slice(-30);
    guardar(d);
  };

  // ---- configuracion y puntos Drop ----
  const CONFIG_DEFECTO = { resolverSolo: false, recordatorios: true };
  function config(patch = null) {
    const d = leer();
    d.config = { ...CONFIG_DEFECTO, ...(d.config ?? {}) };
    if (patch && typeof patch === "object") {
      if (typeof patch.resolverSolo === "boolean") d.config.resolverSolo = patch.resolverSolo;
      if (typeof patch.recordatorios === "boolean") d.config.recordatorios = patch.recordatorios;
      guardar(d);
    }
    return { ok: true, config: d.config };
  }
  function puntos({ agregar = null, reemplazar = false, quitar = null } = {}) {
    const d = leer();
    let lista = Array.isArray(d.puntos) ? d.puntos : [];
    if (typeof agregar === "string") {
      const nuevos = leerPuntos(agregar);
      if (!nuevos.length && agregar.trim()) return { ok: false, detalle: "No se reconoció ninguna fila: usa Departamento | Municipio | Nombre | Dirección" };
      const clave = (p) => `${p.municipio}|${p.direccion}`.toLowerCase();
      lista = reemplazar ? nuevos : [...lista.filter((p) => !nuevos.some((n) => clave(n) === clave(p))), ...nuevos];
      d.puntos = lista;
      guardar(d);
    }
    if (Number.isInteger(quitar) && lista[quitar]) {
      lista.splice(quitar, 1);
      d.puntos = lista;
      guardar(d);
    }
    return { ok: true, puntos: lista };
  }

  /**
   * Manda la solucion a Dropi. tipo: fecha | direccion | corregir | punto | devolucion
   * -> { ok, detalle }
   */
  async function resolver(id, { tipo, fecha = "", direccion = "", detalle = "", quien = "", auto = false } = {}) {
    const k = String(id ?? "").replace(/\D/g, "");
    const n = leer().novedades[k];
    if (!n) return { ok: false, detalle: "No está en novedades" };
    if (n.estado === "solucionada" || n.estado === "cerrada") return { ok: false, detalle: "Ya está solucionada" };
    const op = opcionPara(tipo, n.opciones);
    let dir = direccion;
    if (tipo === "punto" && !String(dir).trim()) {
      const ps = puntosDelMunicipio(puntos().puntos, n.ciudad, n.departamento);
      if (ps.length !== 1) return { ok: false, detalle: ps.length ? `hay ${ps.length} puntos Drop en ${n.ciudad}: elige uno` : `no hay puntos Drop guardados para ${n.ciudad}` };
      dir = textoPunto(ps[0]);
    }
    const falta = faltaParaSolucion(op, { fecha, direccion: dir }, ahora());
    if (falta) return { ok: false, detalle: falta };
    const det = detalle || (auto ? "Solucionado por Zunto con lo que respondió el cliente por WhatsApp" : "");
    let r;
    try {
      r = await post("/orders/saveincidencesolution", cuerpoSolucion(k, op, { fecha, direccion: dir, detalle: det }));
    } catch (e) {
      return { ok: false, detalle: e?.message ?? String(e) };
    }
    if (r.status === 401 || r.status === 403) return { ok: false, detalle: `Dropi rechazó la sesión del servidor (HTTP ${r.status})` };
    if (!r.j?.isSuccess) return { ok: false, detalle: `Dropi no la guardó: ${r.j?.message ?? `HTTP ${r.status}`}` };
    const solucion = { ts: new Date(ahora()).toISOString(), tipo, opcion: op.descripcion, fecha: op.id_componente === 5 ? fecha : "", direccion: [4, 6].includes(op.id_componente) ? dir : "", detalle: det, quien: auto ? "Zunto (automático)" : quien };
    marcar(k, { estado: "solucionada", solucion, solucionadaEnDropi: true, propuesta: null });
    historia(k, `Solucionada en Dropi: ${op.descripcion}${solucion.fecha ? ` (${solucion.fecha})` : ""}${solucion.direccion ? ` → ${solucion.direccion}` : ""}`);
    log.log?.(`[novedades] ${k} solucionada: ${op.descripcion}`);
    return { ok: true, detalle: `Solucionada: ${op.descripcion}` };
  }

  /** Aplica la propuesta guardada (cuando no esta en "resolver solo"). */
  async function aplicarPropuesta(id, quien = "") {
    const k = String(id ?? "").replace(/\D/g, "");
    const n = leer().novedades[k];
    if (!n?.propuesta) return { ok: false, detalle: "No hay propuesta para esta novedad" };
    return resolver(k, { ...n.propuesta, quien });
  }

  /** Lleva a cabo una decision (resolver solo) o la deja como propuesta. */
  async function ejecutarDecision(k, dec, { auto }) {
    const n = leer().novedades[k];
    if (!n) return;
    if (dec.accion === "esperar") {
      if (n.estado === "respondio") marcar(k, { estado: "avisada" });
      return;
    }
    if (dec.accion === "revisar") {
      marcar(k, { estado: "revisar", revisar: dec.motivo });
      historia(k, `Para revisar: ${dec.motivo}`);
      return;
    }
    let p = { tipo: dec.tipo, fecha: dec.fecha ?? "", direccion: dec.direccion ?? "", detalle: dec.detalle ?? "" };
    if (dec.accion === "validar-direccion") {
      if (validarDireccion) {
        const v = await validarDireccion({ direccion: p.direccion, referencias: p.detalle, ciudad: n.ciudad, departamento: n.departamento }).catch(() => null);
        if (v?.veredicto !== "valida") {
          marcar(k, { estado: "revisar", revisar: `dirección nueva sin validar («${p.direccion}»): ${v?.resumen ?? "no se pudo validar"}`, propuesta: p });
          historia(k, `Dirección nueva por revisar: ${p.direccion}`);
          return;
        }
        if (v.sugerida) p.direccion = v.sugerida;
      }
      p.detalle = [p.detalle, "dirección confirmada por el cliente por WhatsApp"].filter(Boolean).join(" - ");
    }
    if (dec.accion === "punto") {
      const ps = puntosDelMunicipio(puntos().puntos, n.ciudad, n.departamento);
      if (ps.length !== 1) {
        marcar(k, { estado: "revisar", revisar: ps.length ? `quiere punto Drop y hay ${ps.length} en ${n.ciudad}: elige uno` : `quiere punto Drop y no hay puntos guardados para ${n.ciudad}` });
        historia(k, "Pide punto Drop: falta elegir el punto");
        return;
      }
      p.direccion = textoPunto(ps[0]);
    }
    if (!auto) {
      marcar(k, { estado: "propuesta", propuesta: p, revisar: null });
      historia(k, `Propuesta: ${p.tipo}${p.fecha ? ` ${p.fecha}` : ""}${p.direccion ? ` → ${p.direccion}` : ""} (${dec.motivo})`);
      return;
    }
    const r = await resolver(k, { ...p, auto: true });
    if (!r.ok) {
      marcar(k, { estado: "revisar", revisar: `no se pudo resolver solo: ${r.detalle}`, propuesta: p });
      historia(k, `No se pudo resolver solo: ${r.detalle}`);
    }
  }

  /** Lee el chat del cliente y, si respondio, decide. */
  async function revisarRespuesta(k) {
    const n = leer().novedades[k];
    if (!n || !leerChat || !preguntarIA) return;
    const chat = await leerChat({ telefono: n.telefono }).catch(() => null);
    marcar(k, { chatLeido: new Date(ahora()).toISOString() });
    if (!chat?.ok) return;
    const resp = respuestaDelCliente(chat.mensajes);
    if (!resp.mensajes.length) return;
    const textoResp = resp.mensajes.map((m) => m.texto).join("\n").slice(0, 2000);
    if (textoResp === n.respuesta?.texto) return; // ya se leyo esa respuesta
    const { min, max } = rangoFechas(ahora());
    const ia = await preguntarIA({
      sistema: PROMPT_NOVEDAD,
      usuario:
        `Hoy es ${diaColombia(ahora())} (Colombia). Novedad de la transportadora: ${n.novedad}.\n` +
        `Dirección actual del pedido: ${n.direccion || "(desconocida)"}, ${n.ciudad}.\n` +
        `Dropi solo deja reprogramar entre ${min} y ${max}.\n\nLo que respondió el cliente:\n${textoResp}\n\nDevuelve el JSON.`,
    });
    if (!ia?.ok) {
      historia(k, `La IA no pudo leer la respuesta: ${ia?.detalle ?? "?"}`);
      return;
    }
    marcar(k, { respuesta: { ts: new Date(ahora()).toISOString(), texto: textoResp, interpretacion: ia.json }, estado: "respondio" });
    historia(k, `El cliente respondió: ${String(ia.json?.resumen ?? textoResp).slice(0, 200)}`);
    await ejecutarDecision(k, decidir(ia.json, leer().novedades[k], ahora()), { auto: config().config.resolverSolo });
  }

  let trabajando = false;
  /** Vuelta periodica: avisos pendientes, respuestas, recordatorios y vencimientos. */
  async function trabajar() {
    if (trabajando) return { ok: false, detalle: "ya está trabajando" };
    trabajando = true;
    try {
      const cfg = config().config;
      const t = ahora();
      const enHora = horaDeEscribir(t);
      for (const n of Object.values(leer().novedades)) {
        if (["cerrada", "solucionada"].includes(n.estado)) continue;
        const k = n.id;
        try {
          // 0. llego sin el detalle de Dropi: se vuelve a pedir cada 30 min
          if (n.pendienteDetalle) {
            if (!n.reintentoDetalle || t - Date.parse(n.reintentoDetalle) >= 30 * 60000) await releer(k);
            continue;
          }
          // 1. aviso que llego de noche
          if (n.avisoPendiente && enHora && avisoAutomatico()) {
            marcar(k, { avisoPendiente: false });
            await avisar(k);
            continue;
          }
          const avisosOk = (n.avisos ?? []).filter((a) => a.ok);
          if (!avisosOk.length) continue;
          // 2. respuesta del cliente (cada 20 min como mucho)
          if (["avisada", "respondio"].includes(n.estado) && (!n.chatLeido || t - Date.parse(n.chatLeido) >= 20 * 60000)) {
            await revisarRespuesta(k);
          }
          const f = leer().novedades[k];
          if (!f || f.estado !== "avisada") continue;
          // 3. sin respuesta cerca del vencimiento: lo de por defecto
          const desde = msDeFechaDropi(f.desde) ?? Date.parse(f.visto);
          const quedan = desde ? HORAS_PLAZO - (t - desde) / 3600000 : null;
          if (quedan !== null && quedan <= HORAS_DEFECTO) {
            const dec = porDefecto(f, t);
            historia(k, `Sin respuesta a ${Math.max(0, Math.round(quedan))} h del vencimiento: ${dec.motivo}`);
            await ejecutarDecision(k, dec, { auto: cfg.resolverSolo });
            continue;
          }
          // 4. recordatorios: a las 4 h y a las 12 h del primer aviso
          if (cfg.recordatorios && enHora && avisoAutomatico()) {
            const primero = Date.parse(avisosOk[0].ts);
            const toca = avisosOk.length === 1 ? 4 : avisosOk.length === 2 ? 12 : null;
            if (toca && t - primero >= toca * 3600000) {
              historia(k, `Recordatorio ${avisosOk.length} (sin respuesta)`);
              await avisar(k);
            }
          }
        } catch (e) {
          log.warn?.("[novedades]", k, e?.message ?? e);
        }
      }
      return { ok: true };
    } finally {
      trabajando = false;
    }
  }

  /** Borra novedades de la lista (p. ej. avisos con un id equivocado). */
  function eliminar(ids = []) {
    const d = leer();
    let borradas = 0;
    for (const x of Array.isArray(ids) ? ids : [ids]) {
      const k = String(x ?? "").replace(/\D/g, "");
      if (k && d.novedades[k]) {
        delete d.novedades[k];
        borradas++;
      }
    }
    if (borradas) guardar(d);
    return { ok: true, borradas };
  }

  /** Marca cerrada (ya se soluciono / entrego). */
  function cerrar(id) {
    const d = leer();
    const k = String(id ?? "").replace(/\D/g, "");
    if (!d.novedades[k]) return { ok: false, detalle: "No está en novedades" };
    d.novedades[k].estado = "cerrada";
    d.novedades[k].cerrada = new Date().toISOString();
    guardar(d);
    return { ok: true };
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
        const fila = armarFila(id, { ...o, ...(det ?? {}) }, det ? ultimaNovedad(det) : null, previa);
        if (!fila) continue;
        if (!previa || previa.idNovedad !== fila.idNovedad) nuevas++;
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
    const ahoraMs = ahora();
    const filas = Object.values(d.novedades).map((n) => {
      const desde = msDeFechaDropi(n.desde) ?? (Date.parse(n.visto) || null);
      const horas = desde ? (ahoraMs - desde) / 3600000 : null;
      return { ...n, sugerida: sugerirSolucion(n.tipo, n.opciones ?? []), horas: horas === null ? null : Math.round(horas * 10) / 10, quedan: horas === null ? null : Math.round((HORAS_PLAZO - horas) * 10) / 10 };
    });
    filas.sort((a, b) => (a.estado === "cerrada") - (b.estado === "cerrada") || (a.quedan ?? 999) - (b.quedan ?? 999));
    return { ok: true, ultima: d.ultima, corriendo, filas, config: { ...CONFIG_DEFECTO, ...(d.config ?? {}) }, puntos: (d.puntos ?? []).length, rango: rangoFechas(ahora()) };
  }

  let timer = null;
  return {
    sincronizar,
    recibir,
    avisar,
    releer,
    eliminar,
    cerrar,
    lista,
    resolver,
    aplicarPropuesta,
    revisarRespuesta,
    trabajar,
    config,
    puntos,
    /** Vuelta cada 10 min: avisos, respuestas, recordatorios y vencimientos. */
    arrancar(cadaMin = 10) {
      if (timer) return;
      timer = setInterval(() => trabajar().catch((e) => log.warn?.("[novedades]", e?.message ?? e)), cadaMin * 60000);
      timer.unref?.();
    },
    detener() {
      clearInterval(timer);
      timer = null;
    },
  };
}
