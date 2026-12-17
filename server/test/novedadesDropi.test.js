import test from "node:test";
import assert from "node:assert/strict";
import { clasificarNovedad, sugerirSolucion, ultimaNovedad } from "../novedadesDropi.js";

const OPC = [
  { id: 2, descripcion: "Cambio de ciudad/población destino", id_componente: 2 },
  { id: 8, descripcion: "Devolución total del despacho", id_componente: 2 },
  { id: 12, descripcion: "Entrega en punto droop o en droop terminal", id_componente: 4 },
  { id: 13, descripcion: "Entregar en fecha asignada por remitente o destinatario", id_componente: 5 },
  { id: 15, descripcion: "Entregar en nueva dirección", id_componente: 6 },
  { id: 24, descripcion: "Completar / Corregir dirección", id_componente: 6 },
];

test("clasifica las novedades de la transportadora", () => {
  assert.equal(clasificarNovedad("No se localiza direccion del destinatario"), "direccion");
  assert.equal(clasificarNovedad("Destinatario no cancela el recaudo, solicita la entrega en una fecha posterior"), "fecha");
  assert.equal(clasificarNovedad("Se visita, no se logra entrega"), "ausente");
  assert.equal(clasificarNovedad("Pedido cancelado"), "cancelado");
  assert.equal(clasificarNovedad("Sector de la poblacion de destino que no se cubre"), "cobertura");
  assert.equal(clasificarNovedad("algo raro"), "otro");
});

test("sugiere solo entre las soluciones que Dropi permite; punto Drop si está", () => {
  assert.equal(sugerirSolucion("direccion", OPC).principal.id, 24);
  assert.equal(sugerirSolucion("fecha", OPC).principal.id, 13);
  assert.equal(sugerirSolucion("cancelado", OPC).principal, null, "la devolución nunca se sugiere");
  assert.equal(sugerirSolucion("direccion", OPC).puntoDrop.id, 12);
  const sinDrop = OPC.filter((o) => o.id !== 12);
  assert.equal(sugerirSolucion("cobertura", sinDrop).principal.id, 2);
  assert.equal(sugerirSolucion("direccion", sinDrop).puntoDrop, null);
});

