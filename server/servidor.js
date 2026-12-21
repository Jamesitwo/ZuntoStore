// Servidor HTTP del backend propio (sin dependencias: solo node:http).
//
//   GET    /api/salud                       -> estado del servicio (publico)
//   GET    /api/historial?limite=50         -> ultimos cambios (x-api-key)
//   POST   /api/pedidos/:id/estado          -> cambiar estado (x-api-key)
//   POST   /api/pedidos/:id/conversacion    -> guardar el chat del pedido (x-api-key)
//   GET    /api/pedidos/:id/conversacion    -> leer el chat del pedido (x-api-key)
//   POST   /api/pedidos/:id/validar         -> agente: valida y dice subir/frenar (x-api-key)
//   POST   /api/pedidos/:id/subir           -> valida y sube a Dropi con seguro
//                                              (body.via:"navegador" = por la UI)
//   GET    /api/subida                       -> estado de la subida automatica
//   PUT    /api/subida/config                -> encender/apagar/configurar
//   POST   /api/subida/probar                -> ejecuta una vuelta ahora mismo
//   GET    /api/interrapidisimo/oficina     -> oficina por municipio (publico)
//   GET    /api/interrapidisimo/oficinas    -> TODAS las oficinas del municipio (publico)
//   GET    /api/interrapidisimo/municipios  -> buscar municipios de Inter (publico)
//   GET    /api/asignacion?idEmpresa=       -> horarios + asignaciones (x-api-key)
//   PUT    /api/asignacion/horario          -> guardar/borrar el horario de un usuario
//   PUT    /api/asignacion/config           -> encender/apagar el reparto automatico
//   POST   /api/asignacion/probar           -> ejecuta una vuelta ahora mismo
//   GET    /api/credenciales                -> si hay credenciales (correo enmascarado)
//   PUT    /api/credenciales                -> guarda email/clave sin reiniciar
//   DELETE /api/credenciales                -> las borra
//   POST   /api/asignacion/repartir         -> repartir pedidos equitativamente
//   DELETE /api/asignacion/pedido/:id       -> desasignar un pedido
//   POST   /api/asignacion/limpiar          -> borrar asignaciones de una tienda
//   GET    /api/anuncios?dias=7|15|30       -> rentabilidad de campanas Meta (x-api-key)
//   POST   /api/anuncios/actualizar         -> baja datos frescos de Meta (forzar)
//   POST   /api/anuncios/ganancia           -> {nombre, ganancia} recalcula todo
//   GET    /api/anuncios/plan               -> seguimiento de las acciones marcadas
//   POST   /api/anuncios/plan               -> {id, hecho?, nota?}
//   GET    /api/anuncios/csv?dias=&vista=   -> descarga CSV (campanas|alertas|productos)
//   GET    /api/anuncios/ganancias          -> ajustes, progreso y ultimo traido
//   POST   /api/anuncios/ganancias          -> {dias?, forzar?, esperar?} trae las
//                                              ganancias reales de los pedidos
//   POST   /api/anuncios/ganancias/ajustes  -> {auto?, minPedidos?, tienda?, dias?,
//                                              incluirEstados?}
//   GET    /api/anuncios/cuenta             -> estado de la cuenta Meta del usuario
//   POST   /api/anuncios/conectar           -> {token} valida el token y lista /me/adaccounts
//   POST   /api/anuncios/cuentas            -> {cuentas[], trm?} que cuentas entran al analisis
//   POST   /api/anuncios/desconectar        -> {borrar?} quita el token (y sus datos)
//
// Cuerpo del cambio: { "estado": 2, "motivo": "opcional" }
// Cuerpo del reparto: { usuarios:[{usuario,nombre}], pedidos:[id...],
//                       modo:"todos"|"horario", idEmpresa, reasignar, ahora }
// Cuerpo de config:   { automatico, cadaSegundos, modo, tiendas[], estados[] }
import http from "node:http";
import crypto from "node:crypto";
import { ErrorApi } from "./errores.js";
import { cambiarEstado, construirBody, mensajeDeError, ESTADOS_PEDIDO } from "./estado.js";
import { crearValidadorDireccion } from "./validadorDireccion.js";
import { crearClienteInter, normalizar } from "./interrapidisimo.js";
import { crearLucidDeSesion } from "./lucidsales.js";
import { crearAsignacion } from "./asignacion.js";
import { crearCredenciales } from "./credenciales.js";
import { crearConversaciones } from "./conversacion.js";
import { crearExtractorLLM, probarLLM } from "./llm.js";
import { crearConfigLLM } from "./llmConfig.js";
import { ejecutarAgente, resumenDePedido, textoVariantes } from "./agente.js";
import { crearClienteDropi, armarPedidoDropi } from "./dropi.js";
import { crearDropiNavegador, DIRECCION_OFICINA_INTER } from "./dropiNavegador.js";
import { crearZip } from "./zip.js";
import { slugDropi } from "./dropiNavegador.js";
import { completarNombres, crearSubidaAutomatica, otrosPedidosDelCliente, resumirAnalisis, revisarDuplicados, variantesParaDropi } from "./subidaAutomatica.js";
import { faltantesDeConfig } from "./config.js";
import { crearEstadosEnvio } from "./estadosEnvio.js";
import { crearPedidosPorEnvio } from "./pedidosPorEnvio.js";
import { crearApiKeys } from "./apiKeys.js";
import { cifradoActivo } from "./secretos.js";
import { crearVerificadorSesion, tienePermiso, tieneTienda } from "./sesionPanel.js";
import { direccionConReferencias, recogeEnOficina, validarDireccion } from "./direccionColombia.js";

const LIMITE_CUERPO = 256 * 1024; // 256 KB
const VERSION = "1.0.0";

function leerCuerpo(req, limite = LIMITE_CUERPO) {
  return new Promise((resolve, reject) => {
    let total = 0;
    const trozos = [];
    let excedido = false;
    req.on("data", (c) => {
      if (excedido) return; // se descarta el resto sin cortar la conexion
      total += c.length;
      if (total > limite) {
        // no se destruye la conexion: asi el navegador recibe el 413 con su
        // mensaje en vez de un "no se pudo conectar"
        excedido = true;
        trozos.length = 0;
        return;
      }
      trozos.push(c);
    });
    req.on("end", () => {
      if (excedido) {
        reject(new ErrorApi(413, `El cuerpo de la peticion es demasiado grande (maximo ${Math.round(limite / 1024)} KB)`));
        return;
      }
      const texto = Buffer.concat(trozos).toString("utf8");
      if (!texto) return resolve({});
      try {
        resolve(JSON.parse(texto));
      } catch {
        reject(new ErrorApi(400, "El cuerpo no es JSON valido"));
      }
    });
    req.on("error", reject);
  });
}

