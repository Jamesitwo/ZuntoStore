import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cuerpoSolucion, decidir, fechaPermitida, leerPuntos, opcionPara, porDefecto, puntosDelMunicipio, rangoFechas, respuestaDelCliente, msDeFechaDropi } from "../novedadesAuto.js";
import { crearNovedadesDropi } from "../novedadesDropi.js";

const OPC = [
  { id: 2, descripcion: "Cambio de ciudad/población destino", id_componente: 2, nombre_componente: "FormularioDestinatario" },
  { id: 8, descripcion: "Devolución total del despacho", id_componente: 2, nombre_componente: "FormularioDestinatario" },
  { id: 12, descripcion: "Entrega en punto droop o en droop terminal", id_componente: 4, nombre_componente: "PuntosDroop" },
  { id: 13, descripcion: "Entregar en fecha asignada por remitente o destinatario", id_componente: 5, nombre_componente: "Calendario" },
  { id: 15, descripcion: "Entregar en nueva dirección", id_componente: 6, nombre_componente: "FormularioDireccion" },
  { id: 24, descripcion: "Completar / Corregir dirección", id_componente: 6, nombre_componente: "FormularioDireccion" },
];
// sabado 12/12/2026 10:00 en Colombia
const HOY = Date.parse("2026-12-12T10:00:00-05:00");

test("rango de fechas de Dropi y ajuste de la fecha pedida", () => {
  assert.deepEqual(rangoFechas(HOY), { min: "2026-12-13", max: "2026-12-17" });
  assert.deepEqual(fechaPermitida("2026-12-15", HOY), { fecha: "2026-12-15", ajustada: false });
  assert.deepEqual(fechaPermitida("2026-12-24", HOY), { fecha: "2026-12-17", ajustada: true });
  assert.equal(fechaPermitida("", HOY), null);
  assert.equal(msDeFechaDropi("2026-12-12 10:00:00"), HOY);
});

test("el cuerpo de la solución es igual al que manda Dropi", () => {
  assert.deepEqual(cuerpoSolucion(97615235, opcionPara("fecha", OPC), { fecha: "2026-12-16" }), {
    data: [{ order_id: 97615235, direccionConfirma: "", nombreConfirma: "", datosAdicionalDir: "", telefonoBaseConfirma: "", fechaConfirma: "2026-12-16", solution: "", essolucion: 1, tipocategoria: 0, selectValueConfirma: { id: 13, descripcion: "Entregar en fecha asignada por remitente o destinatario", id_componente: 5, nombre_componente: "Calendario" }, timeStart: "", timeEnd: "", location_url: null }],
  });
  const d = cuerpoSolucion(98683940, opcionPara("direccion", OPC), { direccion: "Calle 15 Bis No. 58-42", detalle: "confirma" }).data[0];
  assert.deepEqual([d.direccionConfirma, d.solution, d.fechaConfirma, d.selectValueConfirma.id], ["Calle 15 Bis No. 58-42", "confirma", "", 15]);
  const p = cuerpoSolucion(1, opcionPara("punto", OPC), { direccion: "Punto X - Cra 1 # 2-3", detalle: "no va" }).data[0];
  assert.deepEqual([p.direccionConfirma, p.solution, p.selectValueConfirma.id], ["Punto X - Cra 1 # 2-3", "", 12]);
  assert.equal(cuerpoSolucion(1, opcionPara("devolucion", OPC)).data[0].selectValueConfirma.id, 8);
});

test("puntos Drop pegados y por municipio", () => {
  const ps = leerPuntos("Departamento | Municipio | Nombre | Dirección\nAntioquia | Bello | Drop Niquía | Cra 50 # 40-10\nCundinamarca\tSoacha\tDrop Soacha\tCalle 13 # 7-20\nmal");
  assert.equal(ps.length, 2);
  assert.equal(puntosDelMunicipio(ps, "BELLO", "Antioquia")[0].nombre, "Drop Niquía");
  assert.equal(puntosDelMunicipio(ps, "Bello", "Cundinamarca").length, 0);
});

test("respuesta del cliente: lo que escribe después de la plantilla", () => {
  const r = respuestaDelCliente([
    { de: "cliente", texto: "hola quiero el taladro" },
    { de: "bot", texto: "Hola Juan, te escribimos por tu pedido. La transportadora nos reportó lo siguiente: ..." },
    { de: "cliente", texto: "tráiganlo el martes" },
  ]);
  assert.deepEqual(r.mensajes.map((m) => m.texto), ["tráiganlo el martes"]);
  assert.equal(respuestaDelCliente([{ de: "cliente", texto: "hola" }]).plantilla, false);
});

