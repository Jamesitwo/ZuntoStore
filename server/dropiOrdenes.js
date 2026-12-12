// Ordenes ya creadas en Dropi, por la API que usa app.dropi.co (con el token
// de la sesion del servidor):
//   GET  https://api.dropi.co/api/orders/myorders/v2/{id}   detalle
//   PUT  https://api.dropi.co/api/orders/myorders/{id}       cancelar
//        { status: "CANCELADO", reasonComment: "Otros: <motivo>" }
//        (exactamente lo que manda «Cancelar órdenes» de Mis Pedidos al
//        elegir «Otros» y escribir el motivo; visto el 11/12/2026)
// Solo se cancelan las que estan PENDIENTE: con guia generada Dropi no deja.
export const API_DROPI = "https://api.dropi.co/api";

/** Estados en los que el dropshipper puede cancelar (sin guia). */
export const CANCELABLES = new Set(["PENDIENTE", "PENDIENTE CONFIRMACION", "PENDIENTE_CONFIRMACION", "PENDIENTE DE CONFIRMACION"]);
export const esCancelable = (estado) => CANCELABLES.has(String(estado ?? "").trim().toUpperCase());

/** Telefono de 10 digitos (sin +57). */
export const tel10 = (t) => String(t ?? "").replace(/\D/g, "").slice(-10);

export function crearDropiOrdenes({ obtenerSesion, llamarEnNavegador = null, fetchImpl = (...a) => fetch(...a), base = API_DROPI, timeoutMs = 30000 } = {}) {
  // si Dropi rechaza la llamada directa del servidor (401/403) se repite desde
  // la pagina de Dropi del navegador del servidor; si ahi funciona, se sigue
  // por el navegador un rato (la llamada directa no sirve desde este servidor)
  let porNavegadorHasta = 0;

  async function llamar(sesion, ruta, opciones = {}) {
    if (llamarEnNavegador && Date.now() < porNavegadorHasta) return llamarNavegador(ruta, opciones);
    const r = await llamarDirecto(sesion, ruta, opciones);
    if (!r.auth || !llamarEnNavegador) return r;
    const n = await llamarNavegador(ruta, opciones);
    if (!n.auth && !n.error) porNavegadorHasta = Date.now() + 30 * 60000;
    return n.error ? { ...r, motivoNavegador: n.error } : n;
  }

  async function llamarNavegador(ruta, opciones) {
    const n = await llamarEnNavegador(ruta, opciones);
    if (!n || n.ok === false) return { error: n?.detalle ?? "no se pudo usar el navegador del servidor" };
    if (n.status === 401 || n.status === 403) return { auth: true, status: n.status, texto: String(n.texto ?? "").slice(0, 300) };
    let j = null;
    try {
      j = JSON.parse(n.texto);
    } catch {
      /* no es JSON */
    }
    return { status: n.status, j, texto: String(n.texto ?? "").slice(0, 300) };
  }

  async function llamarDirecto(sesion, ruta, { method = "GET", body } = {}) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetchImpl(`${base}${ruta}`, {
        method,
        signal: ctl.signal,
        headers: {
          accept: "application/json",
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          "x-authorization": `Bearer ${sesion.token}`,
          origin: "https://app.dropi.co",
          referer: "https://app.dropi.co/",
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });
      if (r.status === 401 || r.status === 403) return { auth: true, status: r.status, texto: (await r.text().catch(() => "")).slice(0, 300) };
      const texto = await r.text();
      let j = null;
      try {
        j = JSON.parse(texto);
      } catch {
        /* no es JSON */
      }
      return { status: r.status, j, texto: texto.slice(0, 300) };
    } catch (e) {
      return { error: e?.name === "AbortError" ? "Dropi tardó demasiado" : (e?.message ?? "error de red") };
    } finally {
      clearTimeout(t);
    }
  }

  async function sesionOk() {
    const s = await obtenerSesion();
    if (!s?.ok || !s.token) throw new Error(s?.detalle || "No hay sesión de Dropi en el servidor");
    return s;
  }

  /** -> { ok, orden } | { ok:false, motivo } */
  async function detalle(id, sesion = null) {
    const s = sesion ?? (await sesionOk());
    const k = String(id ?? "").replace(/\D/g, "");
    if (!k) return { ok: false, motivo: "id inválido" };
    const r = await llamar(s, `/orders/myorders/v2/${k}?warranty=false`);
    if (r.auth) return { ok: false, motivo: `Dropi rechazó la sesión (HTTP ${r.status}${r.texto ? `: ${r.texto.slice(0, 120)}` : ""})`, auth: true };
    if (r.error) return { ok: false, motivo: r.error };
    const o = r.j?.objects;
    if (!r.j?.isSuccess || !o) return { ok: false, motivo: r.j?.message || `Dropi respondió HTTP ${r.status}` };
    return {
      ok: true,
      orden: {
        id: String(o.id ?? k),
        estado: String(o.status ?? ""),
        cancelable: esCancelable(o.status),
        telefono: tel10(o.phone),
        nombre: [o.name, o.surname].filter(Boolean).join(" ").trim(),
        ciudad: o.city ?? "",
        tienda: String(o.shop?.name ?? o.shop_id ?? ""),
        transportadora: o.distribution_company?.name ?? "",
        guia: o.shipping_guide ? String(o.shipping_guide) : "",
        total: Number(o.total_order) || null,
      },
    };
  }

  /** Cancela UNA orden (pendiente). -> { ok, motivo } */
  async function cancelar(id, motivo = "Cancelada desde Zunto", sesion = null) {
    const s = sesion ?? (await sesionOk());
    const k = Number(String(id ?? "").replace(/\D/g, ""));
    if (!k) return { ok: false, motivo: "id inválido" };
    const texto = String(motivo || "Cancelada desde Zunto").replace(/\s+/g, " ").trim().slice(0, 190);
    const r = await llamar(s, `/orders/myorders/${k}`, {
      method: "PUT",
      body: { status: "CANCELADO", reasonComment: `Otros: ${texto}` },
    });
    if (r.auth) return { ok: false, motivo: `Dropi rechazó la sesión (HTTP ${r.status}${r.texto ? `: ${r.texto.slice(0, 120)}` : ""})`, auth: true };
    if (r.error) return { ok: false, motivo: r.error };
    if (r.j?.isSuccess === false) return { ok: false, motivo: r.j?.message || "Dropi no la canceló" };
    if (r.status >= 400) return { ok: false, motivo: r.j?.message || `Dropi respondió HTTP ${r.status}` };
    // se confirma leyendo la orden otra vez
    const d = await detalle(k, s);
    if (d.ok && !/CANCELAD/i.test(d.orden.estado)) {
      return { ok: false, motivo: `Dropi respondió pero la orden sigue en «${d.orden.estado}»`, respuesta: r.j?.message ?? null };
    }
    return { ok: true, motivo: r.j?.message ?? "cancelada" };
  }

  return { detalle, cancelar, sesion: sesionOk };
}
