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
  assert.equal(sugerirSolucion("cancelado", OPC).principal.id, 8);
  assert.equal(sugerirSolucion("direccion", OPC).puntoDrop.id, 12);
  const sinDrop = OPC.filter((o) => o.id !== 12);
  assert.equal(sugerirSolucion("cobertura", sinDrop).principal.id, 2);
  assert.equal(sugerirSolucion("direccion", sinDrop).puntoDrop, null);
});

test("lee la última novedad del detalle de Dropi", () => {
  const n = ultimaNovedad({ history_new_orders: [{ id: 1, novedad: "vieja" }, { id: 2, novedad: "No se localiza direccion", created_at: "2026-12-01 11:15:00", solution_list: JSON.stringify(OPC) }] });
  assert.deepEqual([n.idNovedad, n.texto, n.solucionada, n.opciones.length], [2, "No se localiza direccion", false, 6]);
});
