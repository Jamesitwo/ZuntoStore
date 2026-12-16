// Pruebas del nucleo del agente de Dropi: la parte determinista.
//   node --test   (o npm test dentro de server/)
//
// Aqui NO hay LLM ni red: se prueba la comparacion (producto, precio,
// direccion, confirmacion) y la decision de subir/frenar. La extraccion del
// chat se inyecta como funcion, que es exactamente como la usa el servidor.
import test from "node:test";
import assert from "node:assert/strict";
import {
  parsearPrecio,
  normalizarTexto,
  coincideProducto,
  coincidePrecio,
  coincideDireccion,
  validarPedido,
  decidir,
  ejecutarAgente,
  resumenDePedido,
  textoVariantes,
} from "../agente.js";

// ---------- parsearPrecio: formato colombiano ----------
test("parsearPrecio entiende el punto de miles colombiano", () => {
  assert.equal(parsearPrecio("84.900"), 84900);
  assert.equal(parsearPrecio("$ 84.900"), 84900);
  assert.equal(parsearPrecio("1.250.000"), 1250000);
});

test("parsearPrecio entiende decimales con coma", () => {
  assert.equal(parsearPrecio("84.900,50"), 84900.5);
  assert.equal(parsearPrecio("20790,5"), 20790.5);
});

test("parsearPrecio con formato ingles y numeros crudos", () => {
  assert.equal(parsearPrecio("84,900.50"), 84900.5);
  assert.equal(parsearPrecio("84900"), 84900);
  assert.equal(parsearPrecio(84900), 84900);
});

test("parsearPrecio devuelve null cuando no hay precio", () => {
  assert.equal(parsearPrecio(""), null);
  assert.equal(parsearPrecio("no se"), null);
  assert.equal(parsearPrecio(null), null);
});

// ---------- normalizarTexto ----------
test("normalizarTexto quita acentos y baja minusculas", () => {
  assert.equal(normalizarTexto("Medellín"), "medellin");
  assert.equal(normalizarTexto("  Cra. 92  "), "cra. 92");
});

// ---------- coincideProducto ----------
test("coincideProducto acepta la descripcion informal del chat", () => {
  const catalogo = ["Taladro Inalambrico 68V", "Perfume Eclaire 100ml"];
  assert.equal(coincideProducto("el taladro de 68", catalogo).ok, true);
  assert.equal(coincideProducto("el perfume ese", catalogo).ok, true);
});

test("coincideProducto rechaza otro producto", () => {
  const catalogo = ["Taladro Inalambrico 68V"];
  assert.equal(coincideProducto("una bicicleta roja", catalogo).ok, false);
});

test("coincideProducto sin nada en el chat no pasa", () => {
  assert.equal(coincideProducto("", ["Taladro"]).ok, false);
});

// ---------- coincidePrecio ----------
const RESUMEN = {
  total: "105.690",
  subtotal: "84.900",
  costoEnvio: "20.790,5",
  productos: [{ id: "1", nombre: "Taladro Inalambrico 68V", cantidad: 1, precio: 84900 }],
  direccion: "Carrera 92 #78b-02",
};

test("coincidePrecio suma el envío que se dijo en el chat (99.900 + 20.000 ≈ 120.000)", () => {
  const pedido = { total: "120000", subtotal: "120000" };
  // sin el envio no calza
  assert.equal(coincidePrecio(99900, pedido).ok, false);
  const r = coincidePrecio(99900, pedido, 0.01, { envio: 20000 });
  assert.equal(r.ok, true);
  assert.match(r.razon, /envío 20000/);
  // o con el total que dijo el bot en el resumen
  assert.equal(coincidePrecio(99900, pedido, 0.01, { total: 119900 }).ok, true);
  // un envio que no cuadra sigue frenando, y lo explica
  const malo = coincidePrecio(99900, { total: "150000", subtotal: "150000" }, 0.01, { envio: 20000 });
  assert.equal(malo.ok, false);
  assert.match(malo.razon, /con envío 20000: 119900/);
});

test("coincidePrecio acepta el total citado en el chat", () => {
  assert.equal(coincidePrecio("105.690", RESUMEN).ok, true);
});

