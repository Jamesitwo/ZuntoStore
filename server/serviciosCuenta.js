import path from "node:path";
// Los servicios de UNA cuenta: su cliente de LucidSales, su subida a Dropi
// (con su propio perfil de navegador), su reparto, su Lucid Bot, su sheet de
// productos, su IA, su validador de direcciones, sus historiales y su clave
// de API. Todos leen y escriben solo en los archivos de esa cuenta.
import { crearClienteLucid } from "./lucidsales.js";
import { crearHistorial } from "./historial.js";
import { crearConversaciones } from "./conversacion.js";
import { crearClienteDropi } from "./dropi.js";
import { crearDropiNavegador } from "./dropiNavegador.js";
import { crearSubidaAutomatica } from "./subidaAutomatica.js";
import { crearExtractorLLM, crearLLMJson } from "./llm.js";
import { crearAsignacion } from "./asignacion.js";
import { crearCredenciales } from "./credenciales.js";
import { crearConfigLLM } from "./llmConfig.js";
import { crearValidadorDireccion } from "./validadorDireccion.js";
import { crearRepartoAutomatico } from "./repartoAutomatico.js";
import { crearEstadosEnvio } from "./estadosEnvio.js";
import { crearApiKeys } from "./apiKeys.js";
import { crearPedidosLucidBot } from "./pedidosLucidBot.js";
import { crearRegistroIntentos } from "./registroIntentos.js";
import { crearProductosDropi } from "./productosDropi.js";
import { crearLucidBotContactos } from "./lucidbotContactos.js";
import { cifrarArchivosEnClaro } from "./secretos.js";
import { crearAuditoria } from "./auditoria.js";
import { crearProgramados } from "./programados.js";
import { crearEtiquetas } from "./etiquetas.js";
import { crearCatalogoDropi } from "./catalogoDropi.js";
import { crearAlertasPrecio } from "./alertasPrecio.js";
import { crearDropiOrdenes } from "./dropiOrdenes.js";
import { crearNovedadesDropi } from "./novedadesDropi.js";
import { crearStockProductos } from "./stockProductos.js";
import { crearBotsTienda } from "./botsTienda.js";

/**
 * Turno del navegador de Dropi, compartido por TODAS las cuentas: un solo
 * Chromium trabaja a la vez. Si la siguiente subida es de otra cuenta, se
 * cierra el navegador de la anterior (el perfil y la sesion quedan en disco).
 */
export function crearTurnoDropi({ log = console } = {}) {
  let cola = Promise.resolve();
  let ultimo = null; // { cuenta, nav }
  return function conTurno(cuenta, nav, trabajo) {
    const paso = cola.then(async () => {
      if (ultimo && ultimo.cuenta !== cuenta) {
        await ultimo.nav.cerrar?.().catch((e) => log.warn?.("[dropi] no se pudo cerrar el navegador:", e?.message ?? e));
      }
      ultimo = { cuenta, nav };
      return trabajo();
    });
    // la cola sigue aunque un trabajo falle
    cola = paso.catch(() => {});
    return paso;
  };
}

/**
 * config: la configuracion de la cuenta (configDeCuenta)
 * inter: cliente de Interrapidisimo (compartido: son datos publicos)
 * turnoDropi: crearTurnoDropi() compartido
 */
