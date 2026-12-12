import test from "node:test";
import assert from "node:assert/strict";
import { crearDropiOrdenes, esCancelable } from "../dropiOrdenes.js";

function falso(ordenes) {
  const llamadas = [];
  const fetchImpl = async (url, op = {}) => {
    llamadas.push({ url, op });
    const resp = (j, status = 200) => ({ status, text: async () => JSON.stringify(j) });
    if (/\/orders\/myorders\/v2\/(\d+)/.test(url)) {
      const id = url.match(/v2\/(\d+)/)[1];
      const o = ordenes[id];
      return o ? resp({ isSuccess: true, objects: { id: Number(id), ...o } }) : resp({ isSuccess: false, message: "Esta orden no le pertenece" });
    }
    const put = url.match(/\/orders\/myorders\/(\d+)$/);
    if (put && op.method === "PUT") {
      const x = JSON.parse(op.body);
      if (ordenes[put[1]] && esCancelable(ordenes[put[1]].status)) ordenes[put[1]].status = x.status;
      return resp({ isSuccess: true, message: "ok" });
    }
    return resp({}, 404);
  };
  return { fetchImpl, llamadas };
}

test("órdenes de Dropi: detalle, cancelar solo pendientes y confirmar leyendo otra vez", async () => {
  const ordenes = {
    100: { status: "PENDIENTE", phone: "+57 300 111 2233", name: "Ana", surname: "Pérez", shop: { name: "1551693" }, distribution_company: { name: "COORDINADORA" } },
    200: { status: "GUIA_GENERADA", phone: "3001112244", shipping_guide: "9936" },
  };
  const { fetchImpl, llamadas } = falso(ordenes);
  const d = crearDropiOrdenes({ obtenerSesion: async () => ({ ok: true, token: "tok" }), fetchImpl });
  const a = await d.detalle(100);
  assert.deepEqual([a.ok, a.orden.estado, a.orden.cancelable, a.orden.telefono, a.orden.nombre, a.orden.tienda], [true, "PENDIENTE", true, "3001112233", "Ana Pérez", "1551693"]);
  assert.equal(llamadas[0].op.headers["x-authorization"], "Bearer tok");
  const b = await d.detalle(200);
  assert.equal(b.orden.cancelable, false);
  assert.equal((await d.detalle(999)).motivo, "Esta orden no le pertenece");
  assert.deepEqual(await d.cancelar(100, "prueba"), { ok: true, motivo: "ok" });
  assert.equal(ordenes[100].status, "CANCELADO");
  const llamada = llamadas.find((l) => l.op.method === "PUT");
  assert.match(llamada.url, /\/orders\/myorders\/100$/);
  assert.deepEqual(JSON.parse(llamada.op.body), { status: "CANCELADO", reasonComment: "Otros: prueba" });
  // con guia: Dropi la deja igual -> no se da por cancelada
  const r = await d.cancelar(200);
  assert.equal(r.ok, false);
  assert.match(r.motivo, /sigue en «GUIA_GENERADA»/);
});
