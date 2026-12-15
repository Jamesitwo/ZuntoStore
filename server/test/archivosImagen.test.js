import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { crearArchivosPublicos } from "../archivosPublicos.js";

test("descargarImagen: JPG queda igual, WEBP pasa a JPG, solo https público", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "arch-"));
  const a = crearArchivosPublicos({ dir });
  const webp = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#f00" } }).webp().toBuffer();
  const jpg = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#0f0" } }).jpeg().toBuffer();
  const fetcher = async (u) => new Response(u.includes("webp") ? webp : jpg);
  const r1 = await a.descargarImagen("https://cdn.dropi.co/a.jpg", { fetcher });
  assert.deepEqual([r1.tipo, r1.ext, r1.datos.equals(jpg)], ["image/jpeg", "jpg", true]);
  const r2 = await a.descargarImagen("https://cdn.dropi.co/a.webp", { fetcher });
  assert.equal(r2.tipo, "image/jpeg");
  assert.equal(r2.datos[0], 0xff);
  await assert.rejects(() => a.descargarImagen("http://cdn.dropi.co/a.jpg", { fetcher }), /https/);
  await assert.rejects(() => a.descargarImagen("https://localhost/a.jpg", { fetcher }), /https/);
  await assert.rejects(() => a.descargarImagen("https://x.co/a", { fetcher: async () => new Response("hola") }), /no es una imagen/);
});