export function crearServiciosCuenta({ cuenta, config, inter, turnoDropi = null }) {
  // con CLAVE_MAESTRA, las claves que sigan en claro quedan cifradas
  const cifrados = cifrarArchivosEnClaro([config.CREDENCIALES, config.LLM_CONFIG, config.MAPAS_CONFIG, config.LUCIDBOT_CONTACTOS_CONFIG]);
  if (cifrados) console.log(`[cifrado] cuenta ${cuenta.id}: ${cifrados} archivo(s) con claves quedaron cifrados`);
  const cliente = crearClienteLucid(config);
  const historial = crearHistorial(config.HISTORIAL);
  // chat de cada pedido: lo manda el bot y lo lee el agente de Dropi
  const conversacion = crearConversaciones(config.CONVERSACION);
  // credenciales que pueda haber guardado el panel (sino, las del .env)
  const credenciales = crearCredenciales({ ruta: config.CREDENCIALES, config });
  // clave/proveedor/modelo de la IA guardados desde el panel (sino, los del .env)
  const llmConfig = crearConfigLLM({ ruta: config.LLM_CONFIG, config });
  // validador de direcciones propio (formato + Google Maps)
  const validadorDireccion = crearValidadorDireccion({ ruta: config.MAPAS_CONFIG, config });
  const asignacion = crearAsignacion(config.ASIGNACION, {
    zona: config.TZ_ASIGNACION,
    // semilla de la configuracion del reparto (luego manda el panel/JSON)
    defecto: {
      automatico: config.REPARTO_AUTOMATICO,
      cadaSegundos: config.REPARTO_CADA,
      modo: "horario",
      tiendas: [],
      estados: [0],
    },
  });
  const reparto = crearRepartoAutomatico({ asignacion, cliente, config });
  const dropi = crearClienteDropi(config);
  // navegador real con la sesion de Dropi de ESTA cuenta (su propio perfil)
  const navPropio = crearDropiNavegador(config);
  const dropiNavegador = turnoDropi
    ? {
        ...navPropio,
        subirPedido: (datos) => turnoDropi(cuenta.id, navPropio, () => navPropio.subirPedido(datos)),
      }
    : navPropio;
  // mapa producto -> link de Dropi, mantenido en un Google Sheets (CSV)
  const productosDropi = crearProductosDropi({ url: config.DROPI_PRODUCTOS_CSV, ruta: config.DROPI_PRODUCTOS_CONFIG });
  const lucidBotContactos = crearLucidBotContactos({ ruta: config.LUCIDBOT_CONTACTOS_CONFIG });
  // segunda tienda en otro Lucid Bot: campos del bot copiados desde el de Zunto
  const botsTienda = crearBotsTienda({
    ruta: config.BOTS_TIENDA_CONFIG,
    rutaCache: config.BOTS_TIENDA_CACHE,
    tokenZunto: () => lucidBotContactos.tokenCuenta(),
  });
  // id de producto de LucidSales -> idProductoDropi -> dropiLink (del sheet).
  // Si falla, el error dice en QUE eslabon (para que el aviso sea accionable).
  const resolverProductoDropi = async (idProducto) => {
    const prod = await cliente.obtenerProducto(idProducto);
    const nombre = prod?.Nombre ?? prod?.nombre ?? `id ${idProducto}`;
    const idDropi = prod?.idProductoDropi ? String(prod.idProductoDropi).trim() : "";
    if (!idDropi || idDropi === "0") {
      throw new Error(`el producto «${nombre}» (id ${idProducto}) no tiene idProductoDropi en LucidSales: vincúlalo a Dropi en el catálogo`);
    }
    if (!productosDropi.listo) throw new Error("no está configurado el Google Sheets de productos (Ajustes → Subida a Dropi → Google Sheets de productos)");
    // (si no esta en la copia en memoria, buscar() baja el sheet otra vez)
    const fila = await productosDropi.buscar(idDropi, { idProducto });
    if (fila === undefined) throw new Error("no se pudo descargar el Google Sheets de productos (¿sigue compartido como CSV?)");
    if (!fila) throw new Error(`el idProductoDropi ${idDropi} de «${nombre}» no está en el Google Sheets (columna idProductoDropi)`);
    if (!fila.dropiLink) throw new Error(`en el Google Sheets la fila de ${idDropi} («${nombre}») no tiene dropiLink`);
    if (fila.linkNoCoincide) {
      throw new Error(
        `en el Google Sheets la fila de «${nombre}» tiene idProductoDropi ${idDropi} pero su dropiLink es de otro producto de Dropi (${fila.linkNoCoincide}): corrige la columna dropiLink`,
      );
    }
    if (fila.linkCorregido) {
      console.warn(
        `[productosDropi] «${nombre}»: el dropiLink de su fila es del producto ${fila.linkCorregido.idLink}, no del ${idDropi}; se usa el link de otra fila con ${idDropi}`,
      );
    }
    return fila.dropiLink;
  };
  const extraerLLM = crearExtractorLLM(config);
  // historial de intentos de subida por pedido (automaticos y manuales)
  const registroIntentos = crearRegistroIntentos({ ruta: config.INTENTOS });
  // pedidos con entrega para una fecha futura (los marca la IA o una persona)
  const programados = crearProgramados({ ruta: config.PROGRAMADOS });
  // etiquetas de pedidos (la subida pone la del motivo cuando no puede subir)
  const etiquetas = crearEtiquetas({ ruta: config.ETIQUETAS });
  const subidaAuto = crearSubidaAutomatica({
    cliente,
    conversacion,
    extraer: extraerLLM,
    dropiNav: dropiNavegador,
    asignacion,
    config,
    lucidBotContactos,
    ruta: config.SUBIDA_AUTO,
    // ciudad/depto de LucidSales (ids) -> nombres para el formulario de Dropi
    resolverUbicacion: async ({ pais, idDepartamento, idCiudad }) => {
      const ub = await inter.nombresDeIds({ pais, idDepartamento, idCiudad });
      return { departamento: ub.departamento, ciudad: ub.municipio ?? "" };
    },
    resolverProductoDropi,
    validadorDireccion,
    // oficinas de Inter del municipio: si la direccion del cliente es una,
    // el pedido va a esa oficina (por Coordinadora se devolveria)
    buscarOficinasInter: ({ ciudad, departamento }) => inter.oficinasCompletas({ municipio: ciudad, departamento }),
    intentos: registroIntentos,
    programados,
    etiquetas,
    alPrecioDropi: (info) => alertasPrecio?.registrar(info),
    // ordenes ya creadas en Dropi (cancelar / volver a subir), con la sesion del servidor
    dropiOrdenes: crearDropiOrdenes({
      obtenerSesion: () => (turnoDropi ? turnoDropi(cuenta.id, navPropio, () => navPropio.leerSesionApi()) : navPropio.leerSesionApi()),
      llamarEnNavegador: (ruta, op) =>
        turnoDropi ? turnoDropi(cuenta.id, navPropio, () => navPropio.llamarApi(ruta, op)) : navPropio.llamarApi(ruta, op),
    }),
  });
  // foto diaria del catalogo de Dropi (agente de productos ganadores): usa
  // el token de la sesion de esta cuenta, leido en su turno del navegador
  // cambios de precio de los productos que vendemos (despues de cada foto)
  let alertasPrecio = null;
  const catalogo = crearCatalogoDropi({
    vigilados: () => alertasPrecio?.vigilados() ?? new Set(),
    alTerminar: (dia) => alertasPrecio?.revisar(dia),
    dir: config.CATALOGO_DIR,
    obtenerSesion: () =>
      turnoDropi ? turnoDropi(cuenta.id, navPropio, () => navPropio.leerSesionApi()) : navPropio.leerSesionApi(),
  });
  alertasPrecio = crearAlertasPrecio({
    ruta: path.join(config.CATALOGO_DIR, "alertas-precio.json"),
    catalogo,
    productosDropi,
    notificar: (a) => lucidBotContactos.notificar(a),
  });
  // novedades de Dropi (ordenes en NOVEDAD): llegan por aviso (POST
  // /api/novedades/aviso) o con el boton "Traer ahora" del panel
  // stock de todos los productos del sheet, abriendo la ficha de cada uno
  const stockProductos = crearStockProductos({
    ruta: path.join(config.CATALOGO_DIR, "stock-productos.json"),
    productosDropi,
    leerFichas: (urls) =>
      turnoDropi ? turnoDropi(cuenta.id, navPropio, () => navPropio.leerFichasProductos(urls)) : navPropio.leerFichasProductos(urls),
  });
  const novedades = crearNovedadesDropi({
    ruta: path.join(config.CATALOGO_DIR, "novedades.json"),
    obtenerSesion: () =>
      turnoDropi ? turnoDropi(cuenta.id, navPropio, () => navPropio.leerSesionApi()) : navPropio.leerSesionApi(),
    llamarEnNavegador: (ruta, op) =>
      turnoDropi ? turnoDropi(cuenta.id, navPropio, () => navPropio.llamarApi(ruta, op)) : navPropio.llamarApi(ruta, op),
    enviarAviso: (a) => lucidBotContactos.enviarNovedad(a),
    // el aviso puede traer el id del pedido de LucidSales en vez de la orden de Dropi
    dropiDePedido: (id) => subidaAuto.ordenDropiDePedido(id),
    // lo que responde el cliente: su chat de Lucid Bot, leido por la IA
    leerChat: ({ telefono }) => lucidBotContactos.obtenerConversacion({ pedido: { telefono }, origen: "novedades" }),
    preguntarIA: crearLLMJson(config),
    validarDireccion: (d) => validadorDireccion.validar(d),
    avisoAutomatico: () => lucidBotContactos.novedadAuto(),
  });
  // clave de la API de ESTA cuenta (la variable API_KEY solo vale para la 1)
  const apiKeys = crearApiKeys({ ruta: config.APIKEY_CONFIG, claveEnv: config.API_KEY });
  // cuando llega un pedido, su id se guarda en el contacto de Lucid Bot
  const pedidosLucidBot = crearPedidosLucidBot({
    cliente,
    lucidBot: lucidBotContactos,
    tiendas: () => subidaAuto.tiendasARevisar(),
    ruta: config.LUCIDBOT_PEDIDOS,
  });
  const estadosEnvio = crearEstadosEnvio({ ruta: config.ENVIOS });
  // quien cambio que en la configuracion de esta cuenta
  const auditoria = crearAuditoria({ ruta: config.AUDITORIA });

  return {
    cuenta,
    config,
    cliente,
    historial,
    conversacion,
    credenciales,
    llmConfig,
    validadorDireccion,
    asignacion,
    reparto,
    dropiCliente: dropi,
    dropiNavegador,
    productosDropi,
    lucidBotContactos,
    resolverProductoDropi,
    registroIntentos,
    programados,
    etiquetas,
    subidaAuto,
    apiKeys,
    pedidosLucidBot,
    estadosEnvio,
    auditoria,
    catalogo,
    alertasPrecio,
    novedades,
    stockProductos,
    botsTienda,
    /** Arranca los trabajos automaticos (cada uno mira si esta encendido). */
    arrancar() {
      reparto.arrancar();
      subidaAuto.arrancar();
      pedidosLucidBot.iniciar();
      catalogo.arrancar();
      // los ids del sheet, para que la foto nocturna guarde su precio
      void alertasPrecio.iniciar();
      // novedades: avisos pendientes, respuestas, recordatorios y vencimientos
      novedades.arrancar(10);
      botsTienda.arrancar();
    },
    detener() {
      reparto.detener();
      subidaAuto.detener();
      pedidosLucidBot.detener();
      catalogo.detener();
      novedades.detener();
      botsTienda.detener();
    },
  };
}
