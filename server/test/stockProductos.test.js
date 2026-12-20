import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crearStockProductos } from "../stockProductos.js";

function sheet(filas) {
  const m = new Map(filas.map((f) => [f.idProductoDropi, f]));
  m.grupos = new Map(filas.map((f) => [f.idProductoDropi, [f]]));
  return { cargar: async () => m };
}
const esperar = async (s) => {
  for (let i = 0; i < 100 && s.estado().corriendo; i++) await new Promise((r) => setTimeout(r, 10));
};

test("lee el stock de todos por lotes, espera si la subida usa el navegador y guarda el resultado", async () => {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stk-")), "s.json");
  const filas = Array.from({ length: 11 }, (_, i) => ({ idProductoDropi: String(100 + i), nombre: `P${i}`, dropiLink: `https://app.dropi.co/dashboard/product-details/${100 + i}/p` }));
  filas.push({ idProductoDropi: "999", nombre: "Sin link", dropiLink: "" });
  let llamadas = 0;
  const s = crearStockProductos({
    ruta,
    log: {},
    esperaOcupadoMs: 1,
    productosDropi: sheet(filas),
    leerFichas: async (urls) => {
      llamadas++;
      if (llamadas === 1) return { ok: false, ocupado: true };
      return { ok: true, leidas: urls.map((url) => (url.includes("/105/") ? { url, ok: true, stock: 0, agotado: true } : { url, ok: true, stock: 50, agotado: false })) };
    },
  });
  assert.equal((await s.iniciar()).total, 12);
  assert.equal((await s.iniciar()).ok, false, "no corre dos veces");
  await esperar(s);
  const e = s.estado();
  assert.equal(e.filas.length, 12);
  assert.equal(e.filas.find((f) => f.idDropi === "105").agotado, true);
  assert.equal(e.filas.find((f) => f.idDropi === "999").motivo, "sin dropiLink en el sheet");
  assert.equal(llamadas, 3, "un reintento por ocupado + 2 lotes de 8");
});

test("si la sesión venció se detiene y lo avisa", async () => {
  const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "stk-")), "s.json");
  const filas = Array.from({ length: 3 }, (_, i) => ({ idProductoDropi: String(i + 1), nombre: "x", dropiLink: `https://app.dropi.co/dashboard/product-details/${i + 1}/p` }));
  const s = crearStockProductos({ ruta, log: {}, productosDropi: sheet(filas), leerFichas: async () => ({ ok: false, requiereLogin: true, detalle: "La sesión de Dropi del servidor venció", leidas: [] }) });
  await s.iniciar();
  await esperar(s);
  assert.equal(s.estado().error, "La sesión de Dropi del servidor venció");
});