test("coincidePrecio acepta el precio del producto sin envio", () => {
  assert.equal(coincidePrecio("84.900", RESUMEN).ok, true);
});

test("coincidePrecio rechaza un precio distinto", () => {
  const r = coincidePrecio("50.000", RESUMEN);
  assert.equal(r.ok, false);
  assert.match(r.razon, /el chat dice 50000/);
});

test("coincidePrecio sin precio en el chat no pasa", () => {
  assert.equal(coincidePrecio(null, RESUMEN).ok, false);
});

// ---------- coincideDireccion ----------
test("coincideDireccion acepta la misma direccion escrita distinto", () => {
  assert.equal(coincideDireccion("cra 92 #78b-02", "Carrera 92 #78b-02").ok, true);
});

test("coincideDireccion rechaza otra direccion", () => {
  assert.equal(coincideDireccion("calle 5 #1-2", "Carrera 92 #78b-02").ok, false);
});

// ---------- validarPedido / decidir ----------
test("validarPedido pasa cuando todo calza", () => {
  const v = validarPedido(RESUMEN, {
    producto: "el taladro de 68",
    cantidad: 1,
    precioAcordado: 105690,
    direccion: "cra 92 #78b-02",
    clienteConfirmo: true,
    entregaFutura: false,
  });
  assert.equal(v.ok, true);
  assert.equal(v.checks.length, 8);
  assert.equal(decidir(v).accion, "subir");
});

test("validarPedido frena si el precio no calza, pero senala todo", () => {
  const v = validarPedido(RESUMEN, {
    producto: "el taladro de 68",
    cantidad: 1,
    precioAcordado: 50000, // malo
    direccion: "cra 92 #78b-02",
    clienteConfirmo: true,
    entregaFutura: false,
  });
  assert.equal(v.ok, false);
  const d = decidir(v);
  assert.equal(d.accion, "frenar");
  assert.deepEqual(
    d.problemas.map((p) => p.campo),
    ["precio"],
  );
});

test("validarPedido frena si el cliente no confirmo", () => {
  const v = validarPedido(RESUMEN, {
    producto: "el taladro de 68",
    cantidad: 1,
    precioAcordado: 105690,
    direccion: "cra 92 #78b-02",
    clienteConfirmo: false,
    entregaFutura: false,
  });
  assert.equal(v.ok, false);
  assert.equal(decidir(v).accion, "frenar");
});

// ---------- ejecutarAgente con extractor inyectado (sin LLM) ----------
test("ejecutarAgente decide subir con un extractor que devuelve todo bien", async () => {
  const r = await ejecutarAgente({
    resumen: RESUMEN,
    mensajes: [],
    extraer: async () => ({
      producto: "Taladro Inalambrico 68V",
      cantidad: 1,
      precioAcordado: 84900,
      direccion: "Carrera 92 #78b-02",
      clienteConfirmo: true,
      entregaFutura: false,
      incertidumbre: [],
    }),
  });
  assert.equal(r.accion, "subir");
  assert.equal(r.extraido.cantidad, 1);
});

test("ejecutarAgente frena si el extractor no pudo leer nada", async () => {
  const r = await ejecutarAgente({
    resumen: RESUMEN,
    mensajes: [],
    extraer: async () => ({ incertidumbre: ["sin llave"] }),
  });
  assert.equal(r.accion, "frenar");
  assert.ok(r.problemas.length >= 3);
});

// ---------- resumenDePedido ----------
test("resumenDePedido lee los campos de LucidSales y las lineas de Json", () => {
  const p = {
    id: 3256175,
    idPedido: 88103337,
    Nombre: "Ana",
    Apellido: "Gomez",
    Movil: "+573001234567",
    Direccion: "Carrera 92 #78b-02",
    Referencias: "Porton azul",
    Total: "105.690",
    SubTotal: "84.900",
    CostoEnvio: "20.790,5",
    Json: JSON.stringify([{ product_id: "40242", name: "Taladro Inalambrico 68V", price: "84.900", quantity: 1 }]),
  };
  const r = resumenDePedido(p);
  assert.equal(r.cliente, "Ana Gomez");
  assert.equal(r.telefono, "+573001234567");
  assert.equal(r.productos.length, 1);
  assert.equal(r.productos[0].nombre, "Taladro Inalambrico 68V");
  assert.equal(r.productos[0].precio, 84900);
});

