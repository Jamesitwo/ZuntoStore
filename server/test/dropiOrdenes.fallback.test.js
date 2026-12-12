import test from "node:test";
import assert from "node:assert/strict";
import { crearDropiOrdenes } from "../dropiOrdenes.js";

const ORDEN = { isSuccess: true, objects: { id: 100553895, status: "PENDIENTE", phone: "573001112233", name: "Ana", shop: { name: "1928380" }, distribution_company: { name: "ENVIA" } } };

test("si Dropi rechaza la llamada directa (403), se repite desde el navegador del servidor", async () => {
  let directas = 0;
  let navegador = 0;
  const d = crearDropiOrdenes({
    obtenerSesion: async () => ({ ok: true, token: "t" }),
    fetchImpl: async () => {
      directas++;
      return new Response("Forbidden", { status: 403 });
    },
    llamarEnNavegador: async () => {
      navegador++;
      return { status: 200, texto: JSON.stringify(ORDEN) };
    },
  });
  const r = await d.detalle("100553895");
  assert.equal(r.ok, true);
  assert.equal(r.orden.estado, "PENDIENTE");
  // la siguiente ya va directo por el navegador
  await d.detalle("100553895");
  assert.deepEqual([directas, navegador], [1, 2]);
});

test("si tambien falla en el navegador, avisa con el codigo y el texto de Dropi", async () => {
  const d = crearDropiOrdenes({
    obtenerSesion: async () => ({ ok: true, token: "t" }),
    fetchImpl: async () => new Response("Unauthenticated", { status: 401 }),
    llamarEnNavegador: async () => ({ status: 401, texto: "Unauthenticated" }),
  });
  const r = await d.detalle("100553895");
  assert.equal(r.auth, true);
  assert.match(r.motivo, /HTTP 401: Unauthenticated/);
});
