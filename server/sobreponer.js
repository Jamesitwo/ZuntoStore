// Pone encima de una imagen generada lo que la IA de imagen deforma: el logo
// real de la tienda (PNG de Ajustes), el sello del precio y la leyenda legal.
// Los espacios son los mismos que el prompt le pide a la IA dejar libres
// (regla 0 del prompt de bienestar): logo arriba a la izquierda (22% x 12%),
// sello abajo a la derecha (30% x 10%) y la leyenda en el 6% de abajo.

const COLORES = { carbon: "#1C1A17", crema: "#F6F1EA", arena: "#CBB596" };

const xml = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/** Parte un texto en lineas de maximo `n` caracteres (por palabras). */
function lineas(texto, n) {
  const out = [];
  let actual = "";
  for (const w of String(texto).split(/\s+/)) {
    if (actual && (actual + " " + w).length > n) {
      out.push(actual);
      actual = w;
    } else actual = actual ? `${actual} ${w}` : w;
  }
  if (actual) out.push(actual);
  return out;
}

/**
 * @param {Buffer} imagen
 * @param {object} o
 * @param {Buffer|null} [o.logo]     PNG (idealmente con fondo transparente)
 * @param {string|null} [o.precio]   "$69.900"
 * @param {string|null} [o.leyenda]
 * @returns {Promise<Buffer>} JPG
 */
export async function sobreponerPiezas(imagen, { logo = null, precio = null, leyenda = null, colores = COLORES } = {}) {
  const { default: sharp } = await import("sharp");
  const base = sharp(imagen).rotate();
  const { width: W, height: H } = await base.metadata();
  if (!W || !H) throw new Error("no se pudo leer la imagen");
  const m = Math.round(W * 0.035);
  const capas = [];

  // leyenda: franja del 6% de abajo
  const franja = leyenda ? Math.round(H * 0.06) : 0;
  if (leyenda) {
    const porLinea = Math.max(30, Math.floor((W * 0.92) / (Math.min(H * 0.02, W * 0.02) * 0.52)));
    const ls = lineas(leyenda, porLinea).slice(0, 2);
    const fs = Math.min(H * 0.02, (franja * 0.8) / (ls.length * 1.25), (W * 0.92) / (Math.max(...ls.map((l) => l.length)) * 0.52));
    const y0 = H - franja + franja / 2 - ((ls.length - 1) * fs * 1.25) / 2 + fs * 0.35;
    const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
<rect x="0" y="${H - franja}" width="${W}" height="${franja}" fill="${colores.crema}" fill-opacity="0.94"/>
${ls
  .map(
    (l, i) =>
      `<text x="${W / 2}" y="${(y0 + i * fs * 1.25).toFixed(1)}" text-anchor="middle" font-family="Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="${fs.toFixed(1)}" fill="${colores.carbon}">${xml(l)}</text>`,
  )
  .join("\n")}
</svg>`;
    capas.push({ input: Buffer.from(svg), top: 0, left: 0 });
  }

  // sello del precio: abajo a la derecha, encima de la franja
  if (precio) {
    const altoMax = H * 0.1;
    const anchoMax = W * 0.3;
    const fs = Math.min(altoMax * 0.44, (anchoMax * 0.84) / (String(precio).length * 0.56));
    const bw = Math.round(String(precio).length * fs * 0.56 + fs * 1.1);
    const bh = Math.round(fs * 1.75);
    const x = W - m - bw;
    const y = H - franja - Math.round(m * 0.8) - bh;
    const svg = `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
<rect x="${x}" y="${y}" width="${bw}" height="${bh}" fill="${colores.carbon}"/>
<text x="${x + bw / 2}" y="${(y + bh / 2 + fs * 0.36).toFixed(1)}" text-anchor="middle" font-family="Liberation Serif, DejaVu Serif, Georgia, serif" font-weight="bold" font-size="${fs.toFixed(1)}" fill="${colores.crema}">${xml(precio)}</text>
</svg>`;
    capas.push({ input: Buffer.from(svg), top: 0, left: 0 });
  }

  // logo: arriba a la izquierda, dentro de 22% x 12%
  if (logo) {
    const l = await sharp(logo)
      .resize({ width: Math.round(W * 0.22), height: Math.round(H * 0.12), fit: "inside", withoutEnlargement: false })
      .png()
      .toBuffer();
    capas.push({ input: l, top: m, left: m });
  }

  return base.composite(capas).flatten({ background: "#ffffff" }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
}