test("resumenDePedido tolera Json vacio o roto", () => {
  assert.deepEqual(resumenDePedido({ Total: "0" }).productos, []);
  assert.deepEqual(resumenDePedido({ Json: "no es json" }).productos, []);
});

test("cada verificacion lleva la cita del chat que dio la IA", async () => {
  const r = await ejecutarAgente({
    resumen: RESUMEN,
    mensajes: [],
    extraer: async () => ({
      producto: "Taladro Inalambrico 68V",
      cantidad: 1,
      precioAcordado: 84900,
      direccion: "Carrera 92 #78b-02",
      clienteConfirmo: true,
      entregaFutura: false,
      incertidumbre: [],
      evidencia: { precioAcordado: "BOT: queda en 84.900", clienteConfirmo: "CLIENTE: confirmo" },
    }),
  });
  const porCampo = Object.fromEntries(r.validacion.checks.map((c) => [c.campo, c]));
  assert.equal(porCampo.precio.evidencia, "BOT: queda en 84.900");
  assert.equal(porCampo.confirmacion.evidencia, "CLIENTE: confirmo");
  assert.equal(porCampo.direccion.evidencia, undefined);
  assert.equal(r.accion, "subir"); // la evidencia no cambia la decision
});

test("direccion del chat con ciudad y barrio antes coincide si la calle y los numeros son iguales", () => {
  assert.equal(
    coincideDireccion("Cundinamarca Bogotá Villa Andrea Kennedy Calle 51B Sur #82 C19 urbanización de casas", "Calle 51B Sur #82 C19, urbanización de casas").ok,
    true,
  );
  assert.equal(coincideDireccion("Kennedy Calle 51B Sur #82 C18", "Calle 51B Sur #82 C19").ok, false);
});