export function crearManejador({
  config,
  cliente,
  historial,
  inter,
  asignacion,
  reparto,
  credenciales,
  llmConfig,
  validadorDireccion,
  anuncios,
  conversacion,
  dropiCliente,
  dropiNavegador,
  subidaAuto,
  lucidBotContactos,
  resolverProductoDropi,
  productosDropi = null,
  verificarSesion,
  panel = null,
  estadosEnvio = null,
  apiKeys = null,
  pedidosLucidBot = null,
  registroIntentos = null,
  // tiendas de LucidSales de ESTA cuenta (con varias cuentas): nadie entra
  // a esta cuenta con una tienda que no es suya
  tiendasCuenta = null,
  auditoria = null,
  // entregas programadas (pedidos para una fecha futura)
  programados = null,
  // etiquetas de pedidos (crearEtiquetas)
  etiquetas = null,
  // foto diaria del catalogo de Dropi (crearCatalogoDropi)
  catalogo = null,
  // cambios de precio en Dropi de los productos que vendemos (crearAlertasPrecio)
  alertasPrecio = null,
  novedades = null,
  stockProductos = null,
  // segunda tienda en otro Lucid Bot (crearBotsTienda)
  botsTienda = null,
  // archivos publicos subidos desde el panel (crearArchivosPublicos)
  archivos = null,
  // creador de campanas IA (crearCreadorCampanas), comun a todas las cuentas
  creador = null,
}) {
  // clave de integraciones: la de la variable API_KEY y/o la generada en el panel
  const claves = apiKeys ?? crearApiKeys({ claveEnv: config.API_KEY });
  // estado del envio que manda Lucid Bot (sin instancia: solo memoria)
  const envios = estadosEnvio ?? crearEstadosEnvio({ ruta: null });
  const buscadorEnvios = crearPedidosPorEnvio({ envios });
  // acceso del panel: sesion real de LucidSales (x-token + x-tienda)
  const sesiones = verificarSesion ?? crearVerificadorSesion({ base: config.LUCID_BASE });
  const interCliente = inter ?? crearClienteInter(config);
  const asig =
    asignacion ?? crearAsignacion(config.ASIGNACION ?? "./asignacion.json", { zona: config.TZ_ASIGNACION });
  // sin instancia (pruebas aisladas): solo memoria, no toca disco
  const cred = credenciales ?? crearCredenciales({ ruta: null, config });
  const llmCfg = llmConfig ?? crearConfigLLM({ ruta: null, config });

  // conversacion del pedido (chat) + extractor LLM que la lee
  const conv = conversacion ?? crearConversaciones(config.CONVERSACION ?? "./conversacion.jsonl");
  const extraer = crearExtractorLLM(config);
  // Dropi: subida de pedidos con el seguro antidevoluciones
  const dropi = dropiCliente ?? crearClienteDropi(config);
  // ...y por navegador, que es la via que funciona (la API no acepta externos)
  const dropiNav = dropiNavegador ?? crearDropiNavegador(config);
  // subida automatica: revisa pedidos nuevos y los sube solo si todo calza
  // validador de direcciones propio (formato + Google Maps)
  const validador = validadorDireccion ?? crearValidadorDireccion({ ruta: null, config });
  const subida =
    subidaAuto ??
    crearSubidaAutomatica({
      cliente,
      conversacion: conv,
      extraer,
      dropiNav,
      asignacion: asig,
      config,
      lucidBotContactos,
      ruta: config.SUBIDA_AUTO,
      validadorDireccion: validador,
      buscarOficinasInter: ({ ciudad, departamento }) =>
        interCliente.oficinasCompletas?.({ municipio: ciudad, departamento }) ?? { oficinas: [] },
    });
  const CORS = {
    "Access-Control-Allow-Origin": config.CORS_ORIGIN,
    "Access-Control-Allow-Headers": "content-type, x-api-key, x-token, x-origen, x-usuario, x-tienda",
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
  const SEGURIDAD = {
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    "Cache-Control": "no-store",
  };

  function json(res, status, datos) {
    // quien cambio que (sin valores): registro de cambios de la cuenta
    const aud = res.__auditoria;
    if (aud && auditoria) {
      delete res.__auditoria;
      try {
        auditoria.anotar({ ...aud, estado: status });
      } catch {
        /* no frena la respuesta */
      }
    }
    // subida manual: el resultado queda en el historial de intentos del pedido
    const intento = res.__intento;
    if (intento && registroIntentos) {
      delete res.__intento;
      try {
        const motivos = Array.isArray(datos?.motivos)
          ? datos.motivos.map((m) => (m?.campo ? `${m.campo}: ${m.detalle ?? ""}` : String(m?.detalle ?? m))).join("; ")
          : "";
        const accion = datos?.subido
          ? "subido"
          : status === 202
            ? "resultado-incierto"
            : datos?.requiereLogin
              ? "requiere-login"
              : datos?.requiereCaptcha
                ? "requiere-captcha"
                : datos?.ok && intento.dryRun
                  ? "preparado"
                  : status === 409
                    ? "frenado"
                    : "error";
        if (!datos?.ocupado) {
          registroIntentos.registrar({
            ...intento,
            accion,
            ...(datos?.idDropi ? { dropi: { ...(intento.dropi ?? {}), id: datos.idDropi } } : {}),
            detalle: String(datos?.detalle || motivos || datos?.msg || datos?.motivo || "").slice(0, 1600),
          });
        }
      } catch (e) {
        console.warn("[intentos] no se pudo guardar el intento manual:", e?.message ?? e);
      }
    }
    const contexto = res.__notificacionLucidBot;
    if (contexto && lucidBotContactos?.notificar) {
      delete res.__notificacionLucidBot;
      // La notificación no puede impedir ni cambiar el resultado de Dropi.
      void (async () => {
        let pedido = contexto.pedido ?? null;
        if (!pedido) {
          try { pedido = await cliente.obtenerPedido(contexto.id, contexto.tienda); } catch { /* se envía sin datos si upstream falla */ }
        }
        const resultado = datos?.resultadoIncierto
          ? "incierto"
          : datos?.subido === true
            ? "exitoso"
            : datos?.dryRun || datos?.subido === false && datos?.preparado
              ? "preparado"
              : status >= 400 || datos?.ok === false
                ? "fallido"
                : null;
        if (!resultado || resultado === "preparado") return escribirJson(res, status, datos);
        const aviso = await lucidBotContactos.notificar({
          pedido,
          resultado,
          detalle: datos?.avisoEstado || datos?.detalle || datos?.msg || datos?.motivos?.map((m) => m?.detalle ?? m).join("; ") || "",
          idDropi: datos?.idDropi,
          motivos: datos?.motivos,
          via: contexto.via ?? "Dropi",
        });
        return escribirJson(res, status, {
          ...datos,
          notificacionLucidBot: aviso,
        });
      })().catch((e) => {
        escribirJson(res, status, { ...datos, notificacionLucidBot: { ok: false, detalle: e?.message ?? String(e) } });
      });
      return;
    }
    return escribirJson(res, status, datos);
  }

  function escribirJson(res, status, datos) {
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      ...SEGURIDAD,
      ...CORS,
    });
    res.end(JSON.stringify(datos));
  }

  async function conversacionActual(id, pedido = null, tienda) {
    const guardada = conv.porPedido(id);
    const fuente = pedido ?? await cliente.obtenerPedido(id, tienda);
    if (lucidBotContactos?.obtenerConversacion) {
      const actual = await lucidBotContactos.obtenerConversacion({
        pedido: fuente,
        chatUrl: guardada?.meta?.chatUrl ?? guardada?.meta?.chat_url ?? guardada?.meta?.inboxUrl ?? "",
      });
      if (actual.configurado) return actual;
    }
    return guardada
      ? { ok: true, contactId: null, mensajes: guardada.mensajes ?? [], total: guardada.mensajes?.length ?? 0, fuente: "local" }
      : { ok: false, configurado: false, mensajes: [], total: 0, detalle: "No hay conversación disponible" };
  }

  /** Descarga de archivo (CSV con BOM, se abre directo en Excel). */
  function descarga(res, nombre, contenido) {
    res.writeHead(200, {
      "content-type": "text/csv; charset=utf-8",
      ...SEGURIDAD,
      "content-disposition": `attachment; filename="${nombre}"`,
      ...CORS,
    });
    res.end(contenido);
  }

  /** Tienda activa del panel (x-tienda): con ella se consultan sus pedidos. */
  function tiendaDe(req) {
    // panel: la tienda VERIFICADA con LucidSales; integracion interna: cabecera
    if (req.__acceso && !req.__acceso.interna) return req.__acceso.tienda;
    const t = String(req.headers["x-tienda"] ?? "").trim();
    return /^\d{1,12}$/.test(t) ? t : undefined;
  }

  // tienda de cada pedido que se sube a mano (para la etiqueta del motivo)
  const tiendaDePedidoSubido = new Map();
  function registrarConTienda(id, accion, detalle, extra = {}) {
    return subida.registrarResultado?.(id, accion, detalle, { tienda: tiendaDePedidoSubido.get(String(id)) ?? null, ...extra });
  }

  /** Quien hace la peticion: el email del panel (x-usuario). */
  function usuarioDe(req) {
    // panel: el usuario VERIFICADO (no se cree a la cabecera)
    if (req.__acceso && !req.__acceso.interna) {
      const u = req.__acceso.usuario;
      const id = u?.id;
      // nunca "[object Object]": si no hay email ni id simple, no hay usuario
      const idSimple = typeof id === "string" || typeof id === "number" ? String(id) : null;
      return u?.email ?? (idSimple ? `id:${idSimple}` : null);
    }
    const u = req.headers["x-usuario"];
    const v = typeof u === "string" ? u.trim() : "";
    return v ? v.slice(0, 120) : null;
  }

  /**
   * Espacio de trabajo de anuncios del usuario que pide: cada usuario del
   * panel tiene el suyo (si no conecto su cuenta, no ve datos de nadie). Va
   * con SU tienda activa y SU sesion de LucidSales para leer catalogo y
   * pedidos. Sin modulo montado no hay endpoint; tambien se acepta un modulo
   * suelto, que es como montan las pruebas aisladas.
   */
  function analisis(req) {
    if (!anuncios) {
      throw new ErrorApi(503, "El modulo de anuncios no esta montado en este servidor");
    }
    if (typeof anuncios.para !== "function") return anuncios;
    const acceso = req.__acceso;
    const delPanel = acceso && !acceso.interna;
    const tiendaCabecera = Number(String(req.headers["x-tienda"] ?? "").trim()) || null;
    const contexto = delPanel
      ? {
          tienda: Number(acceso.tienda) || null,
          lucid: crearLucidDeSesion(config, req.headers["x-token"]),
        }
      : { tienda: tiendaCabecera, lucid: null };
    return anuncios.para(usuarioDe(req), contexto);
  }

  /**
   * Mismo espacio, pero exigiendo que haya algo que mostrar: si el usuario no
   * conecto ninguna cuenta (y no hay espacio compartido) los datos no existen.
   */
  function analisisDatos(req) {
    const a = analisis(req);
    if (a.estado().enUso === "ninguna") {
      throw new ErrorApi(
        409,
        "Este usuario no tiene cuenta de Meta conectada: pega tu token para analizar tus campanas",
      );
    }
    return a;
  }

  /** ¿x-api-key valida? (integraciones servidor-a-servidor, p. ej. el bot) */
  function apiKeyValida(req) {
    return claves.valida(req.headers["x-api-key"]);
  }

  /**
   * Permiso que exige cada ruta (numeros de LucidSales). null = publica.
   * El orden importa: la primera regla que coincide manda.
   */
  const REGLAS_ACCESO = [
    [/^\/api\/salud$/, null],
    [/^\/api\/interrapidisimo\//, null],
    [/^\/api\/pedidos\/[^/]+\/(estado|conversacion|validar|subir)$/, "2"],
    [/^\/api\/pedidos\/[^/]+\/direccion(\/validar)?$/, "2"],
    [/^\/api\/subida\/pedido\/[^/]+(\/intentos|\/aprobar-duplicado|\/resuelto)?$/, "2"],
    [/^\/api\/historial$/, "2"],
    [/^\/api\/etiquetas(\/|$)/, "2"],
    [/^\/api\/programados\/config$/, "8"],
    [/^\/api\/programados(\/|$)/, "2"],
    [/^\/api\/envios\/ultimos$/, "8"],
    [/^\/api\/envios\//, "2"],
    [/^\/api\/asignacion\/horario$/, "7"],
    [/^\/api\/asignacion\/(config|probar)$/, "8"],
    [/^\/api\/asignacion(\/|$)/, "2"],
    [/^\/api\/anuncios(\/|$)/, "4"],
    // la vuelta de TopView (OAuth) llega sin sesion: la valida el `state`
    [/^\/api\/creador\/topview\/callback$/, null],
    [/^\/api\/creador(\/|$)/, "4"],
    // configuracion sensible: subida, IA, Lucid Bot, sesion de Dropi, credenciales
    [/^\/api\/(subida|llm|lucidbot|dropi|credenciales|mapas|apikey)(\/|$)/, "8"],
  ];
  const NOMBRE_PERMISO = { 2: "Pedidos", 4: "Métricas", 7: "Usuarios y Permisos", 8: "Ajustes Tienda" };

  function permisoDeRuta(ruta) {
    for (const [re, permiso] of REGLAS_ACCESO) if (re.test(ruta)) return { publica: permiso === null, permiso };
    // cualquier otra ruta de la API: solo administradores
    return { publica: false, permiso: "8" };
  }

  /**
   * Control central de acceso. Deja en req.__acceso quien es:
   *  - integracion interna con x-api-key (acceso total, sin usuario de panel)
   *  - usuario del panel verificado con LucidSales (x-token + x-tienda)
   */
  async function controlarAcceso(req, ruta) {
    const { publica, permiso } = permisoDeRuta(ruta);
    if (publica) return;
    if (apiKeyValida(req)) {
      req.__acceso = { interna: true, usuario: null };
      return;
    }
    const token = String(req.headers["x-token"] ?? "").trim();
    if (!token) {
      throw new ErrorApi(401, "Inicia sesión en el panel: falta la sesión de LucidSales");
    }
    const sesion = await sesiones.verificar(token, req.headers["x-tienda"]);
    const propias = tiendasCuenta?.();
    if (propias && !propias.map(String).includes(String(sesion.tienda))) {
      throw new ErrorApi(403, `La tienda ${sesion.tienda} no pertenece a esta cuenta de ZuntoStore`);
    }
    if (!tienePermiso(sesion, permiso)) {
      throw new ErrorApi(
        403,
        `Tu usuario no tiene el permiso «${NOMBRE_PERMISO[permiso] ?? permiso}» (${permiso}) de LucidSales para esto`,
      );
    }
    req.__acceso = sesion;
  }

  /** Las rutas protegidas ya pasaron por controlarAcceso; esto lo asegura. */
  function autorizar(req) {
    if (!req.__acceso) throw new ErrorApi(401, "Acceso no verificado");
  }

  /** Una tienda pedida por parametro tiene que ser del usuario. */
  function exigirTienda(req, tienda) {
    const propias = tiendasCuenta?.();
    const deOtraCuenta = propias && tienda && !req.__acceso?.interna && !propias.map(String).includes(String(tienda));
    if (deOtraCuenta || !tieneTienda(req.__acceso, tienda)) {
      throw new ErrorApi(403, `No tienes acceso a la tienda ${tienda}`);
    }
  }

  /** El panel servido por este mismo servidor (mismo dominio): siempre permitido. */
  function mismoOrigen(req, origen) {
    if (!panel) return false;
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0].trim();
    if (!host) return false;
    try {
      return new URL(origen).host === host;
    } catch {
      return false;
    }
  }

  async function manejar(req, res) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const ruta = url.pathname;

    const origen = req.headers.origin;
    if (origen && config.CORS_ORIGIN !== "*" && origen !== config.CORS_ORIGIN && !mismoOrigen(req, origen)) {
      throw new ErrorApi(403, "Origen no permitido por CORS");
    }

    if (req.method === "OPTIONS") {
      res.writeHead(204, CORS);
      res.end();
      return;
    }

    // quien pide y si puede (antes de cualquier ruta)
    await controlarAcceso(req, ruta);
    if (req.method !== "GET" && auditoria) {
      res.__auditoria = { usuario: usuarioDe(req), metodo: req.method, ruta };
    }

    if (req.method === "GET" && ruta === "/api/lucidbot/config") {
      autorizar(req);
      json(res, 200, { ok: true, config: lucidBotContactos?.estado?.() ?? null });
      return;
    }
    if (req.method === "PUT" && ruta === "/api/lucidbot/config") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const configuracion = lucidBotContactos?.configurar?.(cuerpo ?? {});
      json(res, 200, { ok: true, config: configuracion });
      return;
    }

    // ---- GET /api/salud (publico) ----
    if (req.method === "GET" && ruta === "/api/salud") {
      const faltan = faltantesDeConfig(config);
      json(res, 200, {
        ok: true,
        servicio: "zuntostore-api",
        version: VERSION,
        listo: faltan.length === 0,
        faltantes: faltan,
        cifrado: cifradoActivo(),
        upstream: config.LUCID_BASE,
      });
      return;
    }

    // ---- GET /api/interrapidisimo/oficina (publico) ----
    // ?municipio=Medellin&departamento=Antioquia  |  ?municipio=71&departamento=2&pais=47
    // ?idCiudad=05001000                          |  ?departamento=Antioquia (cabecera)
    if (req.method === "GET" && ruta === "/api/interrapidisimo/oficina") {
      const params = Object.fromEntries(url.searchParams.entries());
      const r = await interCliente.resolverOficina(params);
      json(res, 200, { ok: true, ...r });
      return;
    }

    // ---- GET /api/interrapidisimo/oficinas?municipio=...&departamento=... ----
    // Todas las oficinas del municipio (con horarios). Mismos parametros que
    // /oficina; lo lento (el POST de Inter) va en segundo plano con
    // pendiente="listado" y reintentar=1 vuelve a bajarlo.
    if (req.method === "GET" && ruta === "/api/interrapidisimo/oficinas") {
      const params = Object.fromEntries(url.searchParams.entries());
      const r = await interCliente.listarOficinas(params);
      json(res, 200, { ok: true, ...r });
      return;
    }

    // ---- GET /api/interrapidisimo/municipios?buscar=... (publico) ----
    if (req.method === "GET" && ruta === "/api/interrapidisimo/municipios") {
      const buscar = normalizar(url.searchParams.get("buscar") ?? "");
      const limite = Math.min(Math.max(Number(url.searchParams.get("limite") ?? 20) || 20, 1), 100);
      const ciudades = await interCliente.ciudades();
      const coincidencias = buscar
        ? ciudades.filter(
            (c) =>
              normalizar(c.Descripcion).includes(buscar) ||
              normalizar(c.Departamento).includes(buscar) ||
              String(c.IdCiudad).includes(buscar),
          )
        : ciudades;
      json(res, 200, {
        ok: true,
        total: ciudades.length,
        encontradas: coincidencias.length,
        municipios: coincidencias.slice(0, limite).map((c) => ({
          idCiudad: c.IdCiudad,
          municipio: c.Descripcion,
          departamento: c.Departamento,
        })),
      });
      return;
    }

    // ---- GET /api/historial ----
    if (req.method === "GET" && ruta === "/api/historial") {
      autorizar(req);
      const limite = url.searchParams.get("limite") ?? 50;
      json(res, 200, { ok: true, entradas: historial.listar(limite) });
      return;
    }

    // ---- POST /api/pedidos/:id/estado ----
    const cambio = ruta.match(/^\/api\/pedidos\/([^/]+)\/estado$/);
    if (req.method === "POST" && cambio) {
      autorizar(req);
      const faltan = faltantesDeConfig(config);
      if (faltan.length) {
        throw new ErrorApi(503, `El backend no esta listo: falta ${faltan.join(", ")}`);
      }

      const cuerpo = await leerCuerpo(req);
      const id = decodeURIComponent(cambio[1]);
      const r = await cambiarEstado({
        cliente,
        id,
        tienda: tiendaDe(req),
        estado: cuerpo?.estado,
        motivo: cuerpo?.motivo,
      });

      historial.registrar({
        ts: new Date().toISOString(),
        id: r.id,
        idPedido: r.idPedido,
        idEmpresa: r.idEmpresa,
        de: r.estadoAnterior,
        a: r.estadoNuevo,
        motivo: cuerpo?.motivo ?? null,
        origen: String(req.headers["x-origen"] ?? "api"),
        usuario: usuarioDe(req),
        sinCambios: r.sinCambios,
        ok: true,
      });

      console.log(
        `[cambio] pedido #${r.idPedido} (${r.id}): ` +
          `${ESTADOS_PEDIDO[r.estadoAnterior] ?? r.estadoAnterior} -> ` +
          `${ESTADOS_PEDIDO[r.estadoNuevo] ?? r.estadoNuevo}` +
          `${r.sinCambios ? " (sin cambios)" : ""}`,
      );

      json(res, 200, {
        ok: true,
        ...r,
        nombreAnterior: ESTADOS_PEDIDO[r.estadoAnterior],
      });
      return;
    }

    // ---- GET /api/auditoria: registro de cambios de la cuenta ----
    if (req.method === "GET" && ruta === "/api/auditoria") {
      autorizar(req);
      json(res, 200, { ok: true, cambios: auditoria?.ultimos(Number(url.searchParams.get("n")) || 100) ?? [] });
      return;
    }

    // ---- GET /api/configuracion/estado: lo que le falta a esta cuenta ----
    if (req.method === "GET" && ruta === "/api/configuracion/estado") {
      autorizar(req);
      const sub = subida.config?.() ?? {};
      const tiendas = subida.tiendasARevisar?.() ?? [];
      const sinDropi = tiendas.filter((t) => !String(sub.tiendasDropi?.[t] ?? "").trim());
      const sesionDropi = subida.sesion?.()?.estado ?? "desconocido";
      const lb = lucidBotContactos?.estado?.() ?? {};
      const llm = llmCfg.estado?.() ?? {};
      const mapa = validador?.estado?.() ?? {};
      const sheet = productosDropi?.estado?.() ?? {};
      const clave = claves.estado();
      const pasos = [
        {
          id: "lucidsales",
          titulo: "Usuario de LucidSales del servidor",
          ok: Boolean(config.LUCID_EMAIL && config.LUCID_PASSWORD),
          detalle: "Con él la subida automática y el reparto leen los pedidos.",
          donde: "Ajustes → Conexión del backend con LucidSales",
        },
        {
          id: "tienda-dropi",
          titulo: "Tienda de Dropi de cada tienda",
          ok: tiendas.length > 0 && sinDropi.length === 0,
          detalle: sinDropi.length ? `Falta el nombre de la tienda en Dropi para: ${sinDropi.join(", ")}` : "En qué tienda de Dropi se crea cada pedido.",
          donde: "Ajustes → Subida automática a Dropi → Tienda en Dropi de cada tienda",
        },
        {
          id: "sesion-dropi",
          titulo: "Sesión de Dropi",
          ok: sesionDropi === "ok",
          detalle: sesionDropi === "ok" ? "Dropi acepta la sesión." : sesionDropi === "desconocido" ? "Todavía no se ha cargado una sesión." : `Estado: ${sesionDropi}`,
          donde: "Ajustes → Subida automática a Dropi → Sesión de Dropi",
        },
        {
          id: "sheet",
          titulo: "Google Sheets de productos",
          ok: Boolean(sheet.configurado),
          detalle: "El link de Dropi de cada producto.",
          donde: "Ajustes → Subida automática a Dropi → Google Sheets de productos",
        },
        {
          id: "ia",
          titulo: "Clave de la IA",
          ok: Boolean(llm.configurada),
          detalle: "Lee los chats para confirmar producto, precio, dirección y confirmación.",
          donde: "Ajustes → Subida automática a Dropi → IA que lee los chats",
        },
        {
          id: "mapas",
          titulo: "Clave de Google Maps",
          ok: Boolean(mapa.configurada),
          opcional: true,
          detalle: "Opcional: sin ella las direcciones se revisan solo por formato.",
          donde: "Ajustes → Verificación de direcciones",
        },
        {
          id: "lucidbot",
          titulo: "Lucid Bot",
          ok: Boolean(lb.tokenConfigurado && lb.conversationFieldId),
          detalle: lb.tokenConfigurado
            ? lb.conversationFieldId
              ? "Token y campo de la conversación listos."
              : "Falta el ID del campo con la conversación."
            : "Falta el X-ACCESS-TOKEN: sin él no se leen los chats.",
          donde: "Ajustes → Subida automática a Dropi → Conversación y avisos de Lucid Bot",
        },
        {
          id: "apikey",
          titulo: "Clave de la API para Lucid Bot",
          ok: Boolean(clave.generada || clave.variableServidor),
          opcional: true,
          detalle: "Opcional: para que Lucid Bot mande el estado del envío.",
          donde: "Ajustes → Clave de la API (integraciones)",
        },
        {
          id: "subida",
          titulo: "Subida automática encendida",
          ok: Boolean(sub.automatico) && sub.dryRun === false,
          opcional: true,
          detalle: sub.automatico ? (sub.dryRun === false ? "Sube pedidos de verdad." : "Encendida en modo prueba: prepara sin crear.") : "Apagada: enciéndela cuando lo demás esté listo.",
          donde: "Ajustes → Subida automática a Dropi",
        },
      ];
      const obligatorios = pasos.filter((p) => !p.opcional);
      json(res, 200, {
        ok: true,
        listos: obligatorios.filter((p) => p.ok).length,
        total: obligatorios.length,
        pasos,
      });
      return;
    }

    // ---- /api/apikey: la clave de integraciones, desde Ajustes ----
    // Solo personas del panel (una integracion no se cambia su propia clave).
    if (ruta === "/api/apikey" || ruta === "/api/apikey/generar") {
      autorizar(req);
      if (req.__acceso?.interna) throw new ErrorApi(403, "La clave de la API solo se administra desde el panel");
      if (req.method === "GET" && ruta === "/api/apikey") {
        json(res, 200, { ok: true, ...claves.estado() });
        return;
      }
      if (req.method === "POST" && ruta === "/api/apikey/generar") {
        const r = claves.generar({ usuario: usuarioDe(req) });
        console.log(`[apikey] clave nueva ${r.vista} generada (por ${usuarioDe(req) ?? "?"})`);
        json(res, 200, { ok: true, ...r });
        return;
      }
      if (req.method === "DELETE" && ruta === "/api/apikey") {
        console.log(`[apikey] clave del panel revocada (por ${usuarioDe(req) ?? "?"})`);
        json(res, 200, { ok: true, ...claves.revocar() });
        return;
      }
    }

    // ---- id del pedido -> Lucid Bot ----
    if (req.method === "GET" && ruta === "/api/lucidbot/pedidos") {
      autorizar(req);
      json(res, 200, { ok: true, activo: lucidBotContactos?.pedidoActivo?.() ?? false, pedidos: pedidosLucidBot?.ultimos?.(20) ?? [] });
      return;
    }
    if (req.method === "POST" && ruta === "/api/lucidbot/pedido/probar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const id = String(cuerpo?.id ?? "").trim();
      if (!id) throw new ErrorApi(400, "Indica el id del pedido para probar");
      if (!lucidBotContactos?.guardarIdPedido) throw new ErrorApi(503, "Lucid Bot no está montado en este servidor");
      const pedido = await cliente.obtenerPedido(id, tiendaDe(req));
      const r = await lucidBotContactos.guardarIdPedido(pedido, {
        forzar: true,
        fieldId: cuerpo?.pedidoFieldId ?? null,
        valorTipo: cuerpo?.pedidoValor ?? null,
      });
      json(res, r.ok ? 200 : 502, { ok: r.ok, msg: r.detalle, ...r });
      return;
    }

    // ---- POST /api/subida/pedido/:id/aprobar-duplicado ----
    // una persona revisó el "posible duplicado": es una compra nueva
    const aprobarDup = ruta.match(/^\/api\/subida\/pedido\/([^/]+)\/aprobar-duplicado$/);
    if (req.method === "POST" && aprobarDup) {
      autorizar(req);
      const id = decodeURIComponent(aprobarDup[1]);
      const r = subida.aprobarDuplicado(id);
      console.log(`[subida] pedido ${id}: ${usuarioDe(req) ?? "?"} confirmó que NO es un duplicado`);
      json(res, 200, { ...r, msg: "Se subirá en la próxima vuelta de la subida automática" });
      return;
    }

    // ---- etiquetas de pedidos (las del panel y las de la subida a Dropi) ----
    //   GET    /api/etiquetas?tienda=               -> {etiquetas, asignaciones}
    //   POST   /api/etiquetas            {tienda, id?, nombre, color}
    //   PUT    /api/etiquetas/:id        {tienda, nombre?, color?}
    //   DELETE /api/etiquetas/:id?tienda=
    //   PUT    /api/etiquetas/pedido/:id {tienda, ids}
    //   POST   /api/etiquetas/importar   {tienda, etiquetas, asignaciones}
    //   GET    /api/etiquetas/pedidos?tienda=&etiqueta=&page=&porPagina=
    if (ruta === "/api/etiquetas" || ruta.startsWith("/api/etiquetas/")) {
      autorizar(req);
      if (!etiquetas) throw new ErrorApi(503, "Las etiquetas no están disponibles");
      const cuerpo = req.method === "GET" || req.method === "DELETE" ? {} : await leerCuerpo(req);
      const tienda = String(cuerpo?.tienda ?? url.searchParams.get("tienda") ?? tiendaDe(req) ?? "").trim();
      if (!tienda) throw new ErrorApi(400, "Falta la tienda");
      exigirTienda(req, tienda);
      if (ruta === "/api/etiquetas" && req.method === "GET") {
        json(res, 200, { ok: true, ...etiquetas.almacen(tienda) });
        return;
      }
      if (ruta === "/api/etiquetas" && req.method === "POST") {
        try {
          json(res, 200, { ok: true, etiqueta: etiquetas.crear(tienda, cuerpo) });
        } catch (e) {
          throw new ErrorApi(400, e.message);
        }
        return;
      }
      if (ruta === "/api/etiquetas/importar" && req.method === "POST") {
        const nuevas = etiquetas.importar(tienda, cuerpo);
        json(res, 200, { ok: true, nuevas, ...etiquetas.almacen(tienda) });
        return;
      }
      const deP = ruta.match(/^\/api\/etiquetas\/pedido\/([^/]+)$/);
      if (deP && req.method === "PUT") {
        json(res, 200, { ok: true, ids: etiquetas.asignar(tienda, decodeURIComponent(deP[1]), cuerpo?.ids ?? []) });
        return;
      }
      if (ruta === "/api/etiquetas/pedidos" && req.method === "GET") {
        // los pedidos con esa etiqueta, de mas nuevo a mas viejo (el panel los
        // muestra aunque no esten en la pagina que se esta viendo)
        const ids = etiquetas
          .pedidosCon(tienda, url.searchParams.get("etiqueta") ?? "")
          .sort((a, b) => Number(b) - Number(a));
        const porPagina = Math.max(1, Math.min(Number(url.searchParams.get("porPagina")) || 50, 100));
        const page = Math.max(1, Number(url.searchParams.get("page")) || 1);
        const trozo = ids.slice((page - 1) * porPagina, page * porPagina);
        const pedidos = [];
        for (let i = 0; i < trozo.length; i += 5) {
          const lote = await Promise.all(
            trozo.slice(i, i + 5).map((x) => cliente.obtenerPedido(x, tienda).catch(() => null)),
          );
          pedidos.push(...lote.filter(Boolean));
        }
        json(res, 200, { ok: true, pedidos, total: ids.length, numPages: Math.max(1, Math.ceil(ids.length / porPagina)) });
        return;
      }
      const deE = ruta.match(/^\/api\/etiquetas\/([^/]+)$/);
      if (deE && req.method === "PUT") {
        try {
          json(res, 200, { ok: true, etiqueta: etiquetas.actualizar(tienda, decodeURIComponent(deE[1]), cuerpo) });
        } catch (e) {
          throw new ErrorApi(404, e.message);
        }
        return;
      }
      if (deE && req.method === "DELETE") {
        etiquetas.eliminar(tienda, decodeURIComponent(deE[1]));
        json(res, 200, { ok: true });
        return;
      }
      throw new ErrorApi(404, `Ruta no encontrada: ${req.method} ${ruta}`);
    }

    // ---- entregas programadas ----
    // GET    /api/programados             -> lista (las mas proximas primero) + config
    // GET    /api/programados/:id         -> la de un pedido
    // PUT    /api/programados/:id         -> {fecha:"AAAA-MM-DD", nota} la marca una persona
    // DELETE /api/programados/:id         -> quitar la marca (se envia ya)
    // PUT    /api/programados/config      -> {diasAntes, subirSolo}
    if (ruta === "/api/programados/config" && req.method === "PUT") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const c = subida.configurar({ programados: { diasAntes: cuerpo?.diasAntes, subirSolo: cuerpo?.subirSolo } });
      json(res, 200, { ok: true, config: subida.programacion?.() });
      return;
    }
    if (ruta === "/api/programados" && req.method === "GET") {
      autorizar(req);
      const conf = subida.programacion?.() ?? { diasAntes: 5, subirSolo: true };
      json(res, 200, { ok: true, config: conf, programados: programados?.lista({ diasAntes: conf.diasAntes }) ?? [] });
      return;
    }
    const progId = ruta.match(/^\/api\/programados\/([^/]+)$/);
    if (progId) {
      autorizar(req);
      if (!programados) throw new ErrorApi(503, "Las entregas programadas no están disponibles");
      const id = decodeURIComponent(progId[1]);
      const conf = subida.programacion?.() ?? { diasAntes: 5, subirSolo: true };
      if (req.method === "GET") {
        json(res, 200, { ok: true, programado: programados.get(id, { diasAntes: conf.diasAntes }), config: conf });
        return;
      }
      if (req.method === "PUT") {
        const cuerpo = await leerCuerpo(req);
        let p;
        try {
          p = programados.poner(id, {
            fecha: cuerpo?.fecha,
            nota: cuerpo?.nota,
            origen: "manual",
            por: usuarioDe(req) ?? "",
            numero: cuerpo?.numero ?? null,
            tienda: Number(cuerpo?.tienda) || null,
            cliente: cuerpo?.cliente && typeof cuerpo.cliente === "object"
              ? { nombre: String(cuerpo.cliente.nombre ?? "").slice(0, 120), telefono: String(cuerpo.cliente.telefono ?? "").slice(0, 30) }
              : null,
          });
        } catch (e) {
          throw new ErrorApi(400, e.message);
        }
        subida.programacionCambiada?.(id);
        console.log(`[programados] pedido ${id}: entrega el ${p.fecha} (por ${usuarioDe(req) ?? "?"})`);
        json(res, 200, { ok: true, programado: programados.get(id, { diasAntes: conf.diasAntes }) });
        return;
      }
      if (req.method === "DELETE") {
        const ok = programados.quitar(id, usuarioDe(req) ?? "");
        if (ok) subida.programacionCambiada?.(id);
        console.log(`[programados] pedido ${id}: se quitó la fecha (por ${usuarioDe(req) ?? "?"})`);
        json(res, 200, { ok: true, quitado: ok });
        return;
      }
    }

    // ---- POST /api/subida/pedido/:id/resuelto ----
    // una persona ya lo subió a mano: sale de revisión y no se reintenta
    const resuelto = ruta.match(/^\/api\/subida\/pedido\/([^/]+)\/resuelto$/);
    if (req.method === "POST" && resuelto) {
      autorizar(req);
      const id = decodeURIComponent(resuelto[1]);
      const quien = usuarioDe(req) ?? "";
      const r = subida.resueltoAMano(id, quien);
      console.log(`[subida] pedido ${id}: ${quien || "?"} lo marcó como subido a mano`);
      json(res, 200, { ...r, msg: "Listo: ya no se reintenta" });
      return;
    }

    // ---- GET /api/subida/pedido/:id/intentos (historial de intentos) ----
    const verIntentos = ruta.match(/^\/api\/subida\/pedido\/([^/]+)\/intentos$/);
    if (req.method === "GET" && verIntentos) {
      autorizar(req);
      const id = decodeURIComponent(verIntentos[1]);
      json(res, 200, { ok: true, id, intentos: registroIntentos?.dePedido(id) ?? [] });
      return;
    }

    // ---- POST /api/envios/estado  (Lucid Bot -> aqui) ----
    // Solo integraciones con x-api-key: un usuario del panel no inventa estados.
    if (req.method === "POST" && ruta === "/api/envios/estado") {
      autorizar(req);
      if (!req.__acceso?.interna) throw new ErrorApi(403, "Solo Lucid Bot (con x-api-key) puede mandar estados de envío");
      const cuerpo = await leerCuerpo(req);
      let ev;
      try {
        ev = envios.registrar(cuerpo ?? {});
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      console.log(
        `[envios] ${ev.estado}${ev.guia ? ` · guía ${ev.guia}` : ""}${ev.pedido ? ` · pedido ${ev.pedido}` : ""}${ev.telefono ? ` · tel …${ev.telefono.slice(-4)}` : ""}`,
      );
      json(res, 200, { ok: true, recibido: { estado: ev.estado, guia: ev.guia, pedido: ev.pedido, transportadora: ev.transportadora, ts: ev.ts } });
      return;
    }

    // ---- POST /api/envios/consultar  {pedidos:[{id,idPedido,telefono,fecha,guia}]} ----
    if (req.method === "POST" && ruta === "/api/envios/consultar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      json(res, 200, { ok: true, estados: envios.consultar(cuerpo?.pedidos ?? []) });
      return;
    }

    // ---- POST /api/envios/historial  {id,idPedido,telefono,fecha,guia} ----
    if (req.method === "POST" && ruta === "/api/envios/historial") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      json(res, 200, { ok: true, eventos: envios.historial(cuerpo ?? {}) });
      return;
    }

    // ---- GET /api/envios/pedidos?estado=&page=&porPagina=&actualizar=1 ----
    // Filtro del panel sobre TODOS los pedidos recientes de la tienda activa
    // (con la sesion de LucidSales del usuario, nunca la del servidor).
    if (req.method === "GET" && ruta === "/api/envios/pedidos") {
      autorizar(req);
      const acceso = req.__acceso;
      const tienda = tiendaDe(req) ?? config.LUCID_TIENDA;
      if (!tienda) throw new ErrorApi(400, "Falta la tienda (x-tienda)");
      const lucid = acceso?.interna ? cliente : crearLucidDeSesion(config, req.headers["x-token"]);
      const estado = String(url.searchParams.get("estado") ?? "").trim();
      if (!estado) throw new ErrorApi(400, "Falta el estado a filtrar");
      const r = await buscadorEnvios.buscar({
        lucid,
        tienda,
        filtro: estado,
        page: url.searchParams.get("page"),
        porPagina: url.searchParams.get("porPagina"),
        forzar: url.searchParams.get("actualizar") === "1",
      });
      json(res, 200, { ok: true, ...r });
      return;
    }

    // ---- GET /api/envios/estados (opciones del filtro del panel) ----
    if (req.method === "GET" && ruta === "/api/envios/estados") {
      autorizar(req);
      json(res, 200, { ok: true, estados: envios.estadosConocidos() });
      return;
    }

    // ---- GET /api/envios/ultimos ----
    if (req.method === "GET" && ruta === "/api/envios/ultimos") {
      autorizar(req);
      json(res, 200, { ok: true, avisos: envios.ultimos(url.searchParams.get("n")) });
      return;
    }

    // ---- POST /api/pedidos/:id/conversacion ----
    // El bot manda el chat del pedido; cada envio reemplaza la conversacion.
    const convPost = ruta.match(/^\/api\/pedidos\/([^/]+)\/conversacion$/);
    if (req.method === "POST" && convPost) {
      autorizar(req);
      const id = decodeURIComponent(convPost[1]);
      const cuerpo = await leerCuerpo(req);
      const r = conv.guardar(id, cuerpo);
      if (!r.ok) throw new ErrorApi(500, "No se pudo guardar la conversacion");
      json(res, 200, { ok: true, id, ...r });
      return;
    }

    // ---- GET /api/pedidos/:id/conversacion ----
    if (req.method === "GET" && convPost) {
      autorizar(req);
      const id = decodeURIComponent(convPost[1]);
      const r = await conversacionActual(id, null, tiendaDe(req));
      if (!r.ok) {
        json(res, r.configurado ? 502 : 404, { ok: false, msg: r.detalle, detalle: r.detalle, mensajes: [] });
        return;
      }
      json(res, 200, { ok: true, id, ...r });
      return;
    }

    // ---- POST /api/pedidos/:id/validar ----
    // El agente: lee el chat, extrae datos y decide si el pedido se puede subir
    // a Dropi. NO sube nada: devuelve {accion:"subir"|"frenar", problemas}.
    //
    // Body opcional:
    //   { resumen: {...} }     -> usa ese resumen en vez de bajar el pedido
    //   { mensajes: [...] }    -> usa esa conversacion en vez de la guardada
    const validar = ruta.match(/^\/api\/pedidos\/([^/]+)\/validar$/);
    if (req.method === "POST" && validar) {
      autorizar(req);
      const id = decodeURIComponent(validar[1]);
      const cuerpo = await leerCuerpo(req);

      let resumen = cuerpo?.resumen;
      let pedidoFuente = null;
      if (!resumen || typeof resumen !== "object") {
        pedidoFuente = await cliente.obtenerPedido(id, tiendaDe(req));
        resumen = resumenDePedido(pedidoFuente);
      }
      const chat = await conversacionActual(id, pedidoFuente, tiendaDe(req));
      if (!chat.ok && chat.configurado) {
        json(res, 502, { ok: false, id, msg: chat.detalle, detalle: chat.detalle, accion: "sin-conversacion" });
        return;
      }
      const mensajes = Array.isArray(cuerpo?.mensajes) ? cuerpo.mensajes : (chat.mensajes ?? []);
      const oficinaVal = recogeEnOficina(resumen?.direccion, resumen?.referencias);
      const oficinaValAuto = oficinaVal === "Inter Rapidísimo" && subida.oficinaInterActiva?.() === true;

      const r = await ejecutarAgente({ resumen, mensajes, extraer, oficina: oficinaValAuto ? oficinaVal : null });
      console.log(
        `[agente] pedido #${resumen.idPedido || id}: ${r.accion.toUpperCase()}` +
          (r.problemas.length ? ` (${r.problemas.map((p) => p.campo).join(", ")})` : ""),
      );
      json(res, 200, {
        ok: true,
        id,
        resumen,
        enConversacion: mensajes.length,
        ...r,
      });
      return;
    }

    // ---- POST /api/pedidos/:id/subir ----
    // El circuito completo: lee el chat, lo valida con el agente y SOLO si todo
    // calza lo sube a Dropi con el seguro antidevoluciones (insurance:true).
    //
    // Si algo no calza NO sube nada: devuelve 409 con los problemas.
    //
    // Body opcional:
    //   { productos: [{idDropi, name, ...}] }  -> mapeo a los ids de Dropi
    //   { insurance: true|false }              -> pisa el defecto (DROPI_SEGURO)
    //   { distributionCompany, typeService, warehouseId, shippingAmount, ... }
    //   { dryRun: true }                       -> arma el payload pero no lo envia
    const subir = ruta.match(/^\/api\/pedidos\/([^/]+)\/subir$/);
    if (req.method === "POST" && subir) {
      autorizar(req);
      const id = decodeURIComponent(subir[1]);
      res.__notificacionLucidBot = { id, via: "Dropi", tienda: tiendaDe(req) };
      const cuerpo = await leerCuerpo(req);
      const previoDropi = subida.estadoPedido?.(id);
      if (["subido", "subido-pendiente-confirmacion", "resultado-incierto"].includes(previoDropi?.accion)) {
        // Esta petición solo consulta/recupera una operación anterior; no es
        // un nuevo intento de envío que deba disparar otro flujo al contacto.
        delete res.__notificacionLucidBot;
        if (previoDropi.accion === "subido-pendiente-confirmacion") {
          let confirmado = false;
          let avisoEstado = null;
          let pendienteConfirmacion = false;
          let detalle = previoDropi.detalle;
          try {
            const cambio = await cambiarEstado({ cliente, id, estado: 2, soloDesde: [0, 3], tienda: tiendaDe(req) });
            confirmado = !cambio.noActualizado;
            if (!confirmado && Number(cambio.estadoNuevo) === 2) confirmado = true;
            avisoEstado = confirmado ? null : cambio.msg;
            detalle = `${detalle}; ${confirmado ? "LucidSales actualizado a Confirmado" : cambio.msg}`;
          } catch (e) {
            pendienteConfirmacion = true;
            avisoEstado = `Dropi ya creó la orden; no se pudo actualizar LucidSales a Confirmado: ${e?.message ?? e}`;
            detalle = `${detalle}; ${avisoEstado}`;
          }
          registrarConTienda(id, pendienteConfirmacion ? "subido-pendiente-confirmacion" : "subido", detalle);
          json(res, 200, {
            ok: true,
            id,
            subido: true,
            idDropi: null,
            insurance: null,
            estadoLucidSales: confirmado ? "Confirmado" : null,
            avisoEstado,
            detalle,
            msg: "La orden ya existía en Dropi; no se volvió a crear.",
          });
          return;
        }
        json(res, previoDropi.accion === "resultado-incierto" ? 202 : 409, {
          ok: false,
          id,
          subido: previoDropi.accion === "subido" || previoDropi.accion === "subido-pendiente-confirmacion",
          resultadoIncierto: previoDropi.accion === "resultado-incierto",
          detalle: previoDropi.detalle,
          msg: previoDropi.accion === "subido"
            ? "Este pedido ya figura confirmado por Dropi; no se enviará otra vez."
            : "El resultado anterior sigue incierto. Verifica Dropi antes de autorizar otro intento.",
        });
        return;
      }

      // "Subir sin validar": una PERSONA del panel ya corrigio el pedido y lo
      // sube tal cual (sin IA, sin mapa, sin tope de flete, sin repetidos).
      // Nunca desde una integracion ni la subida automatica.
      const forzar = cuerpo?.forzar === true;
      if (forzar) {
        if (!req.__acceso || req.__acceso.interna || !usuarioDe(req)) {
          throw new ErrorApi(403, "Subir sin validar solo lo puede hacer una persona desde el panel");
        }
        if (cuerpo?.via !== "navegador") throw new ErrorApi(400, "Subir sin validar solo funciona por el navegador de Dropi");
      }

      // desde aqui es un intento nuevo: su resultado va al historial del pedido
      res.__intento = {
        pedido: id,
        clave: `${new Date().toISOString()}:${id}`,
        origen: "manual",
        usuario: usuarioDe(req),
        dryRun: cuerpo?.dryRun === true,
        ...(forzar ? { forzado: true } : {}),
      };
      const pedidoLucid = await cliente.obtenerPedido(id, tiendaDe(req));
      tiendaDePedidoSubido.set(String(id), Number(pedidoLucid?.idEmpresa) || Number(tiendaDe(req)) || null);
      res.__notificacionLucidBot.pedido = pedidoLucid;
      res.__intento.numero = pedidoLucid?.idPedido ?? null;
      res.__intento.tienda = Number(pedidoLucid?.idEmpresa) || null;
      const resumen = resumenDePedido(pedidoLucid);
      // recoge en oficina: Coordinadora siempre a mano; Inter solo si esta
      // encendida la opcion (y Dropi ofrece UNA oficina)
      const oficina = recogeEnOficina(resumen?.direccion, resumen?.referencias);
      const oficinaAuto = oficina === "Inter Rapidísimo" && subida.oficinaInterActiva?.() === true;
      if (oficina && !oficinaAuto && !forzar) {
        delete res.__notificacionLucidBot;
        json(res, 409, {
          ok: false,
          id,
          accion: "frenar",
          msg: `El cliente recoge en oficina de ${oficina}: súbelo directamente en Dropi eligiendo la oficina.`,
          motivos: [{ campo: "oficina", detalle: `recoge en oficina de ${oficina}; lo sube una persona en Dropi` }],
          subido: false,
        });
        return;
      }
      // producto con variantes: se busca la variacion de Dropi que le
      // corresponde; si no esta vinculada, la sube una persona
      const conVariante = textoVariantes(resumen);
      if (conVariante) {
        const rv = await variantesParaDropi(cliente, resumen);
        if (!rv.ok) {
          delete res.__notificacionLucidBot;
          json(res, 409, {
            ok: false,
            id,
            accion: "frenar",
            msg: `El producto tiene variantes (${conVariante}): ${rv.detalle}. Súbelo en Dropi eligiendo esa variante.`,
            motivos: [{ campo: "variante", detalle: `producto con variantes (${conVariante}): ${rv.detalle}` }],
            subido: false,
          });
          return;
        }
        resumen.productos = rv.productos;
      }
      let r;
      if (forzar) {
        // sin IA ni validaciones: lo que dice el pedido es lo que se sube
        r = { accion: "subir", problemas: [], extraido: {}, validacion: { ok: true, checks: [] }, direccionEnvio: null };
        if (res.__intento) {
          res.__intento.analisis = {
            accion: "subir",
            checks: [{ campo: "forzado", ok: true, detalle: `subido sin validar por ${usuarioDe(req)}: lo corrigió una persona` }],
          };
        }
        console.log(`[dropi] pedido #${resumen.idPedido || id}: SUBIDA SIN VALIDAR por ${usuarioDe(req)}`);
      } else {
      // La conversación se consulta en LucidBot al momento de subir; solo se
      // usa el registro local antiguo si aún no está configurado el campo API.
      const chat = await conversacionActual(id, pedidoLucid);
      if (!chat.ok && chat.configurado) {
        json(res, 502, { ok: false, id, msg: chat.detalle, detalle: chat.detalle, accion: "sin-conversacion", subido: false });
        return;
      }
      const mensajes = chat.mensajes ?? [];
      if (![0, 2, 3].includes(Number(resumen.estadoPedido))) {
        json(res, 409, {
          ok: false,
          id,
          accion: "frenar",
          motivos: [{ campo: "estado", detalle: `No se suben pedidos en estado ${resumen.estadoPedido} (${ESTADOS_PEDIDO[resumen.estadoPedido] ?? "desconocido"}). Solo se permiten Por confirmar, Confirmado o Modificado.` }],
          subido: false,
        });
        return;
      }

      // 1) el agente decide
      // ¿el mismo cliente tiene otro pedido reciente? (salvo que quien sube
      // ya dijo que es una compra nueva: "Subir de todas formas")
      let otrosPedidos = [];
      if (cuerpo?.aceptarDuplicado !== true) {
        try {
          const lista = await cliente.listarPedidos({
            idEmpresa: pedidoLucid?.idEmpresa ?? tiendaDe(req),
            page: 1,
            itemsPerPage: 100,
            filtros: [{ name: "date", searchValues: [], sortOrder: "desc" }],
          });
          const filas = (Array.isArray(lista?.pedidos) ? lista.pedidos : []).map((x) => x);
          otrosPedidos = otrosPedidosDelCliente(
            { id: pedidoLucid?.id ?? id, Movil: resumen?.telefono },
            filas,
          ).map((o) => ({ ...o, subido: ["subido", "subido-pendiente-confirmacion"].includes(subida.estadoPedido?.(o.id)?.accion) }));
        } catch (e) {
          console.warn("[dropi] no se pudieron revisar otros pedidos del cliente:", e?.message ?? e);
        }
      }
      // una persona sube un pedido con entrega programada: ella decide que ya
      // toca, la fecha pedida por el cliente no frena
      const progManual = programados?.get?.(id) ?? null;
      await completarNombres(cliente, resumen);
      r = await ejecutarAgente({
        resumen,
        mensajes,
        extraer,
        oficina: oficinaAuto ? oficina : null,
        otrosPedidos,
        entregaProgramada: progManual && !progManual.enviado ? { fecha: progManual.fecha, toca: true } : null,
        diasEntrega: subida.programacion?.()?.diasAntes ?? 5,
      });
      if (res.__intento) res.__intento.analisis = resumirAnalisis(r);

      // 2) si frena, NO se sube nada
      if (r.accion !== "subir") {
        if (r.falloIA) {
          json(res, 502, { ok: false, id, accion: "frenar", msg: `La IA no pudo leer el chat: ${r.falloIA}`, motivos: [{ campo: "ia", detalle: r.falloIA }], subido: false });
          return;
        }
        if (r.direccionInvalida) {
          // queda marcada igual que en la subida automatica
          registrarConTienda(id, "direccion-invalida", r.problemas.map((x) => `${x.campo}: ${x.detalle}`).join("; "));
        }
        console.log(`[dropi] pedido #${resumen.idPedido || id}: FRENADO, no se sube`);
        json(res, 409, {
          ok: false,
          id,
          accion: r.accion,
          // el cliente pidio otra fecha: el panel ofrece programarlo
          ...(r.entrega ? { entrega: r.entrega } : {}),
          motivos: r.problemas,
          extraido: r.extraido,
          validacion: r.validacion,
          subido: false,
        });
        return;
      }

      }

      // la direccion que se envia es la validada (normalizada/corregida)
      if (r.direccionEnvio?.normalizada && !oficinaAuto) resumen.direccion = r.direccionEnvio.normalizada;

      // 3a) via navegador: los mismos pasos que hace el usuario a mano
      if (cuerpo?.via === "navegador") {
        // la ciudad/depto van por NOMBRE (el autocomplete de Dropi no entiende
        // los ids de LucidSales). Resolver con el catalogo publico de LucidSales.
        let depto = String(resumen?.departamento ?? "");
        let ciudad = String(resumen?.ciudad ?? "");
        if (depto && ciudad) {
          try {
            const ub = await interCliente.nombresDeIds({
              pais: resumen?.pais ?? 47,
              idDepartamento: depto,
              idCiudad: ciudad,
            });
            depto = ub?.departamento ?? depto;
            ciudad = ub?.municipio ?? ciudad;
          } catch (e) {
            json(res, 409, {
              ok: false,
              id,
              accion: "frenar",
              motivos: [{ campo: "ubicacion", detalle: `No se pudo resolver la ciudad y el departamento: ${e?.message ?? e}` }],
              subido: false,
            });
            return;
          }
          if (!String(depto).trim() || !String(ciudad).trim() || /^\d+$/.test(String(depto).trim()) || /^\d+$/.test(String(ciudad).trim())) {
            json(res, 409, {
              ok: false,
              id,
              accion: "frenar",
              motivos: [{ campo: "ubicacion", detalle: "La ciudad y el departamento no se resolvieron a nombres válidos." }],
              subido: false,
            });
            return;
          }
        }

        // el link navegable del producto en Dropi: si el cuerpo trae productoUrl
        // se respeta; si no, se resuelve (id de LucidSales -> idProductoDropi ->
        // dropiLink del Google Sheets)
        // tienda de Dropi: la del cuerpo o la configurada para esta tienda de
        // LucidSales. Sin ella no se sube (es configuracion, no un fallo del
        // pedido: no se avisa a Lucid Bot).
        const tiendaDropi = String(cuerpo?.tiendaDropi ?? subida.tiendaDropiPara?.(resumen?.idEmpresa) ?? "").trim();
        if (!tiendaDropi) {
          delete res.__notificacionLucidBot;
          json(res, 409, {
            ok: false,
            id,
            accion: "frenar",
            motivos: [{ campo: "tienda", detalle: `La tienda ${resumen?.idEmpresa || ""} no tiene tienda de Dropi configurada (Ajustes > Subida automática a Dropi).` }],
            subido: false,
          });
          return;
        }

        let motivoProducto = "el producto no tiene link de Dropi (revisa el Google Sheets)";
        const varias = (resumen?.productos ?? []).length > 1;
        // link de Dropi de cada producto (con varios: una orden por producto)
        const urlDe = async (lineaP, i) => {
          if (!lineaP?.id) return null;
          const cual = varias ? ` (producto ${i + 1}: ${lineaP.nombre || lineaP.id})` : "";
          if (resolverProductoDropi) {
            try {
              return await resolverProductoDropi(lineaP.id);
            } catch (e) {
              motivoProducto = `sin link de Dropi${cual}: ${e?.message ?? e}`;
              console.warn("[dropi] no se pudo resolver el producto en Dropi:", e?.message ?? e);
              return null;
            }
          }
          // sin resolver montado: se intenta por el idProductoDropi directo
          try {
            const prod = await cliente.obtenerProducto(lineaP.id);
            return prod?.idProductoDropi || null;
          } catch (e) {
            console.warn("[dropi] no se pudo resolver el id de Dropi del producto:", e?.message ?? e);
            return null;
          }
        };
        const urlsLineas = [];
        if (!cuerpo?.productos?.length && varias) {
          for (const [i, lp] of resumen.productos.entries()) {
            const u = await urlDe(lp, i);
            if (!u) {
              urlsLineas.length = 0;
              if (!/sin link/.test(motivoProducto)) motivoProducto = `el producto ${i + 1} (${lp.nombre || lp.id}) no tiene link de Dropi (revisa el Google Sheets)`;
              break;
            }
            urlsLineas.push(u);
          }
        }
        let productoUrl = cuerpo?.productoUrl ?? (varias && !cuerpo?.productos?.length ? urlsLineas[0] ?? null : null);
        if (!productoUrl && !varias && resumen?.productos?.[0]?.id) productoUrl = await urlDe(resumen.productos[0], 0);
        if (!productoUrl) {
          json(res, 409, {
            ok: false,
            id,
            accion: "frenar",
            motivos: [{ campo: "producto", detalle: motivoProducto }],
            subido: false,
          });
          return;
        }

        // calificacion de la direccion en el mapa (mismo minimo que la automatica)
        if (!oficinaAuto && !forzar) {
          let ev = null;
          try {
            ev = await subida.evaluarDireccion?.({
              direccion: resumen?.direccion,
              referencias: resumen?.referencias ?? "",
              ciudad,
              departamento: depto,
            });
          } catch (e) {
            console.warn("[direccion] no se pudo calificar:", e?.message ?? e);
          }
          if (ev && res.__intento) {
            res.__intento.direccion = ev.validacion ?? null;
            if (res.__intento.analisis) {
              res.__intento.analisis.checks = [...(res.__intento.analisis.checks ?? []), ev.check];
            }
          }
          if (ev && !ev.ok) {
            if (cuerpo?.dryRun !== true) registrarConTienda(id, "direccion-invalida", ev.check.detalle);
            json(res, 409, {
              ok: false,
              id,
              accion: "frenar",
              motivos: [ev.check],
              calificacion: ev.calificacion,
              validacion: { ...r.validacion, checks: [...(r.validacion?.checks ?? []), ev.check] },
              subido: false,
            });
            return;
          }
          if (ev) {
            resumen.direccion = ev.direccion;
            r.validacion = { ...r.validacion, checks: [...(r.validacion?.checks ?? []), ev.check] };
          }
          // numero pegado que el mapa no separo: no se sube con el numero mal
          if (r.direccionEnvio?.numeroPegado && !validarDireccion(resumen.direccion).ok) {
            json(res, 409, {
              ok: false,
              id,
              accion: "frenar",
              motivos: [{ campo: "direccionValida", detalle: `el número de la dirección viene pegado («${resumen.direccion}») y el mapa no confirmó cómo se separa: corrígela en el pedido` }],
              subido: false,
            });
            return;
          }
        }

        const partes = String(resumen?.cliente ?? "").trim().split(/\s+/);
        // la linea del pedido: cantidad y precio de venta (lo que pago el cliente)
        const linea = resumen?.productos?.[0] ?? {};
        // ¿la direccion es una oficina de Inter aunque no diga "oficina"?
        const oficinaDetectada = oficinaAuto
          ? null
          : await subida.oficinaInterDeDireccion?.({ direccion: resumen?.direccion, ciudad, departamento: depto }).catch(() => null);
        const aOficina = oficinaAuto || Boolean(oficinaDetectada);
        // transportadoras en orden y tope de flete (reglas del producto o
        // generales); si el cuerpo trae una transportadora fija, manda esa
        const plan = subida.planEnvio?.(resumen, { oficina: aOficina ? "Inter Rapidísimo" : null }) ?? {
          transportadoras: [5],
          maxEnvio: null,
          oficinaInter: false,
        };
        const transportadoras =
          cuerpo?.transportadoraId && !plan.oficinaInter ? [Number(cuerpo.transportadoraId)] : plan.transportadoras;
        if (res.__intento) {
          if (oficinaDetectada) {
            res.__intento.oficina = { como: "detectada", nombre: oficinaDetectada.nombre ?? null, direccion: oficinaDetectada.direccion ?? null };
          } else if (oficinaAuto) {
            res.__intento.oficina = { como: "cliente", direccion: resumen?.direccion ?? null };
          }
          res.__intento.envio = { transportadoras, tope: plan.maxEnvio ?? null, motivoTope: plan.motivoTope ?? null };
        }
        const rNav = await dropiNav.subirPedido({
          productoUrl,
          nombre: partes[0] ?? "",
          apellido: partes.slice(1).join(" "),
          telefono: resumen?.telefono,
          email: cuerpo?.email,
          // direccion, coma y las referencias del pedido (barrio, puntos de referencia)
          // oficina detectada: "Oficina Interrapidisimo" y se elige la del cliente
          direccion: oficinaDetectada
            ? DIRECCION_OFICINA_INTER
            : aOficina
              ? resumen?.direccion
              : direccionConReferencias(resumen?.direccion, resumen?.referencias),
          departamento: depto,
          ciudad,
          // si vive en un corregimiento, en Dropi se busca ese municipio
          corregimiento: r.extraido?.corregimiento || "",
          transportadoras,
          maxEnvio: plan.maxEnvio,
          gananciaMin: plan.gananciaMin,
          oficinaInter: plan.oficinaInter,
          oficinaObjetivo: oficinaDetectada ? oficinaDetectada.direccion || oficinaDetectada.nombre : oficinaAuto ? resumen?.direccion : null,
          tienda: tiendaDropi,
          conRecaudo: cuerpo?.conRecaudo,
          // sin validar: siempre con seguro
          seguro: forzar ? true : (cuerpo?.insurance ?? config.DROPI_SEGURO),
          tipoPago: resumen?.tipoPago,
          // precio de la ficha de Dropi: si cambio, se avisa (no frena nada)
          ...(alertasPrecio ? { alPrecio: ({ productoUrl: u, precio }) => alertasPrecio.registrar({ productoUrl: u, precio, pedido: id }) } : {}),
          productos: cuerpo?.productos?.length
            ? cuerpo.productos
            : (varias ? resumen.productos : [linea]).map((lp, i) => ({
                id: lp.id,
                cantidad: lp.cantidad,
                precio: lp.precio,
                ...(varias ? { productoUrl: urlsLineas[i] } : {}),
                ...(lp.varianteDropi ? { varianteDropi: lp.varianteDropi, varianteDropiNombre: lp.varianteDropiNombre ?? "" } : {}),
              })),
          // las ordenes que ya quedaron en un intento anterior no se repiten
          ...(cuerpo?.dryRun !== true && varias ? { yaSubidas: subida.lineasSubidas?.(id) ?? undefined } : {}),
          soloPreparar: cuerpo?.dryRun === true,
        });
        if (cuerpo?.dryRun !== true && Array.isArray(rNav?.ordenes)) {
          const nuevas = rNav.ordenes.filter((o) => o.creado && !o.previa);
          if (rNav.ok) subida.guardarLineasSubidas?.(id, null);
          else if (nuevas.length) subida.guardarLineasSubidas?.(id, Object.fromEntries(nuevas.map((o) => [String(o.indice), o.idDropi ?? "sin-id"])));
        }
        // lo que mostro Dropi: id de la orden, ganancia y precio del envio
        const dropiManual =
          rNav?.idDropi || rNav?.resumenDropi
            ? {
                id: rNav.idDropi ?? null,
                ganancia: rNav.resumenDropi?.ganancia ?? null,
                envio: rNav.resumenDropi?.envio ?? null,
                transportadora: rNav.envio?.transportadora ?? null,
              }
            : null;
        if (res.__intento) {
          if (rNav?.envio) res.__intento.envio = { ...res.__intento.envio, elegida: rNav.envio };
          if (rNav?.idDropi || rNav?.resumenDropi) {
            res.__intento.dropi = dropiManual;
          }
        }

        // el navegador esta ocupado con otra subida: no es un fallo del pedido,
        // asi que no se avisa a Lucid Bot ni se registra nada
        if (rNav?.ocupado) {
          delete res.__notificacionLucidBot;
          json(res, 409, {
            ok: false,
            id,
            ocupado: true,
            motivo: rNav.detalle,
            msg: rNav.detalle,
            subido: false,
          });
          return;
        }

        // sesion de Dropi vencida: hay que entrar otra vez (una sola vez, no por pedido)
        if (rNav?.requiereLogin) {
          delete res.__notificacionLucidBot; // problema de la sesion, no del pedido
          await subida.reportarSesion?.("requiere-login", rNav.detalle).catch(() => {});
          console.log(`[dropi] pedido #${resumen.idPedido || id}: SESION VENCIDA`);
          json(res, 401, {
            ok: false,
            id,
            requiereLogin: true,
            motivo: "La sesión de Dropi venció. Actualízala en Ajustes > Subida a Dropi > Sesión de Dropi y vuelve a intentarlo.",
            subido: false,
          });
          return;
        }

        // si Dropi exige captcha, se para: eso lo resuelve una persona
        if (rNav?.requiereCaptcha) {
          delete res.__notificacionLucidBot; // problema de la sesion, no del pedido
          await subida.reportarSesion?.("requiere-captcha", rNav.detalle).catch(() => {});
          console.log(`[dropi] pedido #${resumen.idPedido || id}: CAPTCHA, se detiene`);
          json(res, 409, {
            ok: false,
            id,
            requiereCaptcha: true,
            motivo: "Dropi exige captcha: resuelvelo a mano en el navegador",
            subido: false,
          });
          return;
        }

        // envio caro / sin transportadora / varias oficinas: el pedido no se
        // sube; queda marcado igual que en la subida automatica
        if (rNav?.envioCaro || rNav?.sinTransportadora || rNav?.sinStock || rNav?.oficinaHumano || rNav?.corregimientoHumano || rNav?.varianteHumano) {
          const accion = rNav.envioCaro ? "envio-caro" : rNav.sinTransportadora ? "sin-transportadora" : rNav.sinStock ? "sin-stock" : "requiere-humano";
          const det = `${rNav.detalle}${rNav.envioCaro && plan.motivoTope ? ` (tope: ${plan.motivoTope})` : ""}`;
          if (cuerpo?.dryRun !== true) registrarConTienda(id, accion, det);
          json(res, 409, {
            ok: false,
            id,
            accion: "frenar",
            motivos: [{ campo: rNav.oficinaHumano ? "oficina" : rNav.corregimientoHumano ? "corregimiento" : rNav.varianteHumano ? "variante" : "envio", detalle: det }],
            intentos: rNav.intentos,
            oficinas: rNav.oficinas,
            subido: false,
          });
          return;
        }

        console.log(
          `[dropi] pedido #${resumen.idPedido || id}: ` +
            `${rNav.creado ? "CREADO" : rNav.preparado ? "PREPARADO (dryRun)" : "NO CREADO"}` +
            ` por navegador (seguro=${rNav.seguro}, encontrado=${rNav.seguroEncontrado})`,
        );
        // llego al formulario: si la sesion figuraba caida, ya sirve
        if ((rNav?.ok || rNav?.creado || rNav?.preparado) && subida.sesion?.()?.estado && subida.sesion().estado !== "ok") {
          subida.sesionRestablecida?.("subida manual");
        }
        const textoEnvio = rNav.envio
          ? `; ${rNav.envio.transportadora} $${Math.round(rNav.envio.precio ?? 0).toLocaleString("es-CO")}${rNav.envio.oficina ? ` (oficina ${rNav.envio.oficina})` : ""}`
          : "";
        let detalleRegistro = `Dropi #${rNav.idDropi ?? "confirmado"}${textoEnvio}; seguro=${rNav.seguro}`;
        if (rNav?.resultadoIncierto) {
          registrarConTienda(id, "resultado-incierto", rNav.detalle);
        } else if (rNav?.creado) {
          registrarConTienda(id, "subido", detalleRegistro, dropiManual ? { dropi: dropiManual } : {});
        }
        let estadoLucidSales = Number(resumen?.estadoPedido) === 2;
        let avisoEstado = null;
        let pendienteConfirmar = false;
        if (rNav?.creado && !estadoLucidSales) {
          const estadoActual = Number(resumen?.estadoPedido);
          if ([0, 3].includes(estadoActual)) {
            try {
              const cambio = await cambiarEstado({ cliente, id, estado: 2, soloDesde: [0, 3], tienda: tiendaDe(req) });
              estadoLucidSales = !cambio.noActualizado;
              avisoEstado = cambio.noActualizado ? cambio.msg : null;
              historial.registrar({
                ts: new Date().toISOString(),
                id: cambio.id,
                idPedido: cambio.idPedido,
                idEmpresa: cambio.idEmpresa,
                de: cambio.estadoAnterior,
                a: cambio.estadoNuevo,
                motivo: "Pedido creado en Dropi",
                origen: "dropi",
                usuario: usuarioDe(req),
                sinCambios: cambio.sinCambios,
                ok: true,
              });
              if (cambio.noActualizado) detalleRegistro += `; ${cambio.msg}`;
            } catch (e) {
              pendienteConfirmar = true;
              avisoEstado = `Dropi confirmó la orden, pero LucidSales no pudo actualizarse a Confirmado: ${e?.message ?? e}. La subida automática lo reintenta sola en la próxima vuelta.`;
              detalleRegistro += `; pendiente Confirmado en LucidSales: ${e?.message ?? e}`;
            }
          } else {
            avisoEstado = `Dropi confirmó la orden; se conservó el estado ${Number.isFinite(estadoActual) ? estadoActual : "desconocido"} de LucidSales para no retroceder el pedido.`;
            detalleRegistro += `; ${avisoEstado}`;
          }
        }
        if (rNav?.creado && avisoEstado) {
          registrarConTienda(id, pendienteConfirmar ? "subido-pendiente-confirmacion" : "subido", detalleRegistro, dropiManual ? { dropi: dropiManual } : {});
        } else if (rNav?.creado && estadoLucidSales) {
          registrarConTienda(id, "subido", `${detalleRegistro}; LucidSales Confirmado`, dropiManual ? { dropi: dropiManual } : {});
        }
        json(res, rNav.resultadoIncierto ? 202 : rNav.ok ? 200 : 502, {
          ok: rNav.ok,
          id,
          via: "navegador",
          subido: Boolean(rNav.creado),
          resultadoIncierto: Boolean(rNav.resultadoIncierto),
          idDropi: rNav.idDropi ?? null,
          insurance: rNav.seguro,
          envio: rNav.envio ?? null,
          estadoLucidSales: estadoLucidSales ? "Confirmado" : null,
          avisoEstado,
          detalle: rNav.detalle ?? null,
          validacion: r.validacion,
        });
        return;
      }

      // 3b) se arma el payload de Dropi (via API, solo si Dropi habilita el acceso)
      const payload = armarPedidoDropi(resumen, {
        userId: config.DROPI_USER_ID,
        supplierId: cuerpo?.supplierId ?? config.DROPI_SUPPLIER_ID,
        shopId: cuerpo?.shopId ?? (config.DROPI_SHOP_ID || null),
        warehouseId: cuerpo?.warehouseId ?? (config.DROPI_WAREHOUSE_ID || null),
        rateType: cuerpo?.rateType ?? "CON RECAUDO",
        insurance: cuerpo?.insurance ?? config.DROPI_SEGURO,
        // crudo: dropi.js lo parsea con parsearPrecio ("20.790,5" -> 20790.5)
        shippingAmount: cuerpo?.shippingAmount,
        distributionCompany: cuerpo?.distributionCompany ?? null,
        typeService: cuerpo?.typeService ?? "normal",
        productos: cuerpo?.productos ?? [],
        notes: cuerpo?.notes ?? "",
      });

      // 4) dryRun: se muestra sin enviar
      if (cuerpo?.dryRun) {
        json(res, 200, { ok: true, id, dryRun: true, accion: r.accion, payload, validacion: r.validacion });
        return;
      }

      const respuesta = await dropi.crearPedido(payload);
      const idDropi = respuesta?.objects?.id ?? respuesta?.objects?.order_id ?? null;
      let estadoLucidSales = Number(resumen?.estadoPedido) === 2;
      let avisoEstado = null;
      let pendienteConfirmar = false;
      let detalleRegistro = `Dropi #${idDropi ?? "confirmado"}; seguro=${payload.insurance}`;
      registrarConTienda(id, "subido", detalleRegistro);
      if (!estadoLucidSales) {
        const estadoActual = Number(resumen?.estadoPedido);
        if ([0, 3].includes(estadoActual)) {
          try {
            const cambio = await cambiarEstado({ cliente, id, estado: 2, soloDesde: [0, 3], tienda: tiendaDe(req) });
            estadoLucidSales = !cambio.noActualizado;
            avisoEstado = cambio.noActualizado ? cambio.msg : null;
            historial.registrar({
              ts: new Date().toISOString(),
              id: cambio.id,
              idPedido: cambio.idPedido,
              idEmpresa: cambio.idEmpresa,
              de: cambio.estadoAnterior,
              a: cambio.estadoNuevo,
              motivo: "Pedido creado en Dropi",
              origen: "dropi",
              usuario: usuarioDe(req),
              sinCambios: cambio.sinCambios,
              ok: true,
            });
          } catch (e) {
            pendienteConfirmar = true;
            avisoEstado = `Dropi confirmó la orden, pero LucidSales no pudo actualizarse a Confirmado: ${e?.message ?? e}. La subida automática lo reintenta sola en la próxima vuelta.`;
          }
        } else {
          avisoEstado = `Dropi confirmó la orden; se conservó el estado ${Number.isFinite(estadoActual) ? estadoActual : "desconocido"} de LucidSales para no retroceder el pedido.`;
        }
      }
      if (avisoEstado) detalleRegistro += `; ${avisoEstado}`;
      else if (estadoLucidSales) detalleRegistro += "; LucidSales Confirmado";
      registrarConTienda(id, pendienteConfirmar ? "subido-pendiente-confirmacion" : "subido", detalleRegistro);
      console.log(
        `[dropi] pedido #${resumen.idPedido || id}: SUBIDO -> ` +
          `${idDropi ?? "?"} (insurance=${payload.insurance})`,
      );
      json(res, 200, {
        ok: true,
        id,
        subido: true,
        idDropi,
        insurance: payload.insurance,
        estadoLucidSales: estadoLucidSales ? "Confirmado" : null,
        avisoEstado,
        respuesta,
        validacion: r.validacion,
      });
      return;
    }

    // ---- GET /api/dropi/sesion ----
    // Estado de la sesion de Dropi que ve la subida (ok / requiere-login /
    // requiere-captcha), desde cuando y si ya se aviso al admin.
    if (req.method === "GET" && ruta === "/api/dropi/sesion") {
      autorizar(req);
      json(res, 200, { ok: true, sesion: subida.sesion?.() ?? { estado: "desconocido" } });
      return;
    }

    // ---- POST /api/dropi/sesion  {localStorage:{...}} ----
    // El admin entra a Dropi en SU navegador, copia el localStorage de
    // app.dropi.co y lo pega en el panel: el servidor lo carga en su perfil y
    // comprueba que Dropi lo acepte. Contiene el token de sesion: no se guarda
    // en el historial ni se devuelve.
    if (req.method === "POST" && ruta === "/api/dropi/sesion") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req, 4 * 1024 * 1024);
      let datos = cuerpo?.localStorage ?? cuerpo;
      if (typeof datos === "string") {
        try {
          datos = JSON.parse(datos);
        } catch {
          throw new ErrorApi(400, "La sesión pegada no es JSON válido");
        }
      }
      if (!datos || typeof datos !== "object" || Array.isArray(datos)) {
        throw new ErrorApi(400, "La sesión pegada no tiene el formato esperado");
      }
      const r = await dropiNav.inyectarSesion(datos);
      if (r.ok) {
        subida.sesionRestablecida?.("panel");
        console.log(`[dropi] sesion actualizada desde el panel (${r.claves} claves) por ${usuarioDe(req) ?? "?"}`);
        json(res, 200, { ok: true, msg: r.detalle, sesion: subida.sesion?.() });
        return;
      }
      json(res, r.ocupado ? 409 : 400, { ok: false, msg: r.detalle, detalle: r.detalle, requiereCaptcha: Boolean(r.requiereCaptcha) });
      return;
    }

    // ---- GET /api/subida ----
    // Estado de la subida automatica: configuracion + ultimos pedidos tratados.
    if (req.method === "GET" && ruta === "/api/subida") {
      autorizar(req);
      const limite = url.searchParams.get("limite") ?? 30;
      json(res, 200, { ok: true, config: subida.config(), ultimos: subida.ultimos(limite) });
      return;
    }

    // ---- GET /api/subida/duplicados ----
    // ¿Se subio algo dos veces a Dropi? Revisa el historial de intentos y lo
    // subido: mismo pedido con dos subidas y mismo cliente+producto en pocos dias.
    if (req.method === "GET" && ruta === "/api/subida/duplicados") {
      autorizar(req);
      const u = new URL(req.url ?? "/", "http://localhost");
      json(res, 200, {
        ok: true,
        ...revisarDuplicados({
          intentos: registroIntentos?.todos?.() ?? [],
          procesados: subida.procesados?.() ?? {},
          dias: Number(u.searchParams.get("dias")) || 7,
        }),
      });
      return;
    }

    // ---- POST /api/subida/agotados/cancelar ----
    // { ids: [pedidos de LucidSales], motivo } -> los pasa a Cancelado en
    // LucidSales (producto sin stock en Dropi) y salen de agotados
    if (req.method === "POST" && ruta === "/api/subida/agotados/cancelar") {
      autorizar(req);
      const cuerpo = (await leerCuerpo(req)) ?? {};
      const ids = [...new Set((Array.isArray(cuerpo.ids) ? cuerpo.ids : []).map((x) => String(x ?? "").replace(/\D/g, "")).filter(Boolean))].slice(0, 300);
      if (!ids.length) throw new ErrorApi(400, "No llegó ningún pedido");
      const motivo = String(cuerpo.motivo ?? "").trim().slice(0, 200) || "Producto agotado en el proveedor";
      const quien = usuarioDe(req) ?? "";
      const resultados = [];
      for (const id of ids) {
        const previo = subida.estadoPedido?.(id);
        if (previo && previo.accion !== "sin-stock") {
          resultados.push({ id, ok: false, detalle: "ya no está agotado (se subió o cambió)" });
          continue;
        }
        try {
          const r = await cambiarEstado({ cliente, id, tienda: previo?.tienda ?? tiendaDe(req), estado: 1, motivo });
          historial.registrar({
            ts: new Date().toISOString(),
            id: r.id,
            idPedido: r.idPedido,
            idEmpresa: r.idEmpresa,
            de: r.estadoAnterior,
            a: r.estadoNuevo,
            motivo,
            origen: "agotados",
            usuario: quien,
            sinCambios: r.sinCambios,
            ok: true,
          });
          subida.canceladoSinStock?.(id, { quien, motivo });
          resultados.push({ id, ok: true, numero: r.idPedido });
        } catch (e) {
          resultados.push({ id, ok: false, detalle: e?.message ?? String(e) });
        }
      }
      const canceladas = resultados.filter((x) => x.ok).length;
      console.log(`[agotados] ${quien || "?"} canceló ${canceladas} de ${ids.length} pedido(s) sin stock`);
      json(res, 200, { ok: true, canceladas, resultados });
      return;
    }

    // ---- GET /api/subida/agotados ----
    // Productos agotados en Dropi con sus pedidos frenados; si la foto del
    // catalogo de anoche ya lo trae con stock, se avisa que repuso.
    if (req.method === "GET" && ruta === "/api/subida/agotados") {
      autorizar(req);
      const lista = subida.agotados?.() ?? [];
      let fecha = null;
      let foto = null;
      try {
        fecha = catalogo?.dias?.().at(-1) ?? null;
        foto = fecha ? await catalogo.dia(fecha) : null;
      } catch {
        foto = null;
      }
      json(res, 200, {
        ok: true,
        fotoCatalogo: fecha,
        productos: lista.map((g) => {
          const fila = foto && g.idDropi ? foto.get(Number(g.idDropi)) : null;
          return { ...g, stockCatalogo: fila ? fila[0] : foto ? 0 : null };
        }),
      });
      return;
    }

    // ---- GET /api/subida/pedido/:id ----
    // Ultimo veredicto de la subida automatica para un pedido: resultado,
    // intentos, detalle y el analisis de la IA (si paso por ella).
    const subidaPedido = ruta.match(/^\/api\/subida\/pedido\/([^/]+)$/);
    if (req.method === "GET" && subidaPedido) {
      autorizar(req);
      const id = decodeURIComponent(subidaPedido[1]);
      const registro = subida.estadoPedido?.(id) ?? null;
      json(res, 200, { ok: true, id, registro, maxIntentos: subida.config?.()?.maxIntentos ?? 2 });
      return;
    }

    // ---- PUT /api/subida/config ----
    // { automatico, cadaSegundos, estados[], tiendas[], dryRun, transportadoraId }
    if (req.method === "PUT" && ruta === "/api/subida/config") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const c = subida.configurar(cuerpo ?? {});
      console.log(
        `[subida] config -> automatico=${c.automatico} cada=${c.cadaSegundos}s ` +
          `dryRun=${c.dryRun} transportadora=${c.transportadoraId} estados=[${(c.estados ?? []).join(",")}]`,
      );
      json(res, 200, { ok: true, config: c });
      return;
    }

    // ---- POST /api/subida/parar ----
    // Detiene la subida en curso al terminar el pedido actual.
    if (req.method === "POST" && ruta === "/api/subida/parar") {
      autorizar(req);
      const r = subida.parar?.() ?? { ok: false, msg: "No disponible" };
      json(res, 200, { ...r, config: subida.config() });
      return;
    }

    // ---- GET /api/archivos/imagen?url= ----
    // Baja una imagen (p. ej. de Dropi) y la devuelve en JPG/PNG para que el
    // panel la suba a la biblioteca de LucidSales (no depende de Dropi).
    if (req.method === "GET" && ruta === "/api/archivos/imagen") {
      autorizar(req);
      if (!archivos?.descargarImagen) throw new ErrorApi(503, "La descarga de imágenes no está disponible");
      let img;
      try {
        img = await archivos.descargarImagen(url.searchParams.get("url") ?? "");
      } catch (e) {
        throw new ErrorApi(400, `No se pudo bajar la imagen: ${e?.message ?? e}`);
      }
      res.writeHead(200, { "content-type": img.tipo, "content-length": img.datos.length, "x-ext": img.ext, "cache-control": "no-store" });
      res.end(img.datos);
      return;
    }

    // ---- POST /api/archivos/convertir { urls } ----
    // Fotos por enlace (p. ej. de Dropi, en WEBP) -> JPG publico para WhatsApp.
    if (req.method === "POST" && ruta === "/api/archivos/convertir") {
      autorizar(req);
      if (!archivos?.convertirImagenes) throw new ErrorApi(503, "La conversión de imágenes no está disponible");
      const cuerpo = await leerCuerpo(req);
      const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0].trim();
      const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() || (/^(localhost|127\.)/.test(host) ? "http" : "https");
      const imagenes = await archivos.convertirImagenes(cuerpo?.urls, { base: `${proto}://${host}` });
      const n = imagenes.filter((x) => x.convertida).length;
      if (n) console.log(`[archivos] ${n} imagen(es) convertidas a JPG (por ${usuarioDe(req) ?? "?"})`);
      json(res, 200, { ok: true, imagenes });
      return;
    }

    // ---- POST /api/archivos: sube un archivo publico (imagen, video, audio, PDF) ----
    if (req.method === "POST" && ruta === "/api/archivos") {
      autorizar(req);
      if (!archivos) throw new ErrorApi(503, "La subida de archivos no está disponible");
      const r = await archivos.subir(req);
      console.log(`[archivos] ${usuarioDe(req) ?? "?"} subió ${r.tipo} (${Math.round(r.bytes / 1024)} KB)`);
      json(res, 200, { ok: true, ...r });
      return;
    }

    // ---- Segunda tienda en otro Lucid Bot ----
    //   GET  /api/bots-tienda               -> config (sin token), productos, historial
    //   PUT  /api/bots-tienda               { activo, nombre, token, cadaMin, filtrarZunto,
    //                                          productosNueva, exportZunto, exportNueva, camposTienda }
    //   POST /api/bots-tienda/leer          trae los productos del bot de Zunto (no escribe)
    //   POST /api/bots-tienda/sincronizar   sincroniza ya
    if (ruta === "/api/bots-tienda" || ruta.startsWith("/api/bots-tienda/")) {
      autorizar(req);
      if (!botsTienda) throw new ErrorApi(503, "La segunda tienda no está disponible");
      if (req.method === "GET" && ruta === "/api/bots-tienda") {
        json(res, 200, { ok: true, ...botsTienda.estado() });
        return;
      }
      if (req.method === "PUT" && ruta === "/api/bots-tienda") {
        const e = botsTienda.configurar((await leerCuerpo(req)) ?? {});
        console.log(`[bots-tienda] config -> activo=${e.activo} productos=${e.productosNueva.length} campos Zunto=${e.camposZunto} nueva=${e.camposNueva}`);
        json(res, 200, { ok: true, ...e });
        return;
      }
      // asigna un producto (por nombre) a una tienda; p. ej. al crearlo en el Creador IA
      if (req.method === "POST" && ruta === "/api/bots-tienda/asignar") {
        const b = (await leerCuerpo(req)) ?? {};
        json(res, 200, { ok: true, ...botsTienda.asignar(b.producto, b.tienda) });
        return;
      }
      // valores del bot de Zunto para llenar el formulario (no guarda nada)
      if (req.method === "POST" && ruta === "/api/bots-tienda/copiar-zunto") {
        json(res, 200, { ok: true, ...(await botsTienda.valoresZunto()) });
        return;
      }
      if (req.method === "POST" && (ruta === "/api/bots-tienda/leer" || ruta === "/api/bots-tienda/sincronizar")) {
        const soloTienda = new URL(req.url ?? "", "http://x").searchParams.get("solo") === "tienda";
        const r = await botsTienda.sincronizar({
          motivo: soloTienda ? `campos de la tienda (${usuarioDe(req) ?? "?"})` : `manual (${usuarioDe(req) ?? "?"})`,
          soloLeer: ruta.endsWith("/leer"),
          soloTienda,
        });
        json(res, 200, { ok: true, resultado: r, ...botsTienda.estado() });
        return;
      }
      throw new ErrorApi(404, "Ruta no encontrada");
    }

    // ---- Catalogo de Dropi (foto diaria para productos ganadores) ----
    //   GET  /api/catalogo            -> config, revision en curso, ultimas corridas
    //   PUT  /api/catalogo/config     { activo, hora, todo, diasGuardar }
    //   POST /api/catalogo/ejecutar   revisa ya (en segundo plano)
    //   POST /api/catalogo/parar
    //   GET  /api/catalogo/ganadores  ranking de ventas estimadas (caidas de stock)
    if (ruta === "/api/catalogo" || ruta.startsWith("/api/catalogo/")) {
      autorizar(req);
      if (!catalogo) throw new ErrorApi(503, "La revisión del catálogo no está disponible");
      if (req.method === "GET" && ruta === "/api/catalogo") {
        json(res, 200, { ok: true, ...catalogo.resumen() });
        return;
      }
      if (req.method === "PUT" && ruta === "/api/catalogo/config") {
        const c = catalogo.configurar((await leerCuerpo(req)) ?? {});
        console.log(`[catalogo] config -> activo=${c.activo} hora=${c.hora} todo=${c.todo} dias=${c.diasGuardar}`);
        json(res, 200, { ok: true, ...catalogo.resumen() });
        return;
      }
      if (req.method === "POST" && ruta === "/api/catalogo/ejecutar") {
        if (catalogo.resumen().enCurso) {
          json(res, 409, { ok: false, msg: "Ya se está revisando el catálogo." });
          return;
        }
        catalogo.ejecutar({ motivo: `manual (${usuarioDe(req) ?? "?"})` }).catch(() => {});
        json(res, 202, { ok: true, ...catalogo.resumen() });
        return;
      }
      // GET  /api/catalogo/precios          cambios de precio (no vistos; ?todas=1 todos)
      // POST /api/catalogo/precios/visto    { clave } (sin clave: todas)
      // POST /api/catalogo/precios/revisar  compara ya con la ultima foto
      if (ruta.startsWith("/api/catalogo/precios")) {
        if (!alertasPrecio) throw new ErrorApi(503, "Las alertas de precio no están disponibles");
        if (req.method === "GET" && ruta === "/api/catalogo/precios") {
          json(res, 200, alertasPrecio.lista({ todas: url.searchParams.get("todas") === "1" }));
          return;
        }
        if (req.method === "POST" && ruta === "/api/catalogo/precios/visto") {
          const cuerpo = (await leerCuerpo(req)) ?? {};
          json(res, 200, alertasPrecio.visto(cuerpo.clave ?? null));
          return;
        }
        if (req.method === "POST" && ruta === "/api/catalogo/precios/revisar") {
          json(res, 200, await alertasPrecio.revisar(null, { avisar: false }));
          return;
        }
      }
      // GET /api/catalogo/ganadores?dias=7&orden=unidades|constancia|ingreso&q=&categoria=&minDias=1&limite=100
      if (req.method === "GET" && ruta === "/api/catalogo/ganadores") {
        const q = Object.fromEntries(url.searchParams.entries());
        json(res, 200, await catalogo.ganadores(q));
        return;
      }
      if (req.method === "POST" && ruta === "/api/catalogo/parar") {
        const parado = catalogo.parar();
        json(res, 200, { ok: true, parado, ...catalogo.resumen() });
        return;
      }
      throw new ErrorApi(404, "Ruta del catálogo no encontrada");
    }

    // ---- stock de todos los productos (abre la ficha de cada uno en Dropi) ----
    // GET  /api/stock/productos          resultado y avance
    // POST /api/stock/productos/iniciar  arranca (en segundo plano)
    // POST /api/stock/productos/parar
    if (ruta === "/api/stock/productos" || ruta.startsWith("/api/stock/productos/")) {
      autorizar(req);
      if (!stockProductos) throw new ErrorApi(503, "La lectura de stock no está disponible");
      if (req.method === "GET" && ruta === "/api/stock/productos") {
        json(res, 200, stockProductos.estado());
        return;
      }
      if (req.method === "POST" && ruta === "/api/stock/productos/iniciar") {
        try {
          json(res, 200, await stockProductos.iniciar({ quien: usuarioDe(req) ?? "" }));
        } catch (e) {
          json(res, 200, { ok: false, detalle: e?.message ?? String(e) });
        }
        return;
      }
      if (req.method === "POST" && ruta === "/api/stock/productos/parar") {
        json(res, 200, stockProductos.parar());
        return;
      }
    }

    // ---- novedades de Dropi ----
    // GET  /api/novedades              lista (abiertas primero, por urgencia)
    // POST /api/novedades/sincronizar  las trae ya de Dropi
    // POST /api/novedades/aviso        (x-api-key) una orden entro en novedad:
    //      { order_id, novedad?, ... }  o una lista de esos
    // POST /api/novedades/cerrar       { id }
    if (ruta === "/api/novedades" || ruta.startsWith("/api/novedades/")) {
      autorizar(req);
      if (!novedades) throw new ErrorApi(503, "Las novedades no están disponibles");
      if (req.method === "GET" && ruta === "/api/novedades") {
        json(res, 200, novedades.lista());
        return;
      }
      if (req.method === "POST" && ruta === "/api/novedades/aviso") {
        const cuerpo = (await leerCuerpo(req)) ?? {};
        const avisos = Array.isArray(cuerpo) ? cuerpo : Array.isArray(cuerpo.data) ? cuerpo.data : [cuerpo];
        if (!avisos.length || avisos.length > 200) throw new ErrorApi(400, "Manda de 1 a 200 avisos");
        const resultados = [];
        for (const a of avisos) resultados.push(await novedades.recibir(a));
        const ok = resultados.every((r) => r.ok);
        json(res, ok ? 200 : 400, avisos.length === 1 && !Array.isArray(cuerpo) && !Array.isArray(cuerpo.data) ? resultados[0] : { ok, resultados });
        return;
      }
      // POST /api/novedades/releer  { id }  vuelve a leer la orden en Dropi
      if (req.method === "POST" && ruta === "/api/novedades/releer") {
        const cuerpo = (await leerCuerpo(req)) ?? {};
        json(res, 200, await novedades.releer(cuerpo.id));
        return;
      }
      if (req.method === "POST" && ruta === "/api/novedades/avisar") {
        const cuerpo = (await leerCuerpo(req)) ?? {};
        json(res, 200, await novedades.avisar(cuerpo.id));
        return;
      }
      // POST /api/novedades/resolver  { id, tipo: fecha|direccion|corregir|punto|devolucion, fecha?, direccion?, detalle? }
      if (req.method === "POST" && ruta === "/api/novedades/resolver") {
        const c = (await leerCuerpo(req)) ?? {};
        json(res, 200, await novedades.resolver(c.id, { tipo: c.tipo, fecha: c.fecha ?? "", direccion: c.direccion ?? "", detalle: c.detalle ?? "", quien: usuarioDe(req) ?? "" }));
        return;
      }
      // POST /api/novedades/aplicar  { id }  (la propuesta que armo Zunto)
      if (req.method === "POST" && ruta === "/api/novedades/aplicar") {
        const c = (await leerCuerpo(req)) ?? {};
        json(res, 200, await novedades.aplicarPropuesta(c.id, usuarioDe(req) ?? ""));
        return;
      }
      // POST /api/novedades/leer-respuesta  { id }  lee ya el chat del cliente
      if (req.method === "POST" && ruta === "/api/novedades/leer-respuesta") {
        const c = (await leerCuerpo(req)) ?? {};
        await novedades.revisarRespuesta(String(c.id ?? "").replace(/\D/g, ""));
        json(res, 200, { ok: true });
        return;
      }
      // GET/POST /api/novedades/config  { resolverSolo?, recordatorios? }
      if (ruta === "/api/novedades/config") {
        json(res, 200, novedades.config(req.method === "POST" ? ((await leerCuerpo(req)) ?? {}) : null));
        return;
      }
      // GET/POST /api/novedades/puntos  { agregar: "Depto | Municipio | Nombre | Dirección\n...", reemplazar?, quitar? }
      if (ruta === "/api/novedades/puntos") {
        if (req.method === "GET") {
          json(res, 200, novedades.puntos());
          return;
        }
        const c = (await leerCuerpo(req)) ?? {};
        json(res, 200, novedades.puntos({ agregar: typeof c.agregar === "string" ? c.agregar : null, reemplazar: c.reemplazar === true, quitar: Number.isInteger(c.quitar) ? c.quitar : null }));
        return;
      }
      if (req.method === "POST" && ruta === "/api/novedades/eliminar") {
        const cuerpo = (await leerCuerpo(req)) ?? {};
        json(res, 200, novedades.eliminar(cuerpo.ids ?? cuerpo.id));
        return;
      }
      if (req.method === "POST" && ruta === "/api/novedades/cerrar") {
        const cuerpo = (await leerCuerpo(req)) ?? {};
        json(res, 200, novedades.cerrar(cuerpo.id));
        return;
      }
      if (req.method === "POST" && ruta === "/api/novedades/sincronizar") {
        try {
          json(res, 200, await novedades.sincronizar());
        } catch (e) {
          json(res, 200, { ok: false, detalle: e?.message ?? String(e) });
        }
        return;
      }
    }

    // ---- POST /api/subida/dropi-ordenes ----
    // { ids: [ids de Dropi], accion: "revisar"|"cancelar"|"cancelar-y-subir",
    //   transportadora?, motivo?, confirmo }
    // POST /api/subida/dropi-ordenes/quitar  { ids: [ids de pedido de LucidSales] }
    // los quita de «volver a subir» (no se suben ni se reintentan)
    if (req.method === "POST" && ruta === "/api/subida/dropi-ordenes/quitar") {
      autorizar(req);
      const cuerpo = (await leerCuerpo(req)) ?? {};
      json(res, 200, subida.quitarResubida(cuerpo.ids ?? [], usuarioDe(req) ?? ""));
      return;
    }
    // GET: ultimas operaciones y como va la subida de cada pedido
    if (req.method === "GET" && ruta === "/api/subida/dropi-ordenes") {
      autorizar(req);
      json(res, 200, subida.operacionesDropi());
      return;
    }
    if (req.method === "POST" && ruta === "/api/subida/dropi-ordenes") {
      autorizar(req);
      const cuerpo = (await leerCuerpo(req)) ?? {};
      const accion = ["revisar", "cancelar", "cancelar-y-subir"].includes(cuerpo.accion) ? cuerpo.accion : "revisar";
      const r = await subida.operacionDropi({
        ids: cuerpo.ids,
        accion,
        transportadora: cuerpo.transportadora ?? null,
        transportadora2: cuerpo.transportadora2 ?? null,
        motivo: cuerpo.motivo ?? "",
        confirmo: cuerpo.confirmo === true,
        quien: usuarioDe(req) ?? "",
      });
      json(res, 200, r);
      return;
    }

    // ---- POST /api/subida/probar ----
    // Ejecuta una vuelta ahora mismo aunque este apagado.
    if (req.method === "POST" && ruta === "/api/subida/probar") {
      autorizar(req);
      const r = await subida.tick({ forzar: true });
      json(res, 200, { ok: r.ok, ...r });
      return;
    }

    // Solo reintenta un resultado incierto cuando un operador confirmó que
    // revisó Dropi y la orden no existe.
    if (req.method === "POST" && ruta === "/api/subida/reintentar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      if (cuerpo?.todos === true) {
        json(res, 200, subida.rearmarRevision());
        return;
      }
      // volver a subir pedidos que se cancelaron en Dropi
      if (Array.isArray(cuerpo?.revisarResubirDropi)) {
        json(res, 200, await subida.revisarResubidaDropi(cuerpo.revisarResubirDropi));
        return;
      }
      if (Array.isArray(cuerpo?.resubirDropi)) {
        if (cuerpo?.confirmoCancelados !== true) throw new ErrorApi(400, "Confirma la operación");
        const r = await subida.resubirDesdeDropi(cuerpo.resubirDropi, { quien: usuarioDe(req) ?? "" });
        console.log(`[subida] ${usuarioDe(req) ?? "?"} vuelve a subir ${r.resubidos} orden(es) canceladas en Dropi (sin validar)`);
        json(res, 200, r);
        return;
      }
      if (Array.isArray(cuerpo?.revisarResubir)) {
        json(res, 200, await subida.revisarResubida(cuerpo.revisarResubir));
        return;
      }
      if (Array.isArray(cuerpo?.resubir)) {
        const r = subida.resubir(cuerpo.resubir, { confirmoCancelados: cuerpo?.confirmoCancelados === true, quien: usuarioDe(req) ?? "", info: cuerpo?.info ?? null });
        console.log(`[subida] ${usuarioDe(req) ?? "?"} manda a volver a subir ${r.resubidos} pedido(s) cancelados en Dropi`);
        json(res, 200, r);
        return;
      }
      if (Array.isArray(cuerpo?.agotados)) {
        json(res, 200, subida.rearmarAgotados(cuerpo.agotados));
        return;
      }
      json(res, 200, subida.rearmar(cuerpo?.id, cuerpo?.confirmarNoCreado));
      return;
    }

    // ---- GET/PUT/DELETE /api/credenciales ----
    // El admin guarda el correo y la contraseña de LucidSales desde el panel
    // (sin tocar el .env): quedan en memoria ya y en credenciales.json para
    // cuando se reinicie. La respuesta NUNCA trae la contraseña.
    if (req.method === "GET" && ruta === "/api/credenciales") {
      autorizar(req);
      json(res, 200, { ok: true, ...cred.estado() });
      return;
    }

    if (req.method === "PUT" && ruta === "/api/credenciales") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const error = cred.validar(cuerpo?.email, cuerpo?.password);
      if (error) throw new ErrorApi(400, error);
      const estado = cred.guardar(cuerpo?.email, cuerpo?.password);
      cliente.reiniciar?.(); // que no siga con el token de antes
      console.log(`[credenciales] guardadas para ${estado.email}`);
      json(res, 200, { ok: true, ...estado });
      return;
    }

    if (req.method === "DELETE" && ruta === "/api/credenciales") {
      autorizar(req);
      cliente.reiniciar?.();
      json(res, 200, { ok: true, ...cred.borrar() });
      return;
    }

    // ---- GET/PUT/DELETE /api/llm/config  y  POST /api/llm/probar ----
    // La IA que lee los chats: API key, proveedor y modelo. La key nunca se
    // devuelve (solo enmascarada). PUT sin apiKey conserva la actual.
    if (req.method === "GET" && ruta === "/api/llm/config") {
      autorizar(req);
      json(res, 200, { ok: true, ...llmCfg.estado() });
      return;
    }
    if (req.method === "PUT" && ruta === "/api/llm/config") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const estado = llmCfg.guardar(cuerpo ?? {});
      console.log(`[llm] configuración guardada desde el panel: ${estado.proveedor} · ${estado.modelo} · ${estado.apiKeyVista} (por ${usuarioDe(req) ?? "?"})`);
      json(res, 200, { ok: true, ...estado });
      return;
    }
    if (req.method === "DELETE" && ruta === "/api/llm/config") {
      autorizar(req);
      json(res, 200, { ok: true, ...llmCfg.borrar() });
      return;
    }
    if (req.method === "POST" && ruta === "/api/llm/probar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const datos = llmCfg.vistaPrevia(cuerpo ?? {});
      const r = await probarLLM({ ...datos, timeoutMs: config.LLM_TIMEOUT_MS ?? 30000 });
      json(res, 200, { ok: r.ok, msg: r.detalle, ...r });
      return;
    }

    // ---- GET/PUT /api/dropi/productos  y  POST /api/dropi/productos/probar ----
    // Link del Google Sheets con el mapa producto -> link de Dropi.
    // ---- escritura en el sheet (Apps Script) y agregar un producto ----
    if (ruta === "/api/dropi/productos/escritura" || ruta === "/api/dropi/productos/agregar") {
      autorizar(req);
      if (!productosDropi?.agregar) throw new ErrorApi(503, "El sheet de productos no está montado en este servidor");
      if (ruta === "/api/dropi/productos/agregar" && req.method === "POST") {
        const cuerpo = await leerCuerpo(req);
        json(res, 200, await productosDropi.agregar(cuerpo ?? {}));
        return;
      }
      if (ruta === "/api/dropi/productos/escritura") {
        if (req.method === "GET") {
          json(res, 200, { ok: true, ...productosDropi.estado().escritura, codigo: productosDropi.codigoScript() });
          return;
        }
        if (req.method === "POST") {
          const cuerpo = await leerCuerpo(req);
          json(res, 200, await productosDropi.probarEscritura(cuerpo?.scriptUrl));
          return;
        }
        if (req.method === "PUT") {
          const cuerpo = await leerCuerpo(req);
          const e = await productosDropi.guardarEscritura(cuerpo?.scriptUrl ?? "");
          console.log(`[productosDropi] script de escritura ${e.escritura?.configurada ? "conectado" : "desconectado"} (por ${usuarioDe(req) ?? "?"})`);
          json(res, 200, { ok: true, ...e });
          return;
        }
      }
    }

    if (ruta === "/api/dropi/productos" || ruta === "/api/dropi/productos/probar") {
      autorizar(req);
      if (!productosDropi?.estado) throw new ErrorApi(503, "El sheet de productos no está montado en este servidor");
      if (req.method === "GET" && ruta === "/api/dropi/productos") {
        json(res, 200, { ok: true, ...productosDropi.estado() });
        return;
      }
      if (req.method === "PUT" && ruta === "/api/dropi/productos") {
        const cuerpo = await leerCuerpo(req);
        const e = await productosDropi.guardar(cuerpo?.link ?? "");
        console.log(`[productosDropi] sheet ${e.origen === "panel" ? "guardado desde el panel" : "vuelve al .env"} (por ${usuarioDe(req) ?? "?"})`);
        json(res, 200, { ok: true, ...e });
        return;
      }
      if (req.method === "POST" && ruta === "/api/dropi/productos/probar") {
        const cuerpo = await leerCuerpo(req);
        json(res, 200, await productosDropi.probar(cuerpo?.link));
        return;
      }
    }

    // ---- GET/PUT/DELETE /api/mapas/config  y  POST /api/mapas/probar ----
    // API key de Google Maps para el validador de direcciones (enmascarada).
    if (ruta === "/api/mapas/config") {
      autorizar(req);
      if (req.method === "GET") {
        json(res, 200, { ok: true, ...validador.estado() });
        return;
      }
      if (req.method === "PUT") {
        const cuerpo = await leerCuerpo(req);
        const estado = validador.guardar(cuerpo ?? {});
        console.log(`[mapas] API key guardada desde el panel: ${estado.apiKeyVista} (por ${usuarioDe(req) ?? "?"})`);
        json(res, 200, { ok: true, ...estado });
        return;
      }
      if (req.method === "DELETE") {
        json(res, 200, { ok: true, ...validador.borrar() });
        return;
      }
    }
    if (req.method === "POST" && ruta === "/api/mapas/probar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      json(res, 200, await validador.probar(cuerpo?.apiKey));
      return;
    }

    // ---- POST /api/pedidos/:id/direccion/validar  {direccion?} ----
    // Validador propio: formato colombiano + Google Maps en la ciudad del
    // pedido. `direccion` permite validar un texto editado antes de guardarlo.
    const validarDir = ruta.match(/^\/api\/pedidos\/([^/]+)\/direccion\/validar$/);
    if (req.method === "POST" && validarDir) {
      autorizar(req);
      const id = decodeURIComponent(validarDir[1]);
      const cuerpo = await leerCuerpo(req);
      const pedido = await cliente.obtenerPedido(id, tiendaDe(req));
      const resumen = resumenDePedido(pedido);
      let ciudad = "";
      let departamento = "";
      try {
        const ub = await interCliente.nombresDeIds({
          pais: resumen?.pais ?? 47,
          idDepartamento: resumen?.departamento,
          idCiudad: resumen?.ciudad,
        });
        ciudad = String(ub?.municipio ?? "");
        departamento = String(ub?.departamento ?? "");
      } catch (e) {
        console.warn("[direccion] no se pudo resolver la ciudad:", e?.message ?? e);
      }
      const direccion = typeof cuerpo?.direccion === "string" && cuerpo.direccion.trim() ? cuerpo.direccion : resumen?.direccion;
      const r = await validador.validar({ direccion, referencias: resumen?.referencias ?? "", ciudad, departamento });
      json(res, 200, { ok: true, id, ciudad, departamento, ...r });
      return;
    }

    // ---- POST /api/pedidos/:id/direccion  {direccion} ----
    // Guarda la direccion (p. ej. la corregida por el validador) en LucidSales.
    const guardarDir = ruta.match(/^\/api\/pedidos\/([^/]+)\/direccion$/);
    if (req.method === "POST" && guardarDir) {
      autorizar(req);
      const id = decodeURIComponent(guardarDir[1]);
      const cuerpo = await leerCuerpo(req);
      const nueva = String(cuerpo?.direccion ?? "").replace(/\s+/g, " ").trim();
      if (nueva.length < 5 || nueva.length > 250) {
        throw new ErrorApi(400, "La dirección debe tener entre 5 y 250 caracteres");
      }
      const pedido = await cliente.obtenerPedido(id, tiendaDe(req));
      const anterior = String(pedido?.Direccion ?? "");
      if (anterior.trim() === nueva) {
        json(res, 200, { ok: true, id, sinCambios: true, direccion: nueva, msg: "La dirección ya era esa" });
        return;
      }
      const body = construirBody(pedido);
      body.Direccion = nueva;
      const r = await cliente.actualizarPedido(body, Number(pedido?.idEmpresa) || undefined);
      console.log(`[direccion] pedido #${pedido?.idPedido ?? id}: dirección actualizada (por ${usuarioDe(req) ?? "?"})`);
      json(res, 200, { ok: true, id, direccion: nueva, anterior, msg: r?.msg || "Dirección actualizada" });
      return;
    }

    // ---- GET /api/asignacion?idEmpresa=... ----
    // Horarios de los usuarios, asignaciones de la tienda, quien esta en
    // turno ahora mismo y la hora del servidor (zona configurada).
    if (req.method === "GET" && ruta === "/api/asignacion") {
      autorizar(req);
      const idEmpresa = url.searchParams.get("idEmpresa") ?? "";
      exigirTienda(req, idEmpresa);
      json(res, 200, { ok: true, ...asig.estado(idEmpresa) });
      return;
    }

    // ---- PUT /api/asignacion/horario ----
    // {usuario, nombre?, horario:{activo,dias:[1..7],desde,hasta}}
    // horario null lo borra.
    if (req.method === "PUT" && ruta === "/api/asignacion/horario") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const usuario = String(cuerpo?.usuario ?? "").trim();
      const r = asig.ponerHorario(usuario, cuerpo?.horario ?? null, { nombre: cuerpo?.nombre });
      json(res, 200, { ok: true, usuario, ...r });
      return;
    }

    // ---- POST /api/asignacion/repartir ----
    // Reparte equitativamente: se le da cada pedido al usuario con menos
    // asignaciones (contando las que ya tiene).
    if (req.method === "POST" && ruta === "/api/asignacion/repartir") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      exigirTienda(req, cuerpo?.idEmpresa);
      const r = asig.repartir({
        usuarios: cuerpo?.usuarios,
        pedidos: cuerpo?.pedidos,
        // "manual" = asignacion explicita (no mira horarios)
        modo:
          cuerpo?.modo === "horario" || cuerpo?.modo === "manual" ? cuerpo.modo : "todos",
        reasignar: Boolean(cuerpo?.reasignar),
        idEmpresa: cuerpo?.idEmpresa,
        ahora: cuerpo?.ahora,
      });
      json(res, 200, { ok: true, ...r });
      return;
    }

    // ---- PUT /api/asignacion/config ----
    // Enciende/apaga el reparto automatico y ajusta modo, intervalo, tiendas
    // y estados. Se valida campo a campo; lo desconocido se ignora.
    if (req.method === "PUT" && ruta === "/api/asignacion/config") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const c = asig.setConfig(cuerpo ?? {});
      json(res, 200, { ok: true, config: c });
      return;
    }

    // ---- POST /api/asignacion/probar ----
    // Ejecuta UNA vuelta del reparto ahora mismo (aunque este apagado): sirve
    // para comprobar credenciales, horarios y cantidades sin esperar al
    // intervalo.
    if (req.method === "POST" && ruta === "/api/asignacion/probar") {
      autorizar(req);
      if (!reparto) throw new ErrorApi(503, "El reparto automatico no esta arrancado en este proceso");
      const r = await reparto.tick(undefined, { forzar: true });
      json(res, 200, {
        ok: r?.ok !== false,
        ...(r?.msg ? { msg: r.msg } : {}),
        resultado: r,
        config: asig.getConfig(),
        ultimo: asig.getUltimo(),
      });
      return;
    }

    // ---- DELETE /api/asignacion/pedido/:id ----
    const sinAsignar = ruta.match(/^\/api\/asignacion\/pedido\/([^/]+)$/);
    if (req.method === "DELETE" && sinAsignar) {
      autorizar(req);
      const r = asig.desasignar(decodeURIComponent(sinAsignar[1]));
      json(res, 200, { ok: true, ...r });
      return;
    }

    // ---- POST /api/asignacion/limpiar  {idEmpresa?} ----
    if (req.method === "POST" && ruta === "/api/asignacion/limpiar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      // un usuario del panel solo limpia SU tienda (sin id limpiaria todas)
      if (!req.__acceso?.interna && !cuerpo?.idEmpresa) throw new ErrorApi(400, "Indica la tienda (idEmpresa) a limpiar");
      exigirTienda(req, cuerpo?.idEmpresa);
      json(res, 200, { ok: true, ...asig.limpiar(cuerpo?.idEmpresa) });
      return;
    }

    // ---- GET /api/anuncios?dias=15&actualizar=1 ----
    // Rentabilidad de las campanas de Meta: gasto, compras, margen, ROI y la
    // accion sugerida por campana. Se cachea por dia (actualizar=1 lo fuerza).
    if (req.method === "GET" && ruta === "/api/anuncios") {
      autorizar(req);
      const a = analisisDatos(req);
      const dias = Number(url.searchParams.get("dias") ?? 15);
      const forzar = ["1", "true", "si"].includes(
        String(url.searchParams.get("actualizar") ?? "").toLowerCase(),
      );
      const datos = await a.datos({ dias, forzar });
      // de paso: si esta encendido el automatico, el traedor de ganancias de
      // pedidos corre una vez al dia (en segundo plano, sin frenar esto)
      try {
        a.gananciasAuto?.();
      } catch {
        /* el traedor es opcional: si falla, los datos del analisis sirven */
      }
      json(res, 200, { ok: true, ...datos });
      return;
    }

    // ---- POST /api/anuncios/actualizar  {dias?} ----
    if (req.method === "POST" && ruta === "/api/anuncios/actualizar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const a = analisisDatos(req);
      const datos = await a.datos({ dias: Number(cuerpo?.dias ?? 15), forzar: true });
      try {
        a.gananciasAuto?.();
      } catch {
        /* opcional */
      }
      json(res, 200, {
        ok: true,
        msg: "Datos actualizados desde Meta",
        generado: datos.generado,
        campanas: datos.totales.campanas,
      });
      return;
    }

    // ---- POST /api/anuncios/ganancia  {nombre, ganancia} ----
    // Corrige la ganancia promedio de un producto: no toca la cache de Meta,
    // el recalculo se hace al instante con los datos ya descargados.
    if (req.method === "POST" && ruta === "/api/anuncios/ganancia") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      try {
        json(res, 200, { ok: true, ...analisisDatos(req).guardarGanancia(cuerpo ?? {}) });
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- GET /api/anuncios/plan ----
    if (req.method === "GET" && ruta === "/api/anuncios/plan") {
      autorizar(req);
      json(res, 200, { ok: true, plan: analisisDatos(req).plan() });
      return;
    }

    // ---- POST /api/anuncios/plan  {id, hecho?, nota?} ----
    if (req.method === "POST" && ruta === "/api/anuncios/plan") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      try {
        json(res, 200, { ok: true, entrada: analisisDatos(req).marcarPlan(cuerpo ?? {}) });
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- GET /api/anuncios/csv?dias=15&vista=campanas ----
    if (req.method === "GET" && ruta === "/api/anuncios/csv") {
      autorizar(req);
      const dias = Number(url.searchParams.get("dias") ?? 15);
      const vista = String(url.searchParams.get("vista") ?? "campanas");
      if (!["campanas", "alertas", "productos"].includes(vista)) {
        throw new ErrorApi(400, `Vista invalida: ${vista} (campanas | alertas | productos)`);
      }
      const archivo = await analisisDatos(req).csv({ dias, vista });
      descarga(res, archivo.nombre, archivo.contenido);
      return;
    }

    // ---- GET /api/anuncios/ganancias ----
    // Traedor de ganancias desde los PEDIDOS de LucidSales: ajustes, si hay
    // una corrida en curso (el panel la sondea para pintar la barra) y el
    // ultimo resultado guardado.
    if (req.method === "GET" && ruta === "/api/anuncios/ganancias") {
      autorizar(req);
      json(res, 200, { ok: true, ...analisisDatos(req).estadoGanancias() });
      return;
    }

    // ---- POST /api/anuncios/ganancias  {dias?, forzar?, esperar?} ----
    // Pide la analitica de cada producto (ganancia esperada / pedidos) y la
    // deja en productos.json: nunca pisa la ganancia escrita a mano, solo
    // rellena las que estan en 0 con muestra suficiente. Responde enseguida
    // y el trabajo sigue en segundo plano (con `esperar` sale terminado).
    if (req.method === "POST" && ruta === "/api/anuncios/ganancias") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const a = analisisDatos(req);
      if (!a.estadoGanancias().disponible) {
        throw new ErrorApi(
          503,
          "Este servidor no tiene credenciales de LucidSales: no se pueden traer las ganancias de los pedidos",
        );
      }
      try {
        const estado = await a.traerGanancias({
          dias: cuerpo?.dias,
          forzar: cuerpo?.forzar !== false,
          esperar: Boolean(cuerpo?.esperar),
        });
        json(res, 200, { ok: true, ...estado });
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- POST /api/anuncios/ganancias/ajustes ----
    // {auto?, minPedidos?, tienda?, dias?} -> se guardan en el config del
    // espacio (compartido o del usuario, segun donde este trabajando).
    if (req.method === "POST" && ruta === "/api/anuncios/ganancias/ajustes") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      try {
        const ajustesGan = analisisDatos(req).gananciasAjustes(cuerpo ?? {});
        json(res, 200, { ok: true, ajustes: ajustesGan });
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- GET /api/anuncios/cuenta ----
    // Estado de la conexion de Meta de ESTE usuario: si tiene token propio,
    // que cuentas ve, la TRM y cuando vence. `enUso` es "propia" (conecto la
    // suya) o "ninguna"; "compartida" solo para integraciones sin usuario.
    if (req.method === "GET" && ruta === "/api/anuncios/cuenta") {
      autorizar(req);
      json(res, 200, { ok: true, ...analisis(req).estado() });
      return;
    }

    // ---- POST /api/anuncios/conectar  {token} ----
    // Valida el token contra /me, baja /me/adaccounts y lo guarda para el
    // usuario (sin elegir cuentas todavia: eso va en /cuentas).
    if (req.method === "POST" && ruta === "/api/anuncios/conectar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      try {
        const r = await analisis(req).conectar(cuerpo?.token);
        json(res, 200, { ok: true, msg: "Token validado", ...r });
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- POST /api/anuncios/cuentas  {cuentas[], trm?} ----
    if (req.method === "POST" && ruta === "/api/anuncios/cuentas") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      try {
        const r = analisis(req).guardarCuentas(cuerpo ?? {});
        json(res, 200, { ok: true, msg: "Cuentas guardadas", ...r });
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- POST /api/anuncios/desconectar  {borrar?} ----
    if (req.method === "POST" && ruta === "/api/anuncios/desconectar") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      const r = analisis(req).desconectar({ borrar: Boolean(cuerpo?.borrar) });
      json(res, 200, r);
      return;
    }

    // ---- POST /api/anuncios/productos/importar ----
    // Agrega al espacio los productos del catalogo de la tienda activa que
    // falten (con ganancia 0). No toca los que ya estaban.
    if (req.method === "POST" && ruta === "/api/anuncios/productos/importar") {
      autorizar(req);
      try {
        json(res, 200, { ok: true, ...(await analisisDatos(req).importarProductos()) });
      } catch (e) {
        if (e instanceof ErrorApi) throw e;
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- POST /api/anuncios/vincular  {campana, productos[]} ----
    if (req.method === "POST" && ruta === "/api/anuncios/vincular") {
      autorizar(req);
      const cuerpo = await leerCuerpo(req);
      try {
        json(res, 200, { ok: true, ...analisisDatos(req).vincular(cuerpo ?? {}) });
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- GET|POST /api/anuncios/entrega  {modo?, tasa?, contarSinEnvio?} ----
    if (ruta === "/api/anuncios/entrega" && (req.method === "GET" || req.method === "POST")) {
      autorizar(req);
      const a = analisisDatos(req);
      if (req.method === "GET") {
        json(res, 200, { ok: true, entrega: a.efectividad() });
        return;
      }
      const cuerpo = await leerCuerpo(req);
      try {
        json(res, 200, { ok: true, entrega: a.guardarEntrega(cuerpo ?? {}) });
      } catch (e) {
        throw new ErrorApi(400, e.message);
      }
      return;
    }

    // ---- GET /api/creador/topview/callback?code&state (vuelta de TopView) ----
    if (req.method === "GET" && ruta === "/api/creador/topview/callback") {
      const u = new URL(req.url ?? "/", "http://localhost");
      let destino = "/creador?topview=ok";
      try {
        if (!creador) throw new Error("El creador no está montado");
        const err = u.searchParams.get("error");
        if (err) throw new Error(u.searchParams.get("error_description") || `TopView respondió: ${err}`);
        const r = await creador.completarTopView(u.searchParams.get("state"), u.searchParams.get("code"));
        if (r?.creditos !== null && r?.creditos !== undefined) destino += `&creditos=${encodeURIComponent(r.creditos)}`;
      } catch (e) {
        destino = `/creador?topview=error&msg=${encodeURIComponent(String(e?.message ?? e).slice(0, 300))}`;
      }
      res.writeHead(302, { location: destino, "cache-control": "no-store" });
      res.end();
      return;
    }

    // ---- Creador de campanas IA (/api/creador/...) ----
    if (ruta.startsWith("/api/creador/")) {
      // dominio publico para las imagenes con el logo sobrepuesto
      archivos?.recordarOrigen?.(req);
      autorizar(req);
      if (!creador) throw new ErrorApi(503, "El creador de campañas no está montado en este servidor");
      const usuario = usuarioDe(req);
      if (!usuario) throw new ErrorApi(401, "El creador de campañas es por usuario: entra con tu usuario del panel");
      const c = creador.para(usuario, {
        llm: { base: config.LLM_BASE, modelo: config.LLM_MODELO, apiKey: config.LLM_API_KEY },
      });
      const m = ruta.match(/^\/api\/creador\/proyectos\/([a-z0-9_]+)(?:\/(planear|importar|generar|campana|activar|creativos|publicar))?$/i);
      const responder = async (fn) => {
        try {
          json(res, 200, { ok: true, ...(await fn()) });
        } catch (e) {
          if (e instanceof ErrorApi) throw e;
          throw new ErrorApi(400, e?.message ?? String(e));
        }
      };
      if (req.method === "GET" && ruta === "/api/creador/ajustes") return responder(() => c.ajustes());
      if (req.method === "POST" && ruta === "/api/creador/ajustes") {
        const cuerpo = await leerCuerpo(req);
        return responder(() => c.guardarAjustes(cuerpo ?? {}));
      }
      if (req.method === "GET" && ruta === "/api/creador/creditos") return responder(() => c.creditos());
      if (req.method === "POST" && ruta === "/api/creador/probar-ia") return responder(() => c.probarIA());
      // ficha del producto en Dropi (nombre, descripcion, lo que incluye, fotos)
      if (req.method === "POST" && ruta === "/api/creador/dropi-producto") {
        const cuerpo = await leerCuerpo(req);
        if (!dropiNavegador?.fichaProducto) throw new ErrorApi(503, "El navegador de Dropi no está disponible en este servidor");
        // solo el ID: Dropi necesita el nombre al final del link; se arma con el
        // nombre del producto en la foto del catalogo (si esta)
        let entrada = String(cuerpo?.url ?? "").trim();
        if (/^\d{3,12}$/.test(entrada) && catalogo?.fichas) {
          try {
            const nombre = (await catalogo.fichas())?.[entrada]?.[0];
            if (nombre) entrada = `https://app.dropi.co/dashboard/product-details/${entrada}/${slugDropi(nombre)}`;
          } catch {
            /* sin catalogo: va solo el id */
          }
        }
        const r = await dropiNavegador.fichaProducto(entrada);
        if (!r?.ok) throw new ErrorApi(r?.ocupado ? 409 : 400, r?.detalle ?? "No se pudo leer el producto de Dropi");
        json(res, 200, { ok: true, producto: r });
        return;
      }
      if (req.method === "POST" && ruta === "/api/creador/ficha-ia") {
        const cuerpo = await leerCuerpo(req);
        return responder(() => c.fichaIA({ producto: cuerpo?.producto ?? {}, precio: cuerpo?.precio, tienda: cuerpo?.tienda, buscarWeb: cuerpo?.buscarWeb ?? "corta" }));
      }
      if (req.method === "POST" && ruta === "/api/creador/topview/conectar") {
        // la vuelta tiene que llegar a ESTE dominio (zunto.store o localhost)
        const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0].trim();
        const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() || (/^(localhost|127\.)/.test(host) ? "http" : "https");
        const cuerpo = await leerCuerpo(req);
        // en desarrollo el panel va por otro puerto (Vite): se acepta su origen solo si es localhost
        const origen = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(String(cuerpo?.origen ?? "")) ? cuerpo.origen : `${proto}://${host}`;
        return responder(() => c.conectarTopView(`${origen}/api/creador/topview/callback`));
      }
      if (req.method === "POST" && ruta === "/api/creador/topview/completar") {
        const cuerpo = await leerCuerpo(req);
        return responder(() => c.completarTopViewPegado(cuerpo?.url));
      }
      if (req.method === "GET" && ruta === "/api/creador/paginas") return responder(() => c.paginas());
      if (req.method === "GET" && ruta === "/api/creador/proyectos") return responder(() => ({ proyectos: c.lista() }));
      if (req.method === "POST" && ruta === "/api/creador/proyectos") {
        const cuerpo = await leerCuerpo(req);
        return responder(() => ({ proyecto: c.crear(cuerpo ?? {}) }));
      }
      // descargas: un creativo (?c=img1) o todo el proyecto en .zip
      const mDesc = ruta.match(/^\/api\/creador\/proyectos\/([a-z0-9_]+)\/(descargar|zip)$/i);
      if (mDesc && req.method === "GET") {
        const u = new URL(req.url ?? "/", "http://localhost");
        let r;
        try {
          r = await c.archivos(mDesc[1], mDesc[2] === "descargar" ? u.searchParams.get("c") : null);
        } catch (e) {
          throw new ErrorApi(400, e?.message ?? String(e));
        }
        const unico = mDesc[2] === "descargar" ? r.archivos[0] : null;
        const datos = unico ? unico.datos : crearZip(r.archivos);
        const nombre = unico ? unico.nombre : `${r.base}-creativos.zip`;
        res.writeHead(200, {
          "content-type": unico ? unico.tipo ?? "application/octet-stream" : "application/zip",
          "content-length": datos.length,
          "content-disposition": `attachment; filename="${nombre.replace(/[^\w.-]/g, "_")}"`,
          "cache-control": "no-store",
        });
        res.end(datos);
        return;
      }
      if (m) {
        const [, id, accion] = m;
        if (!accion && req.method === "GET") return responder(() => ({ proyecto: c.get(id) }));
        if (!accion && req.method === "DELETE") return responder(() => c.borrar(id));
        if (req.method === "POST") {
          const cuerpo = await leerCuerpo(req);
          if (!accion) return responder(() => ({ proyecto: c.editar(id, cuerpo ?? {}) }));
          if (accion === "planear") return responder(() => ({ proyecto: c.planear(id) }));
          // plan pegado (JSON con el formato del plan): sin llamar a la IA
          if (accion === "importar") return responder(() => c.importarPlan(id, cuerpo?.json ?? cuerpo?.texto ?? ""));
          if (accion === "creativos") {
            // con idear: la IA escribe el prompt y el copy (de uno nuevo o de uno existente: cid)
            if (cuerpo?.idear) {
              return responder(() => ({
                proyecto: c.idearCreativo(id, { cid: cuerpo?.cid ?? null, tipo: cuerpo?.tipo, indicacion: cuerpo?.indicacion ?? "" }),
              }));
            }
            return responder(() => ({ proyecto: c.agregarCreativo(id, cuerpo?.tipo) }));
          }
          if (accion === "generar") return responder(async () => ({ proyecto: await c.generar(id, { ids: cuerpo?.ids ?? null, forzar: cuerpo?.forzar === true }) }));
          if (accion === "campana") return responder(() => ({ proyecto: c.crearCampana(id) }));
          if (accion === "publicar") {
            return responder(async () => ({ proyecto: await c.publicarEnPagina(id, { cid: cuerpo?.cid, texto: cuerpo?.texto }) }));
          }
          if (accion === "activar") {
            return responder(async () => ({ proyecto: await c.activar(id, { pausar: Boolean(cuerpo?.pausar) }) }));
          }
        }
      }
    }

    json(res, 404, { ok: false, msg: `Ruta no encontrada: ${req.method} ${ruta}` });
  }

  /** Atiende una peticion completa (panel estatico, API y errores). */
  function atender(req, res) {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    const paso = async () => {
      if (panel && (await panel.manejar(req, res, new URL(req.url ?? "/", "http://localhost")))) return;
      await manejar(req, res);
    };
    return paso().catch((err) => {
      const e = mensajeDeError(err);
      if (res.headersSent) return res.end();
      try {
        json(res, e.status ?? 500, {
          ok: false,
          msg: e.message,
          ...(e.detalle ? { detalle: e.detalle } : {}),
        });
      } catch {
        /* respuesta ya enviada */
      }
      if ((e.status ?? 500) >= 500) {
        console.error("[error]", e.status, e.message);
      }
    });
  }

  return { atender, apiKeyValida, json };
}

/** Servidor de UNA cuenta (como antes): lo usan las pruebas y el modo simple. */
export function crearServidor(opciones) {
  const m = crearManejador(opciones);
  return http.createServer((req, res) => void m.atender(req, res));
}