test("lee la última novedad del detalle de Dropi", () => {
  const n = ultimaNovedad({ history_new_orders: [{ id: 1, novedad: "vieja" }, { id: 2, novedad: "No se localiza direccion", created_at: "2026-12-01 11:15:00", solution_list: JSON.stringify(OPC) }] });
  assert.deepEqual([n.idNovedad, n.texto, n.solucionada, n.opciones.length], [2, "No se localiza direccion", false, 6]);
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crearNovedadesDropi } from "../novedadesDropi.js";

test("aviso por API: lee el detalle en Dropi y queda en la lista", async () => {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nov-")), "n.json");
  const pedidas = [];
  const n = crearNovedadesDropi({
    ruta,
    log: {},
    obtenerSesion: async () => ({ ok: true, token: "t" }),
    fetchImpl: async (u) => {
      pedidas.push(u);
      return new Response(JSON.stringify({ isSuccess: true, objects: { id: 98683940, shipping_guide: "9936", distribution_company: { name: "COORDINADORA" }, name: "Ana", surname: "Ruiz", phone: "573001112233", history_new_orders: [{ id: 7, novedad: "No se localiza direccion del destinatario", created_at: "2026-12-11 10:00:00", solution_list: OPC }] } }));
    },
  });
  const r = await n.recibir({ order_id: "98683940" });
  assert.deepEqual([r.ok, r.nueva, r.tipo, r.completa], [true, true, "direccion", true]);
  assert.match(pedidas[0], /myorders\/v2\/98683940/);
  const f = n.lista().filas[0];
  assert.deepEqual([f.cliente, f.telefono, f.sugerida.principal.id, f.origen], ["Ana Ruiz", "3001112233", 24, "aviso"]);
  assert.equal((await n.recibir({ order_id: 98683940 })).nueva, false);
  assert.equal((await n.recibir({})).ok, false);
});

test("aviso por API sin sesión de Dropi: se guarda con el texto del aviso", async () => {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nov-")), "n.json");
  const n = crearNovedadesDropi({ ruta, log: {}, obtenerSesion: async () => ({ ok: false, detalle: "sin sesion" }) });
  const r = await n.recibir({ order_id: 12345678, novedad: "Destinatario no cancela el recaudo" });
  assert.deepEqual([r.ok, r.completa, r.tipo], [true, false, "fecha"]);
  assert.equal(n.lista().filas[0].pendienteDetalle, true);
});

import { textoParaCliente } from "../novedadesDropi.js";

test("texto simple para {{2}} de la plantilla", () => {
  assert.equal(textoParaCliente("direccion"), "no lograron encontrar tu dirección de entrega");
  assert.equal(textoParaCliente("otro", "Paquete averiado en bodega."), "paquete averiado en bodega");
});

test("avisar al cliente: manda el texto simple al teléfono y queda registrado; automático al llegar", async () => {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nov-")), "n.json");
  const enviados = [];
  let auto = false;
  const n = crearNovedadesDropi({
    ruta,
    log: {},
    obtenerSesion: async () => ({ ok: false }),
    enviarAviso: async (a) => (enviados.push(a), { ok: true }),
    avisoAutomatico: () => auto,
    // 10 a. m. en Colombia (de noche el aviso automatico espera a las 8 a. m.)
    ahora: () => Date.parse("2026-12-12T10:00:00-05:00"),
  });
  await n.recibir({ order_id: 11111111, novedad: "Se visita, no se logra entrega", telefono: "3001112233" });
  assert.equal(enviados.length, 0, "sin automático no escribe");
  const r = await n.avisar(11111111);
  assert.equal(r.ok, true);
  assert.deepEqual(enviados[0], { telefono: "3001112233", texto: "fueron a entregarlo pero no lograron encontrarte" });
  const f = n.lista().filas[0];
  assert.deepEqual([f.estado, f.aviso.ok], ["avisada", true]);
  auto = true;
  await n.recibir({ order_id: 22222222, novedad: "No se localiza direccion", telefono: "3004445566" });
  assert.equal(enviados.length, 2);
  await n.recibir({ order_id: 22222222, novedad: "No se localiza direccion", telefono: "3004445566" });
  assert.equal(enviados.length, 2, "el mismo aviso repetido no vuelve a escribir");
});

test("aviso con el id del pedido de LucidSales: se busca su orden de Dropi", async () => {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nov-")), "n.json");
  const n = crearNovedadesDropi({
    ruta,
    log: {},
    obtenerSesion: async () => ({ ok: false }),
    dropiDePedido: (id) => ({ 8778227: "100553895" })[id] ?? null,
  });
  const r = await n.recibir({ pedido_id: 8778227, novedad: "Se visita, no se logra entrega" });
  assert.deepEqual([r.ok, r.id, r.pedido], [true, "100553895", "8778227"]);
  assert.equal(n.lista().filas[0].pedidoLucid, "8778227");
  const r2 = await n.recibir({ id: 8778227 });
  assert.deepEqual([r2.id, r2.nueva], ["100553895", false]);
  const r3 = await n.recibir({ pedido_id: 1234567 });
  assert.equal(r3.ok, false);
  assert.match(r3.detalle, /no tiene orden de Dropi/);
});

test("eliminar novedades; un id que Dropi no reconoce no se guarda", async () => {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nov-")), "n.json");
  let sesion = false;
  const n = crearNovedadesDropi({
    ruta,
    log: {},
    obtenerSesion: async () => (sesion ? { ok: true, token: "t" } : { ok: false }),
    fetchImpl: async () => new Response(JSON.stringify({ isSuccess: false, status: 400, message: "Esta orden no le pertenece" })),
  });
  await n.recibir({ order_id: 8836666 });
  await n.recibir({ order_id: 8872430 });
  assert.equal(n.lista().filas.length, 2);
  assert.deepEqual(n.eliminar(["8836666", "8872430", "1"]), { ok: true, borradas: 2 });
  assert.equal(n.lista().filas.length, 0);
  sesion = true;
  const r = await n.recibir({ order_id: 8836666 });
  assert.equal(r.ok, false);
  assert.match(r.detalle, /no le pertenece/);
  assert.equal(n.lista().filas.length, 0);
});

test("aviso sin detalle de Dropi: no le escribe al cliente y se vuelve a leer después", async () => {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nov-")), "n.json");
  let sesion = false;
  let t = Date.parse("2026-12-12T10:00:00-05:00");
  const enviados = [];
  const n = crearNovedadesDropi({
    ruta,
    log: {},
    ahora: () => t,
    obtenerSesion: async () => (sesion ? { ok: true, token: "t" } : { ok: false, detalle: "sin sesion" }),
    fetchImpl: async () => new Response(JSON.stringify({ isSuccess: true, objects: { id: 22223333, phone: "573001112233", name: "Ana", history_new_orders: [{ id: 9, novedad: "Se visita, no se logra entrega", created_at: "2026-12-12 09:00:00", solution_list: [] }] } })),
    enviarAviso: async (a) => (enviados.push(a), { ok: true }),
    avisoAutomatico: () => true,
  });
  await n.recibir({ order_id: 22223333 });
  assert.equal(enviados.length, 0, "sin teléfono no escribe");
  assert.equal(n.lista().filas[0].falla, "sin sesion");
  sesion = true;
  t += 31 * 60000;
  await n.trabajar();
  const f = n.lista().filas[0];
  assert.deepEqual([f.pendienteDetalle, f.cliente, f.tipo], [false, "Ana", "ausente"]);
  await n.trabajar();
  assert.equal(enviados.length, 1, "con el detalle ya le escribe (en la vuelta siguiente)");
  await n.trabajar();
  assert.equal(enviados.length, 1, "una sola vez");
});