test("pedido repetido: sin segunda compra en el chat se frena por duplicado", async () => {
  const base = { producto: "Taladro", cantidad: 1, precioAcordado: 100000, direccion: "Calle 10 # 5-20", clienteConfirmo: true, entregaFutura: false, incertidumbre: [] };
  const resumen = { productos: [{ id: "1", nombre: "Taladro", cantidad: 1, precio: 100000 }], total: "100000", direccion: "Calle 10 # 5-20", estadoPedido: 0 };
  let contexto = null;
  const r = await ejecutarAgente({
    resumen,
    mensajes: [{ de: "cliente", texto: "quiero el taladro" }],
    extraer: async (_m, ctx) => ((contexto = ctx), { ...base, segundaCompra: false }),
    otrosPedidos: [{ id: 9, idPedido: 6105, producto: "Taladro", Total: "100000", subido: true }],
  });
  assert.match(contexto.otrosPedidos, /#6105.*YA se subio/);
  const dup = r.validacion.checks.find((c) => c.campo === "duplicado");
  assert.equal(dup.ok, false);
  assert.match(dup.detalle, /#6105/);
  // sin otros pedidos no hay chequeo de duplicado
  const r2 = await ejecutarAgente({ resumen, mensajes: [], extraer: async () => base });
  assert.equal(r2.validacion.checks.some((c) => c.campo === "duplicado"), false);
});

// ---------- corregimientos ----------
const EXTRAIDO_BIEN = {
  producto: "Taladro Inalambrico 68V",
  cantidad: 1,
  precioAcordado: 84900,
  direccion: "Carrera 92 #78b-02",
  clienteConfirmo: true,
  entregaFutura: false,
  incertidumbre: [],
};

test("corregimiento con nombre: sube y deja el corregimiento para buscarlo en Dropi", async () => {
  const r = await ejecutarAgente({
    resumen: RESUMEN,
    mensajes: [{ de: "cliente", texto: "vivo en el corregimiento de Rozo" }],
    extraer: async () => ({ ...EXTRAIDO_BIEN, corregimiento: "Rozo" }),
  });
  assert.equal(r.accion, "subir");
  assert.equal(r.extraido.corregimiento, "Rozo");
  const ch = r.validacion.checks.find((c) => c.campo === "corregimiento");
  assert.equal(ch.ok, true);
  assert.match(ch.detalle, /Rozo/);
});

test("dijo que vive en un corregimiento pero no se sabe cual: frena", async () => {
  const r = await ejecutarAgente({
    resumen: RESUMEN,
    mensajes: [{ de: "cliente", texto: "es en un corregimiento cerca" }],
    extraer: async () => ({ ...EXTRAIDO_BIEN, corregimiento: "" }),
  });
  assert.equal(r.accion, "frenar");
  assert.deepEqual(r.problemas.map((p) => p.campo), ["corregimiento"]);
});

test("sin corregimiento no aparece la verificacion", async () => {
  const r = await ejecutarAgente({ resumen: RESUMEN, mensajes: [], extraer: async () => EXTRAIDO_BIEN });
  assert.equal(r.validacion.checks.some((c) => c.campo === "corregimiento"), false);
});

// ---------- entrega futura vs tiempo normal de envio ----------
test("fecha pedida dentro del tiempo de envio: no es entrega futura, se sube ya", async () => {
  const { hoyColombia, sumarDias } = await import("../fechaEntrega.js");
  const r = await ejecutarAgente({
    resumen: RESUMEN,
    mensajes: [],
    diasEntrega: 5,
    extraer: async () => ({ ...EXTRAIDO_BIEN, entregaFutura: true, fechaEntregaSolicitada: "el jueves", fechaEntregaISO: sumarDias(hoyColombia(), 3) }),
  });
  assert.equal(r.accion, "subir");
  assert.equal(r.entrega, null);
  assert.match(r.validacion.checks.find((c) => c.campo === "entregaFutura").detalle, /dentro del tiempo normal de envío/);
});

test("fecha pedida mas alla del tiempo de envio: es entrega futura", async () => {
  const { hoyColombia, sumarDias } = await import("../fechaEntrega.js");
  const fecha = sumarDias(hoyColombia(), 9);
  const r = await ejecutarAgente({
    resumen: RESUMEN,
    mensajes: [],
    diasEntrega: 5,
    extraer: async () => ({ ...EXTRAIDO_BIEN, entregaFutura: true, fechaEntregaSolicitada: "en 9 dias", fechaEntregaISO: fecha }),
  });
  assert.equal(r.accion, "frenar");
  assert.equal(r.entrega.fecha, fecha);
});

test("producto con variantes: precio y cantidad salen de la variante", () => {
  const r = resumenDePedido({
    id: 7,
    Json: JSON.stringify([{ product_id: "87498", price: null, quantity: null, variations: [{ variation_id: "aDdr", price: 116900, quantity: 2 }] }]),
    producto: "Arbol De Navidad Plegable",
    Observaciones: JSON.stringify([{ desc: "Pedido creado por api" }, { desc: "2 x Árbol De Navidad Plegable - Copa: Blanca; Tamaño: 150 cm" }]),
    Total: "233800.00",
  });
  assert.deepEqual(r.productos, [
    { id: "87498", nombre: "Arbol De Navidad Plegable", cantidad: 2, precio: 116900, variante: { id: "aDdr", nombre: "Copa: Blanca; Tamaño: 150 cm" } },
  ]);
  assert.equal(textoVariantes(r), "2 x Copa: Blanca; Tamaño: 150 cm");
});

test("direccion: el chat trae nombre, barrio, ciudad y telefono de mas; el barrio esta en las referencias", () => {
  const chat = "Luis Arturo Arango manzana B casa 9 etapa 3 barrio el bunde Ibagué tolima, tel . 3151151258";
  assert.equal(coincideDireccion(chat, "Manzana B casa 9 etapa 3", { referencias: "El Bunde" }).ok, true);
  assert.equal(coincideDireccion(chat, "Manzana B casa 9 etapa 3").ok, true);
  // otro numero de casa no coincide
  assert.equal(coincideDireccion(chat, "Manzana B casa 8 etapa 3", { referencias: "El Bunde" }).ok, false);
  // otra manzana tampoco
  assert.equal(coincideDireccion(chat, "Manzana C casa 9 etapa 3", { referencias: "El Bunde" }).ok, false);
});

test("numero pegado («#3021»): no se frena aqui, el mapa decide como se separa", async () => {
  const r = await ejecutarAgente({
    resumen: { ...RESUMEN, direccion: "Carrera 110AA #3021, Primer piso, Barrio Nuevo" },
    mensajes: [],
    extraer: async () => ({ ...EXTRAIDO_BIEN, direccion: "Carrera 110AA #3021, Primer piso, Barrio Nuevo" }),
  });
  const ch = r.validacion.checks.find((c) => c.campo === "direccionValida");
  assert.equal(ch.ok, true);
  assert.match(ch.detalle, /número viene pegado.*Cra 110AA # 30-21/);
  assert.equal(r.direccionEnvio.numeroPegado, true);
  assert.equal(r.direccionInvalida, false);
});

test("producto con variante: el chat la nombra y coincide; si pide otra, no", () => {
  const cat = [{ nombre: "Arbol De Navidad Plegable", variante: { nombre: "Copa: Blanca; Tamaño: 150 cm" } }];
  assert.equal(coincideProducto("Árbol De Navidad Plegable (Copa: Blanca - Tamaño: 150 cm)", cat).ok, true);
  assert.equal(coincideProducto("arbol de navidad", cat).ok, true);
  const otra = coincideProducto("Árbol De Navidad Plegable blanca de 90 cm", cat);
  assert.equal(otra.ok, false);
  assert.match(otra.razon, /variante/);
  // sin variante: el chat con datos de mas sigue coincidiendo
  assert.equal(coincideProducto("Taladro Inalambrico 68V Dewalt con 2 baterias y maletin", ["Taladro Inalambrico 68V"]).ok, true);
});

// ---------- varios productos ----------
const DOS = {
  ...RESUMEN,
  total: "250000",
  productos: [
    { id: "1", nombre: "Taladro Inalambrico 68V", cantidad: 1, precio: 150000 },
    { id: "2", nombre: "Pulidora Dewalt", cantidad: 2, precio: 50000 },
  ],
};
const EXTRAIDO_DOS = {
  ...EXTRAIDO_BIEN,
  producto: "Taladro y pulidora",
  precioAcordado: 250000,
  productos: [
    { producto: "taladro 68v", cantidad: 1, precio: 150000 },
    { producto: "pulidora dewalt", cantidad: 2, precio: 100000 },
  ],
};

test("varios productos: cada linea coincide con el chat (producto, cantidad y precio) -> subir", async () => {
  const r = await ejecutarAgente({ resumen: DOS, mensajes: [], extraer: async () => EXTRAIDO_DOS });
  assert.equal(r.accion, "subir", JSON.stringify(r.problemas));
  assert.match(r.validacion.checks.find((c) => c.campo === "productos").detalle, /una orden de Dropi por cada uno/);
});

test("varios productos: si el chat no pide uno, o cambia la cantidad o el precio, frena", async () => {
  const sinUno = await ejecutarAgente({ resumen: DOS, mensajes: [], extraer: async () => ({ ...EXTRAIDO_DOS, productos: [EXTRAIDO_DOS.productos[0]] }) });
  assert.equal(sinUno.accion, "frenar");
  assert.match(sinUno.problemas.find((p) => p.campo === "producto").detalle, /no aparece: Pulidora Dewalt/);
  const otraCant = await ejecutarAgente({ resumen: DOS, mensajes: [], extraer: async () => ({ ...EXTRAIDO_DOS, productos: [EXTRAIDO_DOS.productos[0], { producto: "pulidora", cantidad: 1, precio: 50000 }] }) });
  assert.deepEqual(otraCant.problemas.map((p) => p.campo), ["cantidad"]);
  const otroPrecio = await ejecutarAgente({ resumen: DOS, mensajes: [], extraer: async () => ({ ...EXTRAIDO_DOS, productos: [EXTRAIDO_DOS.productos[0], { producto: "pulidora", cantidad: 2, precio: 80000 }] }) });
  assert.deepEqual(otroPrecio.problemas.map((p) => p.campo), ["precioLineas"]);
  const deMas = await ejecutarAgente({ resumen: DOS, mensajes: [], extraer: async () => ({ ...EXTRAIDO_DOS, productos: [...EXTRAIDO_DOS.productos, { producto: "lijadora", cantidad: 1, precio: null }] }) });
  assert.match(deMas.problemas.find((p) => p.campo === "producto").detalle, /pide además: lijadora/);
});

test("variante con medidas en otra unidad: 1,50 m es lo mismo que 150 cm", async () => {
  const { coincideProducto, medidasCm } = await import("../agente.js");
  assert.deepEqual(medidasCm("Verde, 1,50 m"), [150]);
  assert.deepEqual(medidasCm("Tamaño: 150 cm"), [150]);
  assert.deepEqual(medidasCm("1.5 metros y 90cm"), [150, 90]);
  const pedido = [{ nombre: "Arbol De Navidad Plegable", variante: { nombre: "Copa: Verde; Tamaño: 150 cm" } }];
  assert.equal(coincideProducto("Arbol De Navidad Plegable (Verde, 1,50 m)", pedido).ok, true);
  assert.equal(coincideProducto("Arbol De Navidad Plegable verde 1.5 metros", pedido).ok, true);
  // otra medida sigue frenando
  assert.equal(coincideProducto("Arbol De Navidad Plegable (Verde, 90 cm)", pedido).ok, false);
});

test("coincideProducto: un combo/kit del chat no pasa como la pieza sola", () => {
  const r = coincideProducto("COMBO Cargador 12V PRO KIT DE RACHES AMERICANO", [{ nombre: "Cargador 12V PRO" }]);
  assert.equal(r.ok, false);
  assert.match(r.razon, /combo/);
  // "+" también es un combo
  assert.equal(coincideProducto("Bateria 12V + kit de raches", [{ nombre: "Bateria 12V" }]).ok, false);
  // si el pedido también es el combo, pasa
  assert.equal(coincideProducto("COMBO Cargador 12V PRO KIT DE RACHES AMERICANO", [{ nombre: "Bateria de 12V + KIT DE RACHES" }]).ok, false, "otro combo distinto no calza por palabras");
  assert.equal(coincideProducto("Combo cargador 12v pro kit de raches", [{ nombre: "COMBO Cargador 12V PRO + Kit de Raches" }]).ok, true);
  // sin combo sigue como antes
  assert.equal(coincideProducto("cargador 12v", [{ nombre: "Cargador 12V PRO" }]).ok, true);
  assert.equal(coincideProducto("Pulverizadora Raptor + kit de raches", [{ nombre: "Pulverizadora Raptor + kit de raches" }]).ok, true);
});

test("coincideDireccion: «25_63» con guion bajo es «25-63» (la ciudad y el barrio de más no frenan)", () => {
  const r = coincideDireccion(
    "calle 26 A # 25_63 de pósito maderas YAYA, Villavicencio, Meta, Barrio Porvenir",
    "Calle 26 A # 25-63, Depósito Maderas YAYA",
    { referencias: "Porvenir" },
  );
  assert.equal(r.ok, true, r.razon);
  // otra placa sigue frenando
  assert.equal(coincideDireccion("calle 26 A # 25_64 deposito maderas yaya", "Calle 26 A # 25-63, Depósito Maderas YAYA").ok, false);
});

test("la IA sabe cuál es ESTE pedido (el chat puede tener varias compras)", async () => {
  let contexto = null;
  await ejecutarAgente({ resumen: RESUMEN, mensajes: [], extraer: async (_m, ctx) => ((contexto = ctx), EXTRAIDO_BIEN) });
  assert.equal(contexto.pedidoActual, "1 x Taladro Inalambrico 68V · total 105690");
});

test("precio: si el chat solo dio el total (con envío), se compara el total", async () => {
  const { coincidePrecio } = await import("../agente.js");
  let r = coincidePrecio(null, { total: "73900", subtotal: "73900" }, 0.01, { envio: 14000, total: 73900 });
  assert.equal(r.ok, true, r.razon);
  assert.match(r.razon, /no dio el precio del producto solo/);
  r = coincidePrecio(null, { total: "80000" }, 0.01, { envio: 14000, total: 73900 });
  assert.equal(r.ok, false);
  // sin precio ni total sigue sin entenderse
  assert.equal(coincidePrecio(null, { total: "73900" }).razon, "no se entendio el precio del chat");
});

test("manzana sin barrio en el pedido: vale el barrio que el cliente dio en el chat", async () => {
  const resumen = { ...RESUMEN, direccion: "Manzana G, lote uno", referencias: "" };
  const r = await ejecutarAgente({
    resumen,
    mensajes: [],
    extraer: async () => ({ ...EXTRAIDO_BIEN, direccion: "Manzana G, lote uno, barrio Las Flores", barrio: "Las Flores" }),
  });
  const dv = r.validacion.checks.find((c) => c.campo === "direccionValida");
  assert.equal(dv.ok, true, dv.detalle);
  assert.match(dv.detalle, /Mz G Lt 1, Barrio Las Flores/);
});

test("entrega futura: 'para 4 personas' no es una fecha; 'para el 4' sí", async () => {
  const { fechaFuturaEnTexto } = await import("../agente.js");
  assert.equal(fechaFuturaEnTexto("en santa marta para 4 personas"), null);
  assert.equal(fechaFuturaEnTexto("lo quiero para 2 unidades"), null);
  assert.equal(fechaFuturaEnTexto("lo necesito para el 4"), "lo necesito para el 4");
  assert.equal(fechaFuturaEnTexto("para el dia 15"), "para el dia 15");
  assert.equal(fechaFuturaEnTexto("para 20 de diciembre"), "para 20 de diciembre");
  assert.equal(fechaFuturaEnTexto("me lo mandan para el viernes"), "para el viernes");
  assert.equal(fechaFuturaEnTexto("para 4 personas, y entregar el lunes"), "entregar el lunes");
});

test("entrega futura: un «para el 30» de una conversación vieja no programa la compra de hoy", async () => {
  const { mensajesRecientes } = await import("../agente.js");
  const msgs = [
    { de: "cliente", ts: "2026-10-29 5:22am", texto: "lo pido ahorita que paguen para el 30" },
    { de: "cliente", ts: "2026-11-5 11:06am", texto: "si me llega una plata la llamo" },
    { de: "cliente", ts: "2026-11-22 2:45pm", texto: "me puede enviar uno" },
    { de: "cliente", ts: "2026-11-22 2:54pm", texto: "Sí, la dirección y todo está bien." },
  ];
  assert.deepEqual(mensajesRecientes(msgs).map((m) => m.ts), ["2026-11-22 2:45pm", "2026-11-22 2:54pm"]);
  // sin fechas legibles se usan todos
  assert.equal(mensajesRecientes([{ texto: "a" }, { texto: "b" }]).length, 2);
  // los de los ultimos 3 dias si cuentan
  assert.equal(mensajesRecientes([{ ts: "2026-11-20 9:00am" }, { ts: "2026-11-22 9:00am" }]).length, 2);
});

test("dirección con el tipo de vía pegado al número: «Cr125B#136-18» = «Cr. 125B #136-18»", async () => {
  const { coincideDireccion } = await import("../agente.js");
  assert.equal(coincideDireccion("Cr. 125B #136-18, Casa primer piso", "Cr125B#136-18 Casa primer piso", { referencias: "Suba Gaitana" }).ok, true);
  assert.equal(coincideDireccion("Cr. 125B #136-18", "Cr125B#136-19").ok, false);
});

test("dirección: el barrio con fecha («9 de Agosto») no cuenta como número de la dirección", async () => {
  const { coincideDireccion } = await import("../agente.js");
  assert.equal(coincideDireccion("Cll 3 # Cr 16-22B, casa en esquina", "Cll 3 # Cr 16-22B, barrio 9 de Agosto, casa en esquina, 9 de Agosto").ok, true);
  assert.equal(coincideDireccion("Calle 10 # 5-20", "Calle 10 # 5-20, barrio 20 de Julio").ok, true);
  // pero un numero distinto de la direccion si frena
  assert.equal(coincideDireccion("Cll 3 # 16-22", "Cll 3 # 16-24, barrio 9 de Agosto").ok, false);
});
