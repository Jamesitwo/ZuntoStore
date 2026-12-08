import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crearAlertasPrecio } from "../alertasPrecio.js";

function armar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "precios-"));
  const fotos = {};
  const catalogo = {
    dias: () => Object.keys(fotos).sort(),
    dia: async (f) => (fotos[f] ? new Map(fotos[f].map(([id, ...r]) => [id, r])) : null),
    fichas: async () => ({ 900: ["Nombre del catálogo"] }),
  };
  const productosDropi = {
    cargar: async () =>
      new Map([
        ["111", { idProductoDropi: "111", nombre: "Taladro" }],
        ["222", { idProductoDropi: "222", nombre: "Pulidora" }],
      ]),
  };
  const avisos = [];
  const a = crearAlertasPrecio({ ruta: path.join(dir, "a.json"), catalogo, productosDropi, notificar: async (x) => avisos.push(x), log: { log() {}, warn() {} } });
  return { a, fotos, avisos };
}

test("cambio de precio de un producto que vendemos: alerta y aviso; los demás no", async () => {
  const { a, fotos, avisos } = armar();
  fotos["2026-12-01"] = [[111, 10, 35000, 79900], [222, 5, 50000, 99900], [333, 9, 1000, 2000]];
  let r = await a.revisar();
  assert.equal(r.nuevas.length, 0, "el primer día solo se aprende el precio");
  assert.equal(r.revisados, 2);
  // 222 no vino el 2 (sin stock): no alerta, y se compara cuando vuelva
  fotos["2026-12-02"] = [[111, 9, 39000, 79900], [333, 9, 1500, 2000]];
  r = await a.revisar();
  assert.equal(r.nuevas.length, 1);
  assert.deepEqual([r.nuevas[0].nombre, r.nuevas[0].antes, r.nuevas[0].ahora, r.nuevas[0].cambio], ["Taladro", 35000, 39000, 11.4]);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].detalle, /Taladro \(111\): \$35\.000 → \$39\.000 \(\+11\.4%\)/);
  fotos["2026-12-03"] = [[111, 9, 39000, 79900], [222, 5, 45000, 99900]];
  r = await a.revisar();
  assert.deepEqual(r.nuevas.map((x) => [x.id, x.desde, x.cambio]), [["222", "2026-12-01", -10]]);
  // repetir el mismo dia no duplica
  r = await a.revisar("2026-12-03");
  assert.equal(r.nuevas.length, 0);
  assert.equal(a.lista().alertas.length, 2);
  a.visto("111:2026-12-02");
  assert.deepEqual(a.lista().alertas.map((x) => x.id), ["222"]);
  a.visto();
  assert.equal(a.lista().alertas.length, 0);
  assert.equal(a.lista({ todas: true }).alertas.length, 2);
  assert.deepEqual([...a.vigilados()].sort(), [111, 222]);
});

test("precio visto al subir un pedido: el primero se aprende, un cambio alerta una sola vez", async () => {
  const { a, avisos } = armar();
  const url = "https://app.dropi.co/dashboard/product-details/111/taladro";
  assert.equal(await a.registrar({ productoUrl: url, precio: 35000, pedido: 2901 }), null);
  assert.equal(await a.registrar({ productoUrl: url, precio: 35000, pedido: 2902 }), null, "mismo precio: nada");
  const al = await a.registrar({ productoUrl: url, precio: 39000, pedido: 2903 });
  assert.deepEqual([al.nombre, al.antes, al.ahora, al.cambio, al.origen, al.pedido], ["Taladro", 35000, 39000, 11.4, "subida", "2903"]);
  assert.equal(avisos.length, 1);
  assert.match(avisos[0].detalle, /Taladro \(111\) cambió de precio en Dropi: \$35\.000 → \$39\.000 \(\+11\.4%\), visto al subir el pedido 2903/);
  // el siguiente pedido con el precio nuevo ya no avisa
  assert.equal(await a.registrar({ productoUrl: url, precio: 39000, pedido: 2904 }), null);
  assert.equal(avisos.length, 1);
  assert.equal(a.lista().alertas.length, 1);
});
