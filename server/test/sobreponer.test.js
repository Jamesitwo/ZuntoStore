import test from "node:test";
import assert from "node:assert/strict";
import { sobreponerPiezas } from "../sobreponer.js";
import { sobrepuestoDe } from "../creadorCampanas.js";

test("logo, sello de precio y leyenda quedan en sus esquinas", async () => {
  const { default: sharp } = await import("sharp");
  const W = 1080, H = 1350;
  const img = await sharp({ create: { width: W, height: H, channels: 3, background: "#ff0000" } }).jpeg().toBuffer();
  const logo = await sharp({ create: { width: 200, height: 200, channels: 4, background: { r: 0, g: 0, b: 255, alpha: 1 } } }).png().toBuffer();
  const out = await sobreponerPiezas(img, { logo, precio: "$69.900", leyenda: "Este producto es un suplemento dietario." });
  const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [W, H]);
  const px = (x, y) => [...data.slice((y * W + x) * info.channels, (y * W + x) * info.channels + 3)];
  const cerca = (a, b) => a.every((v, i) => Math.abs(v - b[i]) < 40);
  assert.ok(cerca(px(60, 60), [0, 0, 255]), "logo arriba a la izquierda");
  assert.ok(cerca(px(W / 2, H / 2), [255, 0, 0]), "el centro queda igual");
  assert.ok(cerca(px(5, H - 5), [0xf6, 0xf1, 0xea]), "franja crema de la leyenda abajo");
  assert.ok(cerca(px(W - 50, H - 125), [0x1c, 0x1a, 0x17]), "sello carbón abajo a la derecha");
});

test("piezas sobrepuestas: solo la segunda tienda, apagables, logo solo si hay", () => {
  assert.deepEqual(sobrepuestoDe({}, { tienda: "zunto" }), {});
  assert.deepEqual(sobrepuestoDe({}, { tienda: "nueva" }), { logo: false, precio: true, leyenda: true });
  assert.deepEqual(sobrepuestoDe({ logoSegunda: "https://x/logo.png" }, { tienda: "nueva" }), { logo: true, precio: true, leyenda: true });
  assert.deepEqual(sobrepuestoDe({ logoSegunda: "https://x/logo.png", sobreponerSegunda: false }, { tienda: "nueva" }), {});
});