test("decidir con lo que entendió la IA", () => {
  const f = { tipo: "ausente", opciones: OPC };
  assert.deepEqual(decidir({ intencion: "fecha", fechaISO: "2026-12-15", seguro: true }, f, HOY), { accion: "resolver", tipo: "fecha", fecha: "2026-12-15", motivo: "" });
  assert.equal(decidir({ intencion: "fecha", fechaISO: "2026-12-30", seguro: true }, f, HOY).fecha, "2026-12-17");
  assert.equal(decidir({ intencion: "direccion", direccion: "Calle 52 # 48-20", seguro: true }, { tipo: "direccion", opciones: OPC }, HOY).tipo, "corregir");
  assert.equal(decidir({ intencion: "punto", seguro: true }, f, HOY).accion, "punto");
  assert.equal(decidir({ intencion: "punto", seguro: true }, { tipo: "ausente", opciones: OPC.filter((o) => o.id !== 12) }, HOY).accion, "revisar");
  assert.equal(decidir({ intencion: "devolucion", frase: "ya no lo quiero, devuélvanlo", seguro: true }, f, HOY).tipo, "devolucion");
  assert.equal(decidir({ intencion: "devolucion", seguro: true }, f, HOY).accion, "revisar", "sin la frase del cliente no hay devolución");
  assert.equal(decidir({ intencion: "fecha", fechaISO: "2026-12-15", seguro: false }, f, HOY).accion, "revisar");
  assert.equal(decidir({ intencion: "asesor", seguro: true }, f, HOY).accion, "revisar");
  assert.equal(decidir({ intencion: "nada" }, f, HOY).accion, "esperar");
});

test("sin respuesta: fecha/ausente se vuelve a ofrecer mañana; dirección queda para revisar", () => {
  assert.deepEqual(porDefecto({ tipo: "ausente", opciones: OPC }, HOY), { accion: "resolver", tipo: "fecha", fecha: "2026-12-13", motivo: "sin respuesta: se vuelve a ofrecer mañana" });
  assert.equal(porDefecto({ tipo: "direccion", opciones: OPC }, HOY).accion, "revisar");
  assert.equal(porDefecto({ tipo: "cancelado", opciones: OPC }, HOY).accion, "revisar", "nunca devolución sin que el cliente la pida");
});

function armar({ chat = [], ia = null, resolverSolo = true, valida = "valida", hora = HOY } = {}) {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nov2-")), "n.json");
  const posts = [];
  const avisos = [];
  let t = hora;
  const n = crearNovedadesDropi({
    ruta,
    log: {},
    ahora: () => t,
    obtenerSesion: async () => ({ ok: true, token: "t" }),
    fetchImpl: async (u, o) => {
      if (o?.method === "POST") {
        posts.push(JSON.parse(o.body));
        return new Response(JSON.stringify({ isSuccess: true, message: "Novedades reportadas con éxito!" }));
      }
      return new Response(JSON.stringify({ isSuccess: true, objects: { id: 98683940, shipping_guide: "9936", distribution_company: { name: "COORDINADORA" }, name: "Juan", phone: "573001112233", city: "BELLO", state: "ANTIOQUIA", dir: "Cra 1", history_new_orders: [{ id: 7, novedad: "Se visita, no se logra entrega", created_at: "2026-12-12 08:00:00", solution_list: OPC }] } }));
    },
    enviarAviso: async (a) => (avisos.push(a), { ok: true }),
    avisoAutomatico: () => true,
    leerChat: async () => ({ ok: true, mensajes: chat }),
    preguntarIA: async () => (ia ? { ok: true, json: ia } : { ok: true, json: { intencion: "nada" } }),
    validarDireccion: async () => ({ veredicto: valida, resumen: "x", sugerida: null }),
  });
  n.config({ resolverSolo });
  return { n, posts, avisos, avanzar: (h) => (t += h * 3600000), get t() { return t; } };
}
const PLANTILLA = { de: "bot", texto: "Hola Juan, te escribimos por tu pedido. La transportadora nos reportó lo siguiente: fueron a entregarlo" };

