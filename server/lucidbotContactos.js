// Notifica a Lucid Bot el resultado de cada intento de subida a Dropi.
//
// El aviso va al contacto del ADMIN (adminPhone), nunca al cliente: los datos
// del pedido y del cliente viajan solo dentro de los campos personalizados
// (set_field_value) para dar contexto al flujo que le escribe al admin.
import fs from "node:fs";
import path from "node:path";
import { ErrorApi } from "./errores.js";
import { normalizarMensajes, parsearTranscripcion } from "./conversacion.js";
import { escribirJsonSeguro, leerJsonSeguro } from "./secretos.js";

const DEFECTO = {
  activo: false,
  token: "",
  adminPhone: "",
  summaryField: "resumen_dropi",
  conversationFieldId: "",
  // flujo que guarda la conversacion al dia en ese campo: se dispara antes de
  // leerlo (asi el chat llega hasta la ultima interaccion)
  conversationFlowId: "",
  // tambien en la subida automatica (un flujo por pedido, +3 s cada uno)
  conversationFlowEnSubida: false,
  tagName: "",
  flowId: "",
  fields: [],
  // id del pedido -> campo personalizado del contacto (cuando llega un pedido)
  pedidoFieldId: "",
  pedidoValor: "id", // "id" (interno de LucidSales) o "numero" (#6106)
  pedidoActivo: false,
  // novedades de Dropi: se escribe la novedad (en palabras simples) en este
  // campo del contacto y se dispara este flujo (el de la plantilla de Meta)
  novedadFieldId: "",
  novedadFlowId: "",
  novedadAuto: false,
};

function normalizarTelefono(valor) {
  const original = String(valor ?? "").trim();
  const digitos = original.replace(/\D/g, "");
  if (!digitos) return "";
  if (original.startsWith("+")) return `+${digitos}`;
  if (digitos.startsWith("57") && digitos.length >= 12) return `+${digitos}`;
  if (digitos.length === 10) return `+57${digitos}`;
  return `+${digitos}`;
}

function textoSeguro(v, max = 500) {
  return String(v ?? "").trim().slice(0, max);
}

