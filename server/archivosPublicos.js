// Archivos publicos (imagenes, videos, audios, PDF) que se suben desde el
// panel y que Lucid Bot / WhatsApp descargan por enlace, p. ej. los bloques
// de los mensajes del bot de la segunda tienda.
//
//   POST /api/archivos            (con sesion del panel) cuerpo = el archivo crudo
//        cabecera content-type = su tipo; x-nombre = nombre original (opcional)
//        -> { url, nombre, tipo, bytes }
//   GET  /archivos/<id>.<ext>     publico (sin sesion): el archivo
//
// El nombre publico es aleatorio (no se puede adivinar); solo se aceptan los
// tipos que admite WhatsApp y hasta 16 MB.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ErrorApi } from "./errores.js";

export const TIPOS = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "application/pdf": "pdf",
};
const TIPO_DE_EXT = Object.fromEntries(Object.entries(TIPOS).map(([t, e]) => [e, t]));
export const MAX_BYTES = 16 * 1024 * 1024;
const RE_PUBLICO = /^\/archivos\/([a-f0-9]{32}\.[a-z0-9]{2,4})$/;

function leerCrudo(req, limite) {
  return new Promise((resolve, reject) => {
    const partes = [];
    let total = 0;
    req.on("data", (c) => {
      total += c.length;
      if (total > limite) {
        reject(new ErrorApi(413, `El archivo pasa de ${Math.round(limite / 1024 / 1024)} MB`));
        req.destroy();
        return;
      }
      partes.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(partes)));
    req.on("error", reject);
  });
}