test("resolver solo: el cliente pide otra fecha y se manda a Dropi", async () => {
  const x = armar({ chat: [PLANTILLA, { de: "cliente", texto: "el martes porfa" }], ia: { intencion: "fecha", fechaISO: "2026-12-15", seguro: true, resumen: "martes" } });
  await x.n.recibir({ order_id: 98683940 });
  assert.equal(x.avisos.length, 1, "se le avisó al llegar");
  await x.n.trabajar();
  assert.equal(x.posts.length, 1);
  assert.equal(x.posts[0].data[0].fechaConfirma, "2026-12-15");
  const f = x.n.lista().filas[0];
  assert.deepEqual([f.estado, f.solucion.tipo, f.solucion.quien], ["solucionada", "fecha", "Zunto (automático)"]);
});

test("sin resolver solo: queda la propuesta y se aplica con el botón", async () => {
  const x = armar({ resolverSolo: false, chat: [PLANTILLA, { de: "cliente", texto: "mi dirección es Calle 52 # 48-20" }], ia: { intencion: "direccion", direccion: "Calle 52 # 48-20", referencias: "casa azul", seguro: true } });
  await x.n.recibir({ order_id: 98683940 });
  await x.n.trabajar();
  assert.equal(x.posts.length, 0);
  const f = x.n.lista().filas[0];
  assert.equal(f.estado, "propuesta");
  assert.equal(f.propuesta.direccion, "Calle 52 # 48-20");
  const r = await x.n.aplicarPropuesta(98683940, "ana");
  assert.equal(r.ok, true);
  assert.equal(x.posts[0].data[0].selectValueConfirma.id, 15);
  assert.match(x.posts[0].data[0].solution, /casa azul/);
});

test("dirección nueva que no valida: queda para revisar, no se manda", async () => {
  const x = armar({ valida: "invalida", chat: [PLANTILLA, { de: "cliente", texto: "calle 999" }], ia: { intencion: "direccion", direccion: "calle 999", seguro: true } });
  await x.n.recibir({ order_id: 98683940 });
  await x.n.trabajar();
  assert.equal(x.posts.length, 0);
  assert.equal(x.n.lista().filas[0].estado, "revisar");
});

test("sin respuesta: recordatorios a las 4 h y 12 h; cerca del vencimiento se vuelve a ofrecer mañana", async () => {
  const x = armar({ chat: [PLANTILLA] });
  await x.n.recibir({ order_id: 98683940 });
  x.avanzar(4);
  await x.n.trabajar();
  assert.equal(x.avisos.length, 2, "recordatorio a las 4 h");
  x.avanzar(1);
  await x.n.trabajar();
  assert.equal(x.avisos.length, 2);
  x.avanzar(7); // 12 h -> 22:00, de noche no se escribe
  await x.n.trabajar();
  assert.equal(x.avisos.length, 2, "de noche no");
  x.avanzar(10); // 08:00 del dia siguiente
  await x.n.trabajar();
  assert.equal(x.avisos.length, 3, "recordatorio a las 8 a. m.");
  x.avanzar(19); // 08:00+19 = 46 h desde la novedad (quedan 2 h)
  await x.n.trabajar();
  assert.equal(x.posts.length, 1);
  assert.equal(x.posts[0].data[0].selectValueConfirma.id, 13);
});

test("punto Drop: usa el único punto del municipio", async () => {
  const x = armar({ chat: [PLANTILLA, { de: "cliente", texto: "lo recojo en un punto" }], ia: { intencion: "punto", seguro: true } });
  x.n.puntos({ agregar: "Antioquia | Bello | Drop Niquía | Cra 50 # 40-10" });
  await x.n.recibir({ order_id: 98683940 });
  await x.n.trabajar();
  assert.equal(x.posts[0].data[0].direccionConfirma, "Drop Niquía - Cra 50 # 40-10");
  assert.equal(x.posts[0].data[0].selectValueConfirma.id, 12);
});

test("resolver a mano valida la fecha contra el rango de Dropi", async () => {
  const x = armar();
  await x.n.recibir({ order_id: 98683940 });
  assert.match((await x.n.resolver(98683940, { tipo: "fecha", fecha: "2026-12-30" })).detalle, /entre 2026-12-13 y 2026-12-17/);
  assert.equal((await x.n.resolver(98683940, { tipo: "devolucion" })).ok, true);
  assert.equal(x.posts[0].data[0].selectValueConfirma.id, 8);
});
