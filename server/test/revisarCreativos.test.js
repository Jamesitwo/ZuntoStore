import test from "node:test";
import assert from "node:assert/strict";
import { revisarCreativo, textosDeImagen } from "../revisarCreativos.js";
import { LEYENDA_SUPLEMENTO } from "../creadorCampanas.js";

const O = { precio: 69900, marca: "DÍA UNO", rubro: "bienestar", leyenda: LEYENDA_SUPLEMENTO };
const copyOk = { texto: `Un gotero y listo. $69.900, envío gratis. Escríbenos por WhatsApp.\n${LEYENDA_SUPLEMENTO}`, titulo: "Una cápsula al día", descripcion: "x" };

test("creativo limpio: sin problemas", () => {
  const c = {
    tipo: "imagen",
    prompt: `Estilo: póster. "no deformar el producto". Textos: kicker "TU RUTINA"; titular "Una cápsula al día"; apoyo "Contribuye a disminuir el cansancio y la fatiga"; "$69.900"; "DÍA UNO"; botón "PIDE POR WHATSAPP"; leyenda "${LEYENDA_SUPLEMENTO}". Look: luz suave.`,
    copy: copyOk,
  };
  assert.deepEqual(revisarCreativo(c, O), []);
  assert.deepEqual(textosDeImagen(c.prompt).slice(0, 2), ["TU RUTINA", "Una cápsula al día"]);
});

test("promesas de salud, condición de quien lo ve, precio y leyenda", () => {
  const c = {
    tipo: "imagen",
    prompt: `Textos: titular "Adiós al cansancio en 7 días"; "Immune Support"; "$59.900". Look: x`,
    copy: { texto: "¿Sufres de estrés? Esto quema grasa. $69.900", titulo: "x" },
  };
  const r = revisarCreativo(c, O).map((x) => `${x.nivel}: ${x.texto}`).join("\n");
  assert.match(r, /error: «elimina \/ acaba con \/ adiós a» en la imagen/);
  assert.match(r, /error: plazo o resultado en la imagen/);
  assert.match(r, /error: afirmación de salud de la etiqueta \(en inglés\)/);
  assert.match(r, /error: pregunta por la condición de quien lo ve en el copy/);
  assert.match(r, /error: «quema grasa» en el copy/);
  assert.match(r, /error: precio distinto al del producto en el prompt: \$59\.900 \(es \$69\.900\)/);
  assert.match(r, /error: al copy le falta la leyenda/);
});

test("no confunde frases normales con promesas", () => {
  const c = { tipo: "imagen", prompt: `Textos: "Proteína de 2 kilos para tu rutina"; "Para una vida sana"; "$69.900". Look: x`, copy: copyOk };
  assert.deepEqual(revisarCreativo(c, { ...O, sobrepuesto: { leyenda: true } }), []);
});

test("piezas sobrepuestas: avisa si la imagen igual pide precio o marca; exceso de texto", () => {
  const c = {
    tipo: "imagen",
    prompt: `Textos: titular "Cuatro botánicos en un frasco de vidrio que cabe en tu bolso y en tu rutina de cada mañana"; "$69.900"; "DÍA UNO"; "uno dos tres cuatro cinco seis siete ocho nueve diez"; "uno dos tres cuatro cinco seis siete ocho nueve diez". Look: x`,
    copy: copyOk,
  };
  const r = revisarCreativo(c, { ...O, sobrepuesto: { logo: true, precio: true, leyenda: true } }).map((x) => x.texto).join("\n");
  assert.match(r, /sello del precio lo pone el sistema/);
  assert.match(r, /«DÍA UNO», pero el logo lo pone el sistema/);
  assert.match(r, /palabras de texto en la imagen/);
  assert.match(r, /más de 12 palabras/);
});

test("videos: sin texto en pantalla; tienda general sin reglas de salud", () => {
  const v = { tipo: "video", prompt: "CONCEPTO: x. GUION: ...", copy: copyOk };
  assert.match(revisarCreativo(v, O).map((x) => x.texto).join(), /sin texto en pantalla/);
  const g = { tipo: "imagen", prompt: `Textos: "Elimina el polvo en segundos"; "$199.900". Look: x`, copy: { texto: "Todo por $199.900" } };
  assert.deepEqual(revisarCreativo(g, { precio: 199900, marca: "ZUNTO", rubro: "general" }), []);
});