export function crearArchivosPublicos({ dir, maxBytes = MAX_BYTES } = {}) {
  /** Guarda el archivo del cuerpo y devuelve su enlace publico. */
  async function subir(req) {
    const tipo = String(req.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
    const ext = TIPOS[tipo];
    if (!ext) throw new ErrorApi(415, "Tipo de archivo no admitido (usa JPG, PNG, WEBP, MP4, MP3, OGG, M4A o PDF)");
    const largo = Number(req.headers["content-length"] ?? 0);
    if (largo > maxBytes) throw new ErrorApi(413, `El archivo pasa de ${Math.round(maxBytes / 1024 / 1024)} MB`);
    const datos = await leerCrudo(req, maxBytes);
    if (!datos.length) throw new ErrorApi(400, "El archivo está vacío");
    const nombre = `${crypto.randomBytes(16).toString("hex")}.${ext}`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, nombre), datos);
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0].trim();
    const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() || (/^(localhost|127\.)/.test(host) ? "http" : "https");
    let original = "";
    try {
      original = decodeURIComponent(String(req.headers["x-nombre"] ?? "")).slice(0, 120);
    } catch {
      /* nombre raro */
    }
    return { url: `${proto}://${host}/archivos/${nombre}`, nombre: original || nombre, tipo, bytes: datos.length };
  }

  /** GET /archivos/<id>: true si lo atendio. */
  function manejar(req, res, url) {
    const m = RE_PUBLICO.exec(url.pathname);
    if (!m || (req.method !== "GET" && req.method !== "HEAD")) return false;
    const archivo = path.join(dir, m[1]);
    let st;
    try {
      st = fs.statSync(archivo);
    } catch {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("No encontrado");
      return true;
    }
    const tipo = TIPO_DE_EXT[m[1].split(".").pop()] ?? "application/octet-stream";
    res.writeHead(200, {
      "content-type": tipo,
      "content-length": st.size,
      "cache-control": "public, max-age=31536000, immutable",
      "content-disposition": "inline",
      "access-control-allow-origin": "*",
    });
    if (req.method === "HEAD") return void res.end(), true;
    fs.createReadStream(archivo).pipe(res);
    return true;
  }

  /**
   * Baja UNA imagen por enlace https y la devuelve en JPG o PNG (las demas se
   * convierten a JPG), para subirla a otro lado (la biblioteca de LucidSales).
   * -> { datos: Buffer, tipo: "image/jpeg"|"image/png", ext }
   */
  async function descargarImagen(url, { fetcher = globalThis.fetch } = {}) {
    const u = new URL(String(url ?? "").trim());
    if (u.protocol !== "https:" || !u.hostname.includes(".") || /^[\d.]+$/.test(u.hostname) || /^(localhost|.*\.local|.*\.internal)$/i.test(u.hostname)) {
      throw new Error("solo enlaces https públicos");
    }
    const r = await fetcher(u.toString(), { signal: AbortSignal.timeout(30000), redirect: "follow" });
    if (!r.ok) throw new Error(`la imagen respondió HTTP ${r.status}`);
    const datos = Buffer.from(await r.arrayBuffer());
    if (!datos.length || datos.length > maxBytes) throw new Error("archivo vacío o muy grande");
    const formato = formatoImagen(datos);
    if (formato === "jpeg") return { datos, tipo: "image/jpeg", ext: "jpg" };
    if (formato === "png") return { datos, tipo: "image/png", ext: "png" };
    if (formato === "desconocido") throw new Error("no es una imagen");
    const { default: sharp } = await import("sharp");
    const jpg = await sharp(datos, { animated: false }).rotate().flatten({ background: "#ffffff" }).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
    return { datos: jpg, tipo: "image/jpeg", ext: "jpg" };
  }

  /**
   * Imagenes por enlace (p. ej. las de Dropi, muchas en WEBP) -> enlaces que
   * WhatsApp acepta: JPG y PNG quedan igual; WEBP, AVIF, GIF... se pasan a JPG
   * y se guardan aqui como archivo publico. Si una no se puede bajar o
   * convertir, queda la original (nunca se pierde una foto).
   * -> [{ original, url, convertida, error? }]
   */
  async function convertirImagenes(urls, { base, fetcher = globalThis.fetch } = {}) {
    const lista = (Array.isArray(urls) ? urls : []).map((u) => String(u ?? "").trim()).filter(Boolean).slice(0, 20);
    const out = [];
    for (const original of lista) {
      try {
        const u = new URL(original);
        if (u.protocol !== "https:" || !u.hostname.includes(".") || /^[\d.]+$/.test(u.hostname)) {
          throw new Error("solo enlaces https");
        }
        // ya es de aqui (convertida antes)
        if (RE_PUBLICO.test(u.pathname) && /\.(jpg|png)$/.test(u.pathname)) {
          out.push({ original, url: original, convertida: false });
          continue;
        }
        const r = await fetcher(original, { signal: AbortSignal.timeout(30000), redirect: "follow" });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const datos = Buffer.from(await r.arrayBuffer());
        if (!datos.length || datos.length > maxBytes) throw new Error("archivo vacío o muy grande");
        const formato = formatoImagen(datos);
        if (formato === "jpeg" || formato === "png") {
          out.push({ original, url: original, convertida: false });
          continue;
        }
        const { default: sharp } = await import("sharp");
        const jpg = await sharp(datos, { animated: false }).rotate().flatten({ background: "#ffffff" }).jpeg({ quality: 88, mozjpeg: true }).toBuffer();
        const nombre = `${crypto.randomBytes(16).toString("hex")}.jpg`;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, nombre), jpg);
        out.push({ original, url: `${String(base ?? "").replace(/\/+$/, "")}/archivos/${nombre}`, convertida: true, de: formato });
      } catch (e) {
        out.push({ original, url: original, convertida: false, error: e?.message ?? String(e) });
      }
    }
    return out;
  }

  /**
   * Guarda bytes generados por el servidor (p. ej. una imagen con el logo
   * sobrepuesto) como archivo publico. -> url absoluta (con el dominio de la
   * ultima peticion del panel; sin ella, la ruta /archivos/...).
   */
  let origen = "";
  function recordarOrigen(req) {
    const host = String(req.headers["x-forwarded-host"] ?? req.headers.host ?? "").split(",")[0].trim();
    if (!host) return;
    const proto = String(req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() || (/^(localhost|127\.)/.test(host) ? "http" : "https");
    origen = `${proto}://${host}`;
  }
  function guardarBytes(bytes, ext = "jpg") {
    if (!TIPO_DE_EXT[ext]) throw new Error(`tipo no admitido: ${ext}`);
    const nombre = `${crypto.randomBytes(16).toString("hex")}.${ext}`;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, nombre), bytes);
    const base = origen || (process.env.RAILWAY_PUBLIC_DOMAIN ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}` : "");
    return `${base}/archivos/${nombre}`;
  }

  return { subir, manejar, convertirImagenes, descargarImagen, recordarOrigen, guardarBytes };
}

/** Formato real de una imagen por sus primeros bytes (no por la extension). */
export function formatoImagen(b) {
  if (!b || b.length < 12) return "desconocido";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (b.toString("ascii", 0, 3) === "GIF") return "gif";
  if (b.toString("ascii", 4, 8) === "ftyp" && /avi[fs]|heic|heix|mif1/.test(b.toString("ascii", 8, 12))) return "avif";
  if (b[0] === 0x42 && b[1] === 0x4d) return "bmp";
  return "desconocido";
}