function idContactoDesdeEnlace(enlace) {
  const texto = textoSeguro(enlace, 2000);
  if (!texto) return "";
  try {
    const url = new URL(texto);
    return textoSeguro(url.searchParams.get("id"), 80).replace(/[^\d]/g, "");
  } catch {
    const coincidencia = texto.match(/[?&]id=([^&#]+)/i);
    if (!coincidencia) return "";
    try {
      return decodeURIComponent(coincidencia[1]).replace(/[^\d]/g, "");
    } catch {
      return "";
    }
  }
}

export function crearLucidBotContactos({ ruta, fetcher = fetch, timeoutMs = 12000, esperaFlujoMs = 3000, esperar } = {}) {
  const pausa = esperar ?? ((ms) => new Promise((ok) => setTimeout(ok, ms)));
  const archivo = ruta ?? path.join(process.cwd(), "config", "lucidbot-contactos.json");

  function leer() {
    try {
      const v = leerJsonSeguro(archivo);
      return {
        ...DEFECTO,
        ...v,
        conversationFieldId: v?.conversationFieldId ?? v?.summaryFieldId ?? "",
        fields: Array.isArray(v?.fields) ? v.fields : [],
      };
    } catch {
      return { ...DEFECTO };
    }
  }

  function guardar(c) {
    try {
      escribirJsonSeguro(archivo, c);
      return true;
    } catch (e) {
      throw new ErrorApi(500, `No se pudo guardar la configuración de Lucid Bot: ${e?.message ?? e}`);
    }
  }

  function estado() {
    const c = leer();
    const { token, ...publico } = c;
    return {
      ...publico,
      tokenConfigurado: Boolean(token),
      tokenVista: token ? `${token.slice(0, 3)}…${token.slice(-3)}` : "",
    };
  }

  function configurar(patch = {}) {
    const actual = leer();
    const siguiente = { ...actual };
    if (typeof patch.activo === "boolean") siguiente.activo = patch.activo;
    if (typeof patch.token === "string" && patch.token.trim()) siguiente.token = patch.token.trim();
    if (patch.borrarToken === true) siguiente.token = "";
    if (patch.adminPhone !== undefined) {
      const crudo = String(patch.adminPhone ?? "").trim();
      const tel = normalizarTelefono(crudo);
      if (crudo && !/^\+\d{10,15}$/.test(tel)) {
        throw new ErrorApi(400, "El teléfono del admin no es válido (usa el formato +573001234567)");
      }
      siguiente.adminPhone = tel;
    }
    if (patch.summaryField !== undefined) siguiente.summaryField = textoSeguro(patch.summaryField, 120);
    if (patch.conversationFieldId !== undefined) {
      const id = String(patch.conversationFieldId ?? "").trim();
      if (id && !/^\d+$/.test(id)) throw new ErrorApi(400, "El ID del campo con la conversación debe ser numérico");
      siguiente.conversationFieldId = id;
    }
    if (patch.conversationFlowId !== undefined) {
      const id = String(patch.conversationFlowId ?? "").trim();
      if (id && !/^\d+$/.test(id)) throw new ErrorApi(400, "El ID del flujo que actualiza la conversación debe ser numérico");
      siguiente.conversationFlowId = id;
    }
    if (typeof patch.conversationFlowEnSubida === "boolean") siguiente.conversationFlowEnSubida = patch.conversationFlowEnSubida;
    if (patch.tagName !== undefined) siguiente.tagName = textoSeguro(patch.tagName, 120);
    if (patch.flowId !== undefined) {
      const flow = String(patch.flowId ?? "").trim();
      if (flow && !/^\d+$/.test(flow)) throw new ErrorApi(400, "El ID del flujo debe ser numérico");
      siguiente.flowId = flow;
    }
    if (patch.fields !== undefined) {
      if (!Array.isArray(patch.fields) || patch.fields.length > 20) {
        throw new ErrorApi(400, "Configura como máximo 20 campos personalizados");
      }
      siguiente.fields = patch.fields
        .map((x) => ({ field_name: textoSeguro(x?.field_name, 120), value: textoSeguro(x?.value, 1000) }))
        .filter((x) => x.field_name);
    }
    if (patch.pedidoFieldId !== undefined) {
      const id = String(patch.pedidoFieldId ?? "").trim();
      if (id && !/^[\w-]{1,80}$/.test(id)) throw new ErrorApi(400, "El ID del campo para el id del pedido solo puede tener letras, números, - y _");
      siguiente.pedidoFieldId = id;
    }
    if (patch.pedidoValor !== undefined) {
      if (!["id", "numero"].includes(patch.pedidoValor)) throw new ErrorApi(400, "pedidoValor debe ser «id» o «numero»");
      siguiente.pedidoValor = patch.pedidoValor;
    }
    if (typeof patch.pedidoActivo === "boolean") siguiente.pedidoActivo = patch.pedidoActivo;
    if (patch.novedadFieldId !== undefined) {
      const id = String(patch.novedadFieldId ?? "").trim();
      if (id && !/^[\w-]{1,80}$/.test(id)) throw new ErrorApi(400, "El ID del campo de la novedad solo puede tener letras, números, - y _");
      siguiente.novedadFieldId = id;
    }
    if (patch.novedadFlowId !== undefined) {
      const id = String(patch.novedadFlowId ?? "").trim();
      if (id && !/^\d+$/.test(id)) throw new ErrorApi(400, "El ID del flujo de novedades debe ser numérico");
      siguiente.novedadFlowId = id;
    }
    if (typeof patch.novedadAuto === "boolean") siguiente.novedadAuto = patch.novedadAuto;
    if (siguiente.novedadAuto && !(siguiente.novedadFieldId && siguiente.novedadFlowId && siguiente.token)) {
      throw new ErrorApi(400, "Para avisar solo las novedades pon el ID del flujo, el del campo y el X-ACCESS-TOKEN de Lucid Bot");
    }
    if (siguiente.pedidoActivo && !siguiente.pedidoFieldId) throw new ErrorApi(400, "Indica el ID del campo personalizado donde va el id del pedido");
    if (siguiente.pedidoActivo && !siguiente.token) throw new ErrorApi(400, "Guarda el X-ACCESS-TOKEN de Lucid Bot antes de activar el envío del id del pedido");
    if (siguiente.activo && !siguiente.token) throw new ErrorApi(400, "Guarda el X-ACCESS-TOKEN antes de activar las notificaciones");
    if (siguiente.activo && !siguiente.adminPhone) throw new ErrorApi(400, "Indica el teléfono del admin que recibirá los avisos");
    if (siguiente.activo && !siguiente.summaryField) throw new ErrorApi(400, "Indica el campo personalizado donde se guardará el resumen");
    guardar(siguiente);
    return estado();
  }

  /**
   * Dispara en Lucid Bot el flujo que guarda la conversacion al dia en el
   * campo (POST /contacts/{id}/send/{flujo}) y espera a que la guarde.
   * Si falla no se frena: se lee lo que tenga el campo.
   */
  async function refrescarConversacion(c, contactId) {
    const r = await ejecutarFlujo(c, contactId, c.conversationFlowId);
    if (!r.ok) return { ok: false, detalle: r.detalle.replace("no se pudo ejecutar el flujo", "no se pudo ejecutar el flujo que actualiza el chat") };
    await pausa(esperaFlujoMs);
    return { ok: true };
  }

  /** POST /contacts/{id}/send/{flujo}: ejecuta un flujo de Lucid Bot para el contacto. */
  async function ejecutarFlujo(c, contactId, flujo) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetcher(
        `https://panel.lucidbot.co/api/contacts/${encodeURIComponent(contactId)}/send/${encodeURIComponent(flujo)}`,
        {
          method: "POST",
          signal: ctl.signal,
          headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "X-ACCESS-TOKEN": c.token },
          body: "",
        },
      );
      const body = await r.json().catch(() => null);
      if (!r.ok || body?.success === false) {
        const razon = textoSeguro(body?.message ?? body?.msg ?? body?.detail, 200);
        return { ok: false, detalle: `Lucid Bot no ejecutó el flujo ${flujo} (HTTP ${r.status}${razon ? `: ${razon}` : ""})` };
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, detalle: `no se pudo ejecutar el flujo ${flujo}: ${e?.name === "AbortError" ? "timeout" : e?.message ?? e}` };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Manda un texto al cliente del pedido por Lucid Bot
   * (POST /contacts/{id}/send/text). Lo usa la subida para pedirle que
   * corrija la direccion. Con flujoDespues, al enviarlo ejecuta ese flujo
   * para el mismo contacto (p. ej. el que apaga el bot de ventas).
   */
  async function enviarTexto({ pedido, chatUrl, texto, flujoDespues = "" } = {}) {
    const c = leer();
    if (!c.token) return { ok: false, detalle: "Falta X-ACCESS-TOKEN de Lucid Bot" };
    const t = String(texto ?? "").trim();
    if (!t) return { ok: false, detalle: "mensaje vacío" };
    const fuente = pedido && typeof pedido === "object" ? pedido : {};
    const phone = normalizarTelefono(fuente.Movil ?? fuente.phone ?? fuente.telefono);
    const contactId =
      idContactoDesdeEnlace(chatUrl ?? fuente.chatUrl ?? fuente.chat_url ?? fuente.inboxUrl ?? fuente.linkChat) || phone.replace(/\D/g, "");
    if (!contactId) return { ok: false, detalle: "No se pudo identificar el contacto desde el enlace del chat ni el teléfono" };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetcher(`https://panel.lucidbot.co/api/contacts/${encodeURIComponent(contactId)}/send/text`, {
        method: "POST",
        signal: ctl.signal,
        headers: { accept: "application/json", "content-type": "application/json", "X-ACCESS-TOKEN": c.token },
        body: JSON.stringify({ text: t.slice(0, 4000) }),
      });
      const body = await r.json().catch(() => null);
      if (!r.ok || body?.success === false || body?.isSuccess === false) {
        const razon = textoSeguro(body?.message ?? body?.msg ?? body?.detail, 200);
        return { ok: false, detalle: `Lucid Bot no envió el mensaje (HTTP ${r.status}${razon ? `: ${razon}` : ""})` };
      }
      const flujo = String(flujoDespues ?? "").trim();
      if (!flujo) return { ok: true, contactId };
      clearTimeout(timer);
      return { ok: true, contactId, flujo: await ejecutarFlujo(c, contactId, flujo) };
    } catch (e) {
      return { ok: false, detalle: `no se pudo enviar el mensaje: ${e?.name === "AbortError" ? "timeout" : e?.message ?? e}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async function obtenerConversacion({ pedido, chatUrl, origen = "panel" } = {}) {
    const c = leer();
    if (!c.conversationFieldId) return { ok: false, configurado: false, detalle: "No hay un ID configurado para el campo de conversación" };
    if (!c.token) return { ok: false, configurado: true, detalle: "Falta X-ACCESS-TOKEN de Lucid Bot" };
    const fuente = pedido && typeof pedido === "object" ? pedido : {};
    const phone = normalizarTelefono(fuente.Movil ?? fuente.phone ?? fuente.telefono);
    const contactId = idContactoDesdeEnlace(
      chatUrl ?? fuente.chatUrl ?? fuente.chat_url ?? fuente.inboxUrl ?? fuente.linkChat,
    ) || phone.replace(/\D/g, "");
    if (!contactId) return { ok: false, configurado: true, detalle: "No se pudo identificar el contacto desde el enlace del chat ni el teléfono" };

    // primero el flujo que deja el campo al dia (si esta configurado)
    let aviso = null;
    if (c.conversationFlowId && (origen !== "subida" || c.conversationFlowEnSubida)) {
      const rf = await refrescarConversacion(c, contactId);
      if (!rf.ok) aviso = rf.detalle;
    }

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const response = await fetcher(
        `https://panel.lucidbot.co/api/contacts/${encodeURIComponent(contactId)}/custom_fields/${encodeURIComponent(c.conversationFieldId)}`,
        { method: "GET", signal: ctl.signal, headers: { accept: "application/json", "X-ACCESS-TOKEN": c.token } },
      );
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.success === false || body?.isSuccess === false) {
        const reason = textoSeguro(body?.message ?? body?.msg ?? body?.detail, 300);
        return { ok: false, configurado: true, detalle: `Lucid Bot respondió HTTP ${response.status}${reason ? `: ${reason}` : ""}` };
      }

      const campos = [body, body?.data, body?.custom_field, body?.data?.custom_field];
      let valor = campos.map((x) => x?.value).find((x) => x !== undefined && x !== null);
      if (valor === undefined) {
        const listas = [body?.custom_fields, body?.data?.custom_fields, body?.data];
        for (const lista of listas) {
          if (!Array.isArray(lista)) continue;
          const campo = lista.find((x) => String(x?.id) === String(c.conversationFieldId));
          if (campo?.value !== undefined) { valor = campo.value; break; }
        }
      }
      let mensajes = [];
      if (Array.isArray(valor)) mensajes = normalizarMensajes(valor);
      else if (valor && typeof valor === "object") {
        mensajes = normalizarMensajes(valor.mensajes ?? valor.messages ?? valor.conversation ?? []);
      } else if (typeof valor === "string" && valor.trim()) {
        let decodificado = valor;
        try { decodificado = JSON.parse(valor); } catch { /* texto transcrito */ }
        if (Array.isArray(decodificado)) mensajes = normalizarMensajes(decodificado);
        else if (decodificado && typeof decodificado === "object") {
          mensajes = normalizarMensajes(decodificado.mensajes ?? decodificado.messages ?? decodificado.conversation ?? []);
        } else {
          mensajes = normalizarMensajes(parsearTranscripcion(valor));
          if (!mensajes.length) {
            const lineaConEmisor = /^(Usuario|Cliente|Bot|Agente|Asesor)(?:\s*\([^)]*\))?\s*:\s*(.*)$/i;
            const parseados = [];
            let actual = null;
            for (const linea of valor.split(/\r?\n/)) {
              const marca = linea.match(lineaConEmisor);
              if (marca) {
                actual = { de: marca[1].toLowerCase() === "bot" ? "bot" : /agente|asesor/i.test(marca[1]) ? "asesor" : "cliente", texto: marca[2].trim() };
                parseados.push(actual);
              } else if (actual && linea.trim()) {
                actual.texto += `\n${linea.trim()}`;
              }
            }
            mensajes = normalizarMensajes(parseados);
          }
        }
      }
      if (!mensajes.length) {
        // decir QUE llego, para poder corregir el formato o el campo
        let que;
        if (valor == null && body && typeof body === "object" && "value" in body && body.value == null) {
          que = `el campo ${c.conversationFieldId}${body.name ? ` («${body.name}»)` : ""} está vacío (null) para este contacto: el bot no ha guardado ahí la conversación`;
        } else if (valor === undefined || valor === null) {
          const claves = body && typeof body === "object" ? Object.keys(body).slice(0, 8).join(", ") : typeof body;
          que = `la respuesta no trae el valor del campo ${c.conversationFieldId} (claves recibidas: ${claves || "ninguna"})`;
        } else if (typeof valor === "string" && !valor.trim()) {
          que = `el campo ${c.conversationFieldId} está vacío para este contacto`;
        } else if (typeof valor === "string") {
          que = `el campo trae texto (${valor.length} caracteres) sin formato de chat reconocible; empieza: "${valor.trim().slice(0, 60)}"`;
        } else {
          que = `el campo trae un ${Array.isArray(valor) ? "arreglo" : "objeto"} sin mensajes reconocibles` +
            (Array.isArray(valor) ? ` (${valor.length} elementos)` : ` (claves: ${Object.keys(valor).slice(0, 8).join(", ")})`);
        }
        return { ok: false, configurado: true, contactId, detalle: `Conversación no legible del contacto ${contactId}: ${que}` };
      }
      return { ok: true, configurado: true, contactId, mensajes, total: mensajes.length, ...(aviso ? { aviso } : {}) };
    } catch (e) {
      return { ok: false, configurado: true, detalle: e?.name === "AbortError" ? "Lucid Bot no respondió antes del timeout" : `No se pudo traer la conversación: ${e?.message ?? e}` };
    } finally {
      clearTimeout(timer);
    }
  }

  async function notificar({ pedido, resultado, detalle, idDropi, motivos, via = "Dropi" } = {}) {
    const c = leer();
    if (!c.activo || !c.token) return { ok: false, omitido: true, detalle: "Notificaciones de Lucid Bot desactivadas o sin token" };

    // destinatario: el admin. El cliente solo aparece en los valores.
    const adminPhone = normalizarTelefono(c.adminPhone);
    if (!adminPhone) return { ok: false, omitido: true, detalle: "Falta el teléfono del admin para enviar el aviso" };

    const fuente = pedido && typeof pedido === "object" ? pedido : {};
    const phone = normalizarTelefono(fuente.Movil ?? fuente.phone ?? fuente.telefono);
    const firstName = textoSeguro(fuente.Nombre ?? fuente.first_name, 120);
    const lastName = textoSeguro(fuente.Apellido ?? fuente.last_name, 120);
    const email = textoSeguro(fuente.Correo ?? fuente.email, 200);
    const idPedido = textoSeguro(fuente.idPedido ?? fuente.id, 80);

    const estado = textoSeguro(resultado || "fallido", 80);
    const resumen = [
      `${via}: ${estado.toUpperCase()}`,
      idPedido ? `Pedido #${idPedido}` : "",
      idDropi ? `ID Dropi #${idDropi}` : "",
      firstName || lastName ? `Cliente: ${[firstName, lastName].filter(Boolean).join(" ")}` : "",
      phone ? `Tel. cliente: ${phone}` : "",
      detalle ? `Detalle: ${textoSeguro(detalle, 900)}` : "",
      Array.isArray(motivos) && motivos.length ? `Motivos: ${motivos.map((m) => typeof m === "string" ? m : `${m?.campo ?? ""}: ${m?.detalle ?? ""}`).join("; ").slice(0, 900)}` : "",
    ].filter(Boolean).join(" · ").slice(0, 1800);

    const sustituir = (v) => textoSeguro(v, 1000)
      .replaceAll("{{resumen}}", resumen)
      .replaceAll("{{resultado}}", estado)
      .replaceAll("{{pedido}}", idPedido)
      .replaceAll("{{idDropi}}", String(idDropi ?? ""))
      .replaceAll("{{phone}}", phone)
      .replaceAll("{{first_name}}", firstName)
      .replaceAll("{{last_name}}", lastName)
      .replaceAll("{{email}}", email)
      .replaceAll("{{cliente}}", [firstName, lastName].filter(Boolean).join(" "));

    const actions = [];
    if (c.summaryField) actions.push({ action: "set_field_value", field_name: c.summaryField, value: resumen });
    for (const f of c.fields) {
      if (f?.field_name) actions.push({ action: "set_field_value", field_name: f.field_name, value: sustituir(f.value) });
    }
    if (c.tagName) actions.push({ action: "add_tag", tag_name: c.tagName });
    if (c.flowId) actions.push({ action: "send_flow", flow_id: Number(c.flowId) });

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const response = await fetcher("https://panel.lucidbot.co/api/contacts", {
        method: "POST",
        signal: ctl.signal,
        headers: { "content-type": "application/json", "X-ACCESS-TOKEN": c.token },
        // solo el telefono del admin: mandar nombre o correo del cliente aqui
        // sobrescribiria los datos del contacto del admin en Lucid Bot
        body: JSON.stringify({ phone: adminPhone, actions }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.success === false || body?.isSuccess === false) {
        const reason = textoSeguro(body?.message ?? body?.msg ?? body?.detail, 300);
        return { ok: false, detalle: `Lucid Bot respondió HTTP ${response.status}${reason ? `: ${reason}` : ""}` };
      }
      return { ok: true, detalle: "Aviso enviado al admin por Lucid Bot", respuesta: body };
    } catch (e) {
      return { ok: false, detalle: e?.name === "AbortError" ? "Lucid Bot no respondió antes del timeout" : `No se pudo contactar Lucid Bot: ${e?.message ?? e}` };
    } finally {
      clearTimeout(timer);
    }
  }

  /** ¿Esta encendido el envio del id del pedido a Lucid Bot? */
  function pedidoActivo() {
    const c = leer();
    return Boolean(c.pedidoActivo && c.pedidoFieldId && c.token);
  }

  /**
   * Guarda el id del pedido en el campo personalizado del contacto del cliente:
   * POST /api/contacts/{contact_id}/custom_fields/{custom_field_id} (value).
   * El contacto es el telefono del pedido sin "+" (igual que el inbox).
   */
  async function guardarIdPedido(pedido = {}, { forzar = false, fieldId = null, valorTipo = null } = {}) {
    const guardada = leer();
    // la prueba del panel puede mandar lo que esta escrito (aun sin guardar)
    const idCampo = String(fieldId ?? "").trim();
    if (idCampo && !/^[\w-]{1,80}$/.test(idCampo)) {
      return { ok: false, detalle: "El ID del campo solo puede tener letras, números, - y _" };
    }
    const c = {
      ...guardada,
      ...(idCampo ? { pedidoFieldId: idCampo } : {}),
      ...(valorTipo === "id" || valorTipo === "numero" ? { pedidoValor: valorTipo } : {}),
    };
    if (!c.token) return { ok: false, omitido: true, detalle: "Falta X-ACCESS-TOKEN de Lucid Bot" };
    if (!c.pedidoFieldId) return { ok: false, omitido: true, detalle: "No hay ID de campo para el id del pedido" };
    if (!c.pedidoActivo && !forzar) return { ok: false, omitido: true, detalle: "Envío del id del pedido apagado" };
    const contactId =
      idContactoDesdeEnlace(pedido.chatUrl ?? pedido.linkChat ?? pedido.inboxUrl) ||
      normalizarTelefono(pedido.Movil ?? pedido.telefono ?? pedido.phone).replace(/\D/g, "");
    if (!contactId) return { ok: false, detalle: "El pedido no tiene teléfono: no se sabe qué contacto es" };
    const valor = String(c.pedidoValor === "numero" ? (pedido.idPedido ?? pedido.id ?? "") : (pedido.id ?? pedido.idPedido ?? ""));
    if (!valor) return { ok: false, detalle: "El pedido no tiene id" };

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const response = await fetcher(
        `https://panel.lucidbot.co/api/contacts/${encodeURIComponent(contactId)}/custom_fields/${encodeURIComponent(c.pedidoFieldId)}`,
        {
          method: "POST",
          signal: ctl.signal,
          headers: {
            accept: "application/json",
            "content-type": "application/x-www-form-urlencoded",
            "X-ACCESS-TOKEN": c.token,
          },
          body: new URLSearchParams({ value: valor }).toString(),
        },
      );
      const body = await response.json().catch(() => null);
      if (!response.ok || body?.success === false || body?.isSuccess === false) {
        const reason = textoSeguro(body?.message ?? body?.msg ?? body?.detail, 300);
        return { ok: false, contactId, detalle: `Lucid Bot respondió HTTP ${response.status}${reason ? `: ${reason}` : ""}` };
      }
      return { ok: true, contactId, valor, detalle: `Id ${valor} guardado en el contacto ${contactId}` };
    } catch (e) {
      return { ok: false, contactId, detalle: e?.name === "AbortError" ? "Lucid Bot no respondió antes del timeout" : `No se pudo contactar Lucid Bot: ${e?.message ?? e}` };
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Avisa al cliente de una novedad: escribe el texto en el campo
   * (POST /contacts/{id}/custom_fields/{campo}) y ejecuta el flujo de la
   * plantilla (POST /contacts/{id}/send/{flujo}). El contacto es el telefono.
   */
  async function enviarNovedad({ telefono, texto } = {}) {
    const c = leer();
    if (!c.token) return { ok: false, detalle: "Falta X-ACCESS-TOKEN de Lucid Bot" };
    if (!c.novedadFieldId || !c.novedadFlowId) return { ok: false, detalle: "Falta el ID del flujo o del campo de novedades (Novedades → Aviso al cliente)" };
    const contactId = normalizarTelefono(telefono).replace(/\D/g, "");
    if (!contactId) return { ok: false, detalle: "La orden no tiene teléfono" };
    const t = textoSeguro(texto, 900);
    if (!t) return { ok: false, detalle: "texto vacío" };
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetcher(
        `https://panel.lucidbot.co/api/contacts/${encodeURIComponent(contactId)}/custom_fields/${encodeURIComponent(c.novedadFieldId)}`,
        {
          method: "POST",
          signal: ctl.signal,
          headers: { accept: "application/json", "content-type": "application/x-www-form-urlencoded", "X-ACCESS-TOKEN": c.token },
          body: new URLSearchParams({ value: t }).toString(),
        },
      );
      const body = await r.json().catch(() => null);
      if (!r.ok || body?.success === false || body?.isSuccess === false) {
        const razon = textoSeguro(body?.message ?? body?.msg ?? body?.detail, 200);
        return { ok: false, contactId, detalle: `Lucid Bot no guardó la novedad en el campo (HTTP ${r.status}${razon ? `: ${razon}` : ""})` };
      }
    } catch (e) {
      return { ok: false, contactId, detalle: `no se pudo guardar la novedad: ${e?.name === "AbortError" ? "timeout" : e?.message ?? e}` };
    } finally {
      clearTimeout(timer);
    }
    const f = await ejecutarFlujo(c, contactId, c.novedadFlowId);
    return f.ok ? { ok: true, contactId } : { ok: false, contactId, detalle: f.detalle };
  }
  const novedadAuto = () => {
    const c = leer();
    return Boolean(c.novedadAuto && c.novedadFieldId && c.novedadFlowId && c.token);
  };

  // token de la cuenta (solo para otros modulos del servidor; no sale por la API)
  const tokenCuenta = () => leer().token;
  return { estado, configurar, notificar, obtenerConversacion, enviarTexto, pedidoActivo, guardarIdPedido, tokenCuenta, enviarNovedad, novedadAuto };
}
