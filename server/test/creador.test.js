// Creador de campanas IA: plan con la IA, creativos en TopView y campana en
// Meta, todo con un fetch falso (sin red).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { crearCreadorCampanas, importarPlanJSON, normalizarPlan, promptUsuario } from "../creadorCampanas.js";
import { aUnidadesMeta, mensajeBienvenida } from "../metaCampanas.js";

const espera = (cond, ms = 2000) =>
  new Promise((ok, mal) => {
    const t0 = Date.now();
    const v = () => (cond() ? ok() : Date.now() - t0 > ms ? mal(new Error("tiempo")) : setTimeout(v, 10));
    v();
  });

const PLAN = {
  creativos: [
    { tipo: "imagen", angulo: "Problema", prompt: "foto Image1", copy: { texto: "🔥 Hola", titulo: "Taladro", descripcion: "Envío gratis" } },
    { tipo: "video", angulo: "UGC", prompt: "video <<<Image1>>>", copy: { texto: "🎥 Mira", titulo: "Taladro", descripcion: "Ya" } },
  ],
  ficha: { descripcion: "d", modoUso: "1.", caracteristicas: "• x", contenido: "1 taladro" },
  bienvenida: "¡Hola! 👋",
  mensajePredefinido: "¡Hola! Quiero más información del Taladro.",
  faltan: [],
};

function falso() {
  const llamadas = [];
  const fetcher = async (url, op = {}) => {
    const u = String(url);
    const metodo = op.method ?? "GET";
    const cuerpo = op.body instanceof URLSearchParams ? Object.fromEntries(op.body) : op.body;
    llamadas.push({ u, metodo, cuerpo });
    const j = (d, status = 200) => ({
      ok: status < 400,
      status,
      headers: { get: () => "image/jpeg" },
      json: async () => d,
      text: async () => JSON.stringify(d),
      arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
    });
    if (u.includes("/chat/completions")) return j({ choices: [{ message: { content: JSON.stringify(PLAN) } }] });
    if (u.startsWith("https://fotos.test/") || u.startsWith("https://res.topview/")) return j({});
    if (u.includes("/v1/upload/credential")) return j({ code: "200", result: { fileId: `f${llamadas.length}`, uploadUrl: "https://s3.test/put" } });
    if (u.startsWith("https://s3.test/")) return j({});
    if (u.includes("/v1/upload/check")) return j({ code: "200", result: true });
    if (u.includes("/task/submit")) return j({ code: "200", result: { taskId: u.includes("omni") ? "tv" : "ti", status: "init" } });
    if (u.includes("image_edit/task/query")) return j({ code: "200", result: { status: "success", images: [{ status: "success", filePath: "https://res.topview/i.jpg" }], costCredit: 0.2 } });
    if (u.includes("omni_reference/task/query")) return j({ code: "200", result: { status: "success", videos: [{ status: "success", filePath: "https://res.topview/v.mp4", coverPath: "https://res.topview/c.jpg" }] } });
    if (u.includes("graph.facebook.com")) {
      if (u.includes("/search")) return j({ data: [{ key: "123", name: "X", country_code: "CO" }] });
      if (u.includes("/adimages")) return j({ images: { a: { hash: "HASH1" } } });
      if (u.includes("/advideos")) return j({ id: "VID1" });
      if (u.includes("/VID1")) return j({ status: { video_status: "ready" } });
      if (u.includes("/campaigns")) return j({ id: "CAMP1" });
      if (u.includes("/adsets")) return j({ id: "SET1" });
      if (u.includes("/adcreatives")) return j({ id: `CR${llamadas.length}` });
      if (u.includes("/ads")) return j({ id: `AD${llamadas.length}` });
      if (u.match(/act_\d+\?/)) return j({ name: "Zunto", currency: "COP", account_status: 1, min_daily_budget: 4000 });
      if (u.includes("/CAMP1?")) return j({ name: "c", status: "PAUSED", daily_budget: "25000" });
      return j({ success: true });
    }
    return j({ error: "no esperado" }, 404);
  };
  return { fetcher, llamadas };
}

function armar() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "creador-"));
  const f = falso();
  const creador = crearCreadorCampanas({
    baseDir: dir,
    credencialMeta: () => ({ token: "tok", version: "v25.0", cuentas: [{ id: "111", nombre: "Zunto", moneda: "COP" }] }),
    fetcher: f.fetcher,
    log: { warn() {}, log() {} },
    esperaVideoMs: 1,
  });
  const c = creador.para("ana@zunto.co", { llm: { base: "https://ia.test/v1", modelo: "m", apiKey: "k" } });
  return { dir, creador, c, ...f };
}

test("de producto a campaña pausada en Meta", async () => {
  const { dir, creador, c, llamadas } = armar();
  c.guardarAjustes({ topviewKey: "clave-topview-123", topviewUid: "u1", cuentaId: "111", paginaId: "PAG1" });
  assert.equal(c.ajustes().topview.configurada, true);
  assert.ok(!JSON.stringify(c.ajustes()).includes("clave-topview-123"), "la key no se devuelve");

  const p = c.crear({ producto: { nombre: "Taladro", precio: "199.900" }, fotos: ["https://fotos.test/1.jpg"], imagenes: 1, videos: 1 });
  assert.equal(p.producto.precio, 199900);

  c.planear(p.id);
  await espera(() => c.get(p.id).estado === "plan");
  const conPlan = c.get(p.id);
  assert.equal(conPlan.creativos.length, 2);
  assert.equal(conPlan.mensajePredefinido, PLAN.mensajePredefinido);

  c.editar(p.id, { creativos: [{ id: "img1", copy: { titulo: "Nuevo título" } }] });
  assert.equal(c.get(p.id).creativos[0].copy.titulo, "Nuevo título");

  const gen = await c.generar(p.id);
  assert.deepEqual(gen.creativos.map((x) => x.estado), ["generando", "generando"]);
  const subida = llamadas.filter((l) => l.u.includes("/v1/upload/credential"));
  assert.equal(subida.length, 1, "la foto se sube una sola vez");
  const imgSubmit = llamadas.find((l) => l.u.includes("image_edit/task/submit"));
  const body = JSON.parse(imgSubmit.cuerpo);
  assert.equal(body.model, "GPT Image 2.5 Flare");
  assert.equal(body.aspectRatio, "4:5");
  assert.equal(body.inputImageFileIds.length, 1);
  const vidBody = JSON.parse(llamadas.find((l) => l.u.includes("omni_reference/task/submit")).cuerpo);
  assert.equal(vidBody.model, "Seedance 2.5");
  assert.equal(vidBody.inputImages[0].name, "Image1");

  // otro modelo de video para este proyecto: resolucion y duracion validas para ese modelo
  c.editar(p.id, { modeloVideo: "Kling 4.0 Omni" });
  await c.generar(p.id, { ids: [gen.creativos[1].id] });
  const kling = JSON.parse(llamadas.filter((l) => l.u.includes("omni_reference/task/submit")).at(-1).cuerpo);
  assert.equal(kling.model, "Kling 4.0 Omni");
  assert.equal(kling.resolution, 720, "Kling no tiene 480");
  assert.equal(kling.duration, 12);
  assert.equal(c.get(p.id).creativos[1].tarea.modelo, "Kling 4.0 Omni");
  c.editar(p.id, { modeloVideo: "" });

  await creador.revisarTareas();
  const listos = c.get(p.id);
  assert.deepEqual(listos.creativos.map((x) => x.estado), ["listo", "listo"]);
  assert.equal(listos.creativos[1].resultado.portada, "https://res.topview/c.jpg");

  c.crearCampana(p.id);
  await espera(() => ["creada", "error"].includes(c.get(p.id).campana?.estado));
  const fin = c.get(p.id);
  assert.equal(fin.campana.estado, "creada", fin.campana.error);
  assert.equal(fin.campana.ids.campana, "CAMP1");
  assert.equal(Object.values(fin.campana.ids.anuncios).filter((a) => a.anuncio).length, 2);

  const camp = llamadas.find((l) => l.u.includes("/campaigns")).cuerpo;
  assert.equal(camp.status, "PAUSED");
  assert.equal(camp.objective, "OUTCOME_SALES");
  assert.equal(camp.daily_budget, "25000", "COP va sin centavos");
  const set = llamadas.find((l) => l.u.includes("/adsets")).cuerpo;
  assert.equal(set.destination_type, "WHATSAPP");
  assert.equal(set.optimization_goal, "CONVERSATIONS");
  assert.ok(JSON.parse(set.targeting).excluded_geo_locations.regions.length === 2);
  assert.ok(llamadas.filter((l) => l.u.includes("/ads") && !l.u.includes("/adsets") && !l.u.includes("/adcreatives") && !l.u.includes("/adimages") && !l.u.includes("/advideos")).every((l) => l.cuerpo.status === "PAUSED"));
  const creativo = llamadas.find((l) => l.u.includes("/adcreatives")).cuerpo;
  const spec = JSON.parse(creativo.object_story_spec);
  assert.equal(spec.link_data.call_to_action.type, "WHATSAPP_MESSAGE");
  assert.equal(spec.link_data.name, "Nuevo título");
  assert.ok(spec.link_data.page_welcome_message.includes("Quiero más información del Taladro"));
  assert.ok(!llamadas.some((l) => l.cuerpo?.status === "ACTIVE"), "nada se activa solo");

  await c.activar(p.id);
  assert.equal(c.get(p.id).campana.estado, "activa");
  assert.ok(llamadas.filter((l) => l.cuerpo?.status === "ACTIVE").length >= 4);
  creador.detener();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("sin fotos o sin precio no se crea el proyecto", () => {
  const { dir, c } = armar();
  assert.throws(() => c.crear({ producto: { nombre: "X", precio: 1000 }, fotos: [] }), /foto/);
  assert.throws(() => c.crear({ producto: { nombre: "X" }, fotos: ["https://a.b/c.jpg"] }), /precio/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("cada usuario ve solo sus proyectos", () => {
  const { dir, creador, c } = armar();
  c.crear({ producto: { nombre: "X", precio: 1000 }, fotos: ["https://a.b/c.jpg"] });
  const otro = creador.para("luis@zunto.co", {});
  assert.equal(c.lista().length, 1);
  assert.equal(otro.lista().length, 0);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("utilidades: presupuesto en unidades de Meta, plan y prompt", () => {
  assert.equal(aUnidadesMeta(25000, "COP"), 25000);
  assert.equal(aUnidadesMeta(10, "USD"), 1000);
  assert.match(mensajeBienvenida({ predefinido: "Hola X" }), /autofill_message/);
  const plan = normalizarPlan(PLAN, { imagenes: 4, videos: 0 });
  assert.equal(plan.creativos.length, 1);
  assert.throws(() => normalizarPlan({ creativos: [] }, { imagenes: 1, videos: 1 }), /no devolvió/);
  const pu = promptUsuario({ producto: { nombre: "T", precio: 199900 }, fotos: ["a", "b"], cantidades: { imagenes: 4, videos: 3 } }, { conPersonaje: true });
  assert.match(pu, /\$199\.900/);
  assert.match(pu, /<<<Image3>>>/);
});

test("con API key de Claude el plan lo escribe Claude mirando las fotos", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "creador-"));
  const pedidos = [];
  let primera = true;
  const fetcher = async (url, op = {}) => {
    const u = String(url);
    if (u === "https://api.anthropic.com/v1/messages") {
      const body = JSON.parse(op.body);
      pedidos.push({ body, headers: op.headers });
      const conFoto = body.messages[0].content.some((b) => b.type === "image");
      // la primera vez Anthropic no puede abrir la foto: se repite sin ella
      if (conFoto && primera) {
        primera = false;
        return { ok: false, status: 400, json: async () => ({ error: { message: "Unable to download the image url" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "```json\n" + JSON.stringify(PLAN) + "\n```" }] }) };
    }
    throw new Error(`no esperado ${u}`);
  };
  const creador = crearCreadorCampanas({ baseDir: dir, credencialMeta: () => null, fetcher, log: { warn() {} } });
  const c = creador.para("ana@zunto.co", { llm: null });
  c.guardarAjustes({ claudeKey: "sk-ant-secreta-123456", claudeModelo: "claude-opus-5-5" });
  const aj = c.ajustes();
  assert.equal(aj.ia.proveedor, "claude");
  assert.ok(!JSON.stringify(aj).includes("secreta"));
  const p = c.crear({ producto: { nombre: "Taladro", precio: 199900 }, fotos: ["https://fotos.test/1.jpg"], imagenes: 1, videos: 1 });
  c.planear(p.id);
  await espera(() => c.get(p.id).estado === "plan" || c.get(p.id).errorPlan);
  const fin = c.get(p.id);
  assert.equal(fin.errorPlan, undefined);
  assert.equal(fin.creativos.length, 2);
  assert.match(fin.ia, /Opus/);
  assert.equal(pedidos.length, 2);
  assert.equal(pedidos[0].body.model, "claude-opus-5-5");
  assert.equal(pedidos[0].headers["x-api-key"], "sk-ant-secreta-123456");
  assert.ok(pedidos[0].body.messages[0].content.some((b) => b.type === "image" && b.source.url === "https://fotos.test/1.jpg"));
  assert.ok(!pedidos[1].body.messages[0].content.some((b) => b.type === "image"));
  assert.match(pedidos[0].body.system, /ZUNTO/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("libertad creativa: nivel de riesgo, estilos variados y sin repetir los recientes", async () => {
  const { dir, c } = armar();
  const p = c.crear({ producto: { nombre: "Taladro", precio: 199900 }, fotos: ["https://fotos.test/1.jpg"], imagenes: 1, videos: 1, creatividad: "atrevida" });
  assert.equal(p.creatividad, "atrevida");
  c.planear(p.id);
  await espera(() => c.get(p.id).estado === "plan");
  // segunda vuelta: la IA recibe los estilos ya usados
  const { promptSistema, promptUsuario } = await import("../creadorCampanas.js");
  assert.match(promptSistema({ creatividad: "atrevida" }), /ATREVIDA/);
  assert.match(promptSistema({}), /REGLAS FIJAS/);
  assert.match(promptSistema({}), /LIBERTAD CREATIVA/);
  assert.match(promptUsuario({ producto: { nombre: "x", precio: 1 }, fotos: [], cantidades: { imagenes: 1, videos: 0 } }, { recientes: ["flat lay", "UGC"] }), /no los repitas.*flat lay · UGC/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Claude en streaming: si se corta por largo, repite pidiendo prompts más cortos", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "creador-"));
  const pedidos = [];
  const sse = (texto, stop) =>
    [
      { type: "message_start", message: {} },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: texto } },
      { type: "message_delta", delta: { stop_reason: stop } },
      { type: "message_stop" },
    ]
      .map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
      .join("");
  const fetcher = async (url, op = {}) => {
    const body = JSON.parse(op.body);
    pedidos.push(body);
    const texto = pedidos.length === 1 ? '{"creativos":[{"tipo":"imagen","prompt":"muy lar' : JSON.stringify(PLAN);
    const stop = pedidos.length === 1 ? "max_tokens" : "end_turn";
    return { ok: true, status: 200, text: async () => sse(texto, stop) };
  };
  const creador = crearCreadorCampanas({ baseDir: dir, credencialMeta: () => null, fetcher, log: { warn() {} } });
  const c = creador.para("ana@zunto.co", { llm: null });
  c.guardarAjustes({ claudeKey: "sk-ant-123456789012" });
  const p = c.crear({ producto: { nombre: "Taladro", precio: 199900 }, fotos: ["https://fotos.test/1.jpg"], imagenes: 1, videos: 1 });
  c.planear(p.id);
  await espera(() => c.get(p.id).estado === "plan" || c.get(p.id).errorPlan);
  assert.equal(c.get(p.id).errorPlan, undefined);
  assert.equal(pedidos.length, 2);
  assert.equal(pedidos[0].stream, true);
  assert.ok(pedidos[0].max_tokens >= 32000);
  assert.match(JSON.stringify(pedidos[1].messages), /demasiado larga/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("descargar creativos: un archivo o todos en zip con los copys", async () => {
  const { crearZip } = await import("../zip.js");
  const { execFileSync } = await import("node:child_process");
  const { dir, creador, c } = armar();
  c.guardarAjustes({ topviewKey: "k-123456789", topviewUid: "u" });
  const p = c.crear({ producto: { nombre: "Árbol Plegable", precio: 116900 }, fotos: ["https://fotos.test/1.jpg"], imagenes: 1, videos: 1 });
  c.planear(p.id);
  await espera(() => c.get(p.id).estado === "plan");
  await assert.rejects(c.archivos(p.id), /No hay creativos listos/);
  await c.generar(p.id);
  await creador.revisarTareas();
  const uno = await c.archivos(p.id, "img1");
  assert.equal(uno.archivos.length, 1);
  assert.match(uno.archivos[0].nombre, /^Arbol-Plegable-img1-Problema\.jpg$/);
  const todos = await c.archivos(p.id);
  const nombres = todos.archivos.map((a) => a.nombre);
  assert.ok(nombres.some((n) => n.endsWith(".mp4")));
  assert.ok(nombres.includes("Arbol-Plegable-copys.txt"));
  assert.ok(nombres.includes("Arbol-Plegable-ficha.txt"));
  // el zip se abre con unzip
  const ruta = path.join(dir, "x.zip");
  fs.writeFileSync(ruta, crearZip(todos.archivos));
  let hayUnzip = true;
  try {
    execFileSync("unzip", ["-v"], { stdio: "ignore" });
  } catch {
    hayUnzip = false; // sin unzip en esta maquina: se revisa la cabecera
  }
  if (hayUnzip) {
    const lista = execFileSync("unzip", ["-l", ruta]).toString();
    assert.match(lista, /Arbol-Plegable-copys\.txt/);
    const copys = execFileSync("unzip", ["-p", ruta, "Arbol-Plegable-copys.txt"]).toString();
    assert.match(copys, /TÍTULO: Taladro/);
  } else {
    assert.equal(fs.readFileSync(ruta).readUInt32LE(0), 0x04034b50);
  }
  creador.detener();
  fs.rmSync(dir, { recursive: true, force: true });
});

test("el proyecto guarda el id de Dropi y se puede enlazar al producto de LucidSales", () => {
  const { dir, c } = armar();
  const p = c.crear({ producto: { nombre: "Cámara", precio: 99900, idDropi: "2280755", precioProveedor: 60000 }, fotos: ["https://a.b/c.jpg"] });
  assert.equal(p.producto.idDropi, "2280755");
  assert.equal(p.producto.precioProveedor, 60000);
  assert.equal(p.producto.id, null);
  assert.equal(c.editar(p.id, { productoId: 4321 }).producto.id, "4321");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("videos sin texto en pantalla por defecto; con la opción, con textos", async () => {
  const { promptSistema } = await import("../creadorCampanas.js");
  const sin = promptSistema({ marca: "ZUNTO" });
  assert.match(sin, /VIDEOS SIN TEXTO EN PANTALLA/);
  assert.match(sin, /sin texto en pantalla, sin subtítulos, sin letreros ni letras de ningún tipo/);
  assert.doesNotMatch(sin, /TEXTOS EN PANTALLA con el segundo exacto/);
  // las imagenes siguen llevando sus textos
  assert.match(sin, /Textos sobre la imagen/);
  const con = promptSistema({ marca: "ZUNTO", textosVideo: true });
  assert.doesNotMatch(con, /VIDEOS SIN TEXTO EN PANTALLA/);
  assert.match(con, /TEXTOS EN PANTALLA con el segundo exacto/);
});

test("+ Imagen con IA: la IA escribe un creativo nuevo distinto de los que ya hay", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "creador-"));
  const pedidos = [];
  const fetcher = async (url, op = {}) => {
    const body = JSON.parse(op.body);
    pedidos.push(body);
    const texto = body.messages[0].content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
    const respuesta = /Escribe SOLO 1 creativo/.test(texto)
      ? { creativos: [{ tipo: "imagen", angulo: "Regalo perfecto", estilo: "Bodegón navideño", porque: "temporada", prompt: "Foto de regalo con Image1…", copy: { texto: "¿Buscas regalo?", titulo: "El regalo ideal", descripcion: "Envío gratis" } }] }
      : PLAN;
    return { ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(respuesta) }] }) };
  };
  const creador = crearCreadorCampanas({ baseDir: dir, credencialMeta: () => null, fetcher, log: { warn() {} } });
  const c = creador.para("ana@zunto.co", { llm: null });
  c.guardarAjustes({ claudeKey: "sk-ant-123456789012" });
  const p = c.crear({ producto: { nombre: "Taladro", precio: 199900 }, fotos: ["https://fotos.test/1.jpg"], imagenes: 1, videos: 1 });
  c.planear(p.id);
  await espera(() => c.get(p.id).estado === "plan");

  // nuevo creativo de imagen escrito por la IA
  const r = c.idearCreativo(p.id, { tipo: "imagen", indicacion: "algo navideño" });
  const nuevo = r.creativos.at(-1);
  assert.equal(nuevo.id, "img2");
  assert.ok(nuevo.ideando, "queda marcado mientras la IA escribe");
  await espera(() => !c.get(p.id).creativos.find((x) => x.id === "img2").ideando);
  const listo = c.get(p.id).creativos.find((x) => x.id === "img2");
  assert.equal(listo.angulo, "Regalo perfecto");
  assert.match(listo.prompt, /Image1/);
  assert.equal(listo.copy.titulo, "El regalo ideal");
  // la IA recibió el concepto, los creativos que ya había y la indicación
  const pedido = pedidos.at(-1).messages[0].content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  assert.match(pedido, /Creativos que ya tiene la campaña/);
  assert.match(pedido, /algo navideño/);
  assert.match(pedido, /SOLO 1 creativo nuevo de IMAGEN/);
  assert.doesNotMatch(pedido, /Genera 1 creativos de imagen/);
  // los demás creativos no se tocan
  assert.equal(c.get(p.id).creativos.length, 3);
});

test("modelos de video: parámetros válidos para cada modelo", async () => {
  const { paramsVideo, MODELOS_VIDEO } = await import("../topview.js");
  assert.ok(MODELOS_VIDEO.some((m) => m.id === "Seedance 2.5"));
  assert.deepEqual(paramsVideo({ model: "Seedance 2.5", resolution: 480, duration: 12 }), { model: "Seedance 2.5", resolution: 480, duration: 12 });
  assert.deepEqual(paramsVideo({ model: "Wan 2.7 Reference to Video", resolution: 480, duration: 12 }), { model: "Wan 2.7 Reference to Video", resolution: 720, duration: 10 });
  assert.deepEqual(paramsVideo({ model: "MiniMax H3 Fast", resolution: 720, duration: 12 }), { model: "MiniMax H3 Fast", resolution: 480, duration: 12 });
  assert.equal(paramsVideo({ model: "Otro", resolution: 480, duration: 12 }).resolution, 480);
});

test("segunda tienda (bienestar y suplementos): marca propia y reglas de Meta e INVIMA", async () => {
  const { promptSistema, marcaDe, LEYENDA_SUPLEMENTO } = await import("../creadorCampanas.js");
  assert.deepEqual(marcaDe({ marca: "ZUNTO" }, { tienda: "zunto" }), { marca: "ZUNTO", rubro: "general" });
  const nueva = marcaDe({ marca: "ZUNTO" }, { tienda: "nueva" });
  assert.equal(nueva.marca, "DÍA UNO");
  assert.equal(nueva.rubro, "bienestar");
  assert.match(nueva.identidad, /#CBB596/);
  assert.match(promptSistema({ ...nueva }), /IDENTIDAD DE DÍA UNO[\s\S]*semicírculo color arena[\s\S]*PIDE POR WHATSAPP/);
  assert.match(promptSistema({ ...marcaDe({ identidadSegunda: "Paleta: verde" }, { tienda: "nueva" }) }), /Paleta: verde/);
  assert.equal(marcaDe({ marcaSegunda: "Dia Uno Wellness" }, { tienda: "nueva" }).marca, "Dia Uno Wellness");
  const b = promptSistema({ marca: "DÍA UNO", rubro: "bienestar" });
  assert.match(b, /director creativo de DÍA UNO, tienda online colombiana de bienestar y suplementos/);
  // v4.2: capas, persuasion, presupuesto de texto y auditoria; sin citas de salud de la etiqueta ni carruseles
  assert.match(b, /CUATRO CAPAS[\s\S]*ESPINA OBLIGATORIA[\s\S]*PRESUPUESTO DE TEXTO[\s\S]*AUDITORÍA/);
  assert.match(b, /citarlas es afirmarlas/);
  assert.match(b, /nada de carruseles/);
  assert.doesNotMatch(b, /La etiqueta dice: '/);
  assert.doesNotMatch(b, /regla 0/i, "sin piezas sobrepuestas no hay regla 0");
  const sp = promptSistema({ marca: "DÍA UNO", rubro: "bienestar", sobrepuesto: { logo: true, precio: true, leyenda: true } });
  assert.match(sp, /0\. PIEZAS QUE PONE DÍA UNO SOBRE LAS IMÁGENES/);
  assert.match(sp, /el logo, el sello del precio y la leyenda legal se agregan/);
  assert.match(sp, /deja libres, sin texto/);
  assert.match(b, /previene, alivia, trata ni cura/);
  assert.match(b, /¿Sufres de…\?/);
  assert.ok(b.includes(LEYENDA_SUPLEMENTO));
  assert.match(b, /ritual de la mañana/);
  // para que sirve: declaraciones de funcion aceptadas (EFSA) y las de la etiqueta
  assert.match(b, /Magnesio: "contribuye a disminuir el cansancio y la fatiga"/);
  assert.match(b, /contribuye al funcionamiento normal de los músculos/);
  assert.match(b, /contribuye al funcionamiento normal del sistema nervioso/);
  assert.match(b, /"¿Cansado\?" no/);
  assert.doesNotMatch(b, /polo negra|guarda puesta|amarillo/);
  const g = promptSistema({ marca: "ZUNTO" });
  assert.match(g, /polo negra/);
  assert.doesNotMatch(g, /suplemento dietario/);
});

test("las declaraciones de la etiqueta van en el mensaje a la IA", async () => {
  const { promptUsuario } = await import("../creadorCampanas.js");
  const base = { producto: { nombre: "Magnesio", precio: 79900 }, fotos: [], cantidades: { imagenes: 1, videos: 0 } };
  assert.doesNotMatch(promptUsuario(base), /Declaraciones de la etiqueta/);
  assert.match(promptUsuario({ ...base, declaraciones: "El magnesio contribuye al funcionamiento normal de los músculos." }), /Declaraciones de la etiqueta \(aprobadas/);
});

test("cada tienda usa su modelo en los videos", async () => {
  const { modeloDe } = await import("../creadorCampanas.js");
  const a = { fotoModelo: "https://x/zunto.jpg", fotoModeloSegunda: "https://x/diauno.jpg" };
  assert.equal(modeloDe(a, { tienda: "zunto" }), "https://x/zunto.jpg");
  assert.equal(modeloDe(a, { tienda: "nueva" }), "https://x/diauno.jpg");
  assert.equal(modeloDe({ fotoModelo: "z" }, { tienda: "nueva" }), "", "Día Uno sin modelo propia no usa la de Zunto");
});

test("importación masiva: la IA escribe solo la ficha de LucidSales", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "creador-"));
  let sistema = "";
  let usuario = "";
  const fetcher = async (url, op = {}) => {
    const body = JSON.parse(op.body);
    sistema = body.messages[0].content;
    usuario = body.messages[1].content;
    const ficha = { nombre: "Parlante GTS 1248 con micrófono", descripcion: "Parlante Bluetooth de 8 pulgadas.", modoUso: "1. Cárgalo", caracteristicas: "• Tamaño: 8 pulgadas", contenido: "1 parlante + 1 micrófono; control no incluido", bienvenida: "¡Hola! 🔊", faltan: ["potencia"] };
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(ficha) } }] }) };
  };
  const creador = crearCreadorCampanas({ baseDir: dir, credencialMeta: () => null, fetcher, log: { warn() {} } });
  const c = creador.para("ana@zunto.co", { llm: { apiKey: "k", modelo: "m" } });
  const r = await c.fichaIA({ producto: { id: "930615", nombre: "Parlante Gts 1248", descripcion: "EL PRODUCTO NO LLEVA CONTROL INCLUIDO" }, precio: 99900, buscarWeb: "no" });
  assert.equal(r.ficha.nombre, "Parlante GTS 1248 con micrófono");
  assert.match(r.ficha.contenido, /no incluido/);
  assert.match(sistema, /SOLO los campos de la ficha/);
  assert.match(usuario, /NO LLEVA CONTROL/);
  assert.match(usuario, /\$99\.900/);
  // segunda tienda: reglas de suplementos y su marca
  await c.fichaIA({ producto: { nombre: "Magnesio" }, tienda: "nueva", buscarWeb: "no" });
  assert.match(sistema, /DÍA UNO/);
  assert.match(sistema, /suplemento dietario/);
});

test("importación con IA: busca en internet solo si se activa (Claude y OpenAI)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "creador-"));
  const llamadas = [];
  const ficha = { nombre: "Parlante", descripcion: "Parlante de 8 pulgadas.", modoUso: "", caracteristicas: "", contenido: "", bienvenida: "", faltan: [] };
  const fetcher = async (url, op = {}) => {
    const body = JSON.parse(op.body);
    llamadas.push({ url: String(url), body });
    if (String(url).endsWith("/responses")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          output: [
            { type: "web_search_call" },
            { type: "message", content: [{ type: "output_text", text: "Busqué. " + JSON.stringify(ficha), annotations: [{ type: "url_citation", url: "https://fabricante.test/gts1248", title: "GTS 1248" }] }] },
          ],
        }),
      };
    }
    if (String(url).includes("anthropic")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          stop_reason: "end_turn",
          content: [
            { type: "text", text: "Voy a buscar {el modelo}." },
            { type: "server_tool_use", name: "web_search" },
            { type: "web_search_tool_result", content: [{ type: "web_search_result", url: "https://tienda.test/p", title: "Ficha" }] },
            { type: "text", text: JSON.stringify(ficha) },
          ],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(ficha) } }] }) };
  };
  const creador = crearCreadorCampanas({ baseDir: dir, credencialMeta: () => null, fetcher, log: { warn() {} } });
  const c = creador.para("ana@zunto.co", { llm: { apiKey: "k", modelo: "m" } });
  const larga = `Parlante de 8 pulgadas, batería de 1200 mAh. ${"x".repeat(800)}`;
  // descripcion larga + "corta": no busca
  await c.fichaIA({ producto: { nombre: "P", descripcion: larga } });
  assert.match(llamadas.at(-1).url, /chat\/completions/);
  // descripcion corta: busca (OpenAI -> Responses con web_search) y trae las fuentes
  const r = await c.fichaIA({ producto: { nombre: "P", descripcion: "corta" } });
  assert.match(llamadas.at(-1).url, /\/responses$/);
  assert.equal(llamadas.at(-1).body.tools[0].type, "web_search");
  assert.deepEqual(r.ficha.fuentes.map((f) => f.url), ["https://fabricante.test/gts1248"]);
  assert.match(llamadas.at(-1).body.instructions, /buscar en internet/);
  // apagado: nunca busca
  await c.fichaIA({ producto: { nombre: "P", descripcion: "corta" }, buscarWeb: "no" });
  assert.match(llamadas.at(-1).url, /chat\/completions/);
  // con Claude: herramienta web_search de Anthropic y fuentes de sus resultados
  c.guardarAjustes({ claudeKey: "sk-ant-x" });
  const r2 = await c.fichaIA({ producto: { nombre: "P", descripcion: larga }, buscarWeb: "siempre" });
  assert.equal(llamadas.at(-1).body.tools[0].type, "web_search_20250305");
  assert.equal(r2.ficha.nombre, "Parlante");
  assert.deepEqual(r2.ficha.fuentes.map((f) => f.url), ["https://tienda.test/p"]);
});

test("descripción pobre: corta, o larga sin ningún dato concreto", async () => {
  const { descripcionPobre } = await import("../creadorCampanas.js");
  const stain = `STAIN MOUTHWASH es un enjuague bucal pensado para complementar la rutina diaria de higiene oral, ayudando a mantener una sensación de limpieza y frescura después del cepillado.
Su uso frecuente permite llegar a zonas de difícil acceso, dejando una sensación agradable en la boca y convirtiéndose en un excelente complemento para quienes buscan cuidar la apariencia de su sonrisa y mantener un aliento fresco.
Ideal para:
* Complementar el cepillado diario.
* Mantener una sensación prolongada de frescura.
* Apoyar una rutina de higiene bucal más completa.
* Personas que consumen con frecuencia café, té u otras bebidas que pueden afectar visualmente la apariencia de los dientes.`;
  assert.equal(descripcionPobre(stain), true, "larga pero sin datos");
  assert.equal(descripcionPobre("corta"), true);
  assert.equal(descripcionPobre(`${stain}\nContenido: 500 ml. Sabor menta.`), false);
  assert.equal(descripcionPobre(`${stain}\nTaladro de 21V con batería de 2000 mAh`), false);
  assert.equal(descripcionPobre(`${stain}\n• Potencia: 800\n• Velocidad: 3`), false);
});

test("plan pegado (JSON hecho fuera): mismo formato, modelo Image1 se renumera a la del Creador", () => {
  const json = JSON.stringify({
    concepto: "Todo el taller en un maletín",
    creativos: [
      { tipo: "imagen", angulo: "Todo esto por…", prompt: "flat lay del estuche de Image2, según Image2 e Image3", copy: { texto: "t", titulo: "Todo este kit", descripcion: "d" } },
      { tipo: "imagen", angulo: "Sin cable", prompt: "La misma persona de Image1 ajusta la moto. Producto según Image3", copy: { texto: "t" } },
      { tipo: "video", angulo: "Unboxing", prompt: "La misma persona de <<<Image1>>> abre el kit; según <<<Image2>>>, <<<Image3>>> y <<<Image4>>>", copy: { texto: "t" } },
    ],
    ficha: { descripcion: "Llave de impacto", modoUso: "1. Carga", caracteristicas: "• Tipo", contenido: "1 llave" },
    bienvenida: "¡Hola!",
    mensajePredefinido: "Quiero info",
    faltan: ["Torque"],
  });
  const { plan, cantidades, avisos } = importarPlanJSON("```json\n" + json + "\n```", { fotos: 3, conModelo: true });
  assert.deepEqual(cantidades, { imagenes: 2, videos: 1 });
  assert.equal(plan.creativos.length, 3);
  assert.equal(plan.creativos[0].prompt, "flat lay del estuche de Image1, según Image1 e Image2");
  assert.equal(plan.creativos[1].prompt, "La misma persona de Image4 ajusta la moto. Producto según Image2");
  assert.equal(plan.creativos[2].prompt, "La misma persona de <<<Image4>>> abre el kit; según <<<Image1>>>, <<<Image2>>> y <<<Image3>>>");
  assert.equal(plan.ficha.descripcion, "Llave de impacto");
  assert.equal(plan.bienvenida, "¡Hola!");
  assert.match(avisos[0], /modelo era Image1/);
  // sin modelo ni fotos suficientes: se avisa
  const sinModelo = importarPlanJSON(json, { fotos: 2, conModelo: false });
  assert.ok(sinModelo.avisos.some((a) => /no tiene foto de modelo/.test(a)));
  assert.ok(sinModelo.avisos.some((a) => /nombran hasta Image3/.test(a)));
  // JSON roto
  assert.throws(() => importarPlanJSON("hola", { fotos: 1 }), /No es un JSON válido/);
  assert.throws(() => importarPlanJSON('{"concepto":"x"}', { fotos: 1 }), /no trae «creativos»/);
});

test("la revision automatica frena el envio a TopView si hay algo que Meta/INVIMA rechaza", async () => {
  const { c, llamadas } = armar();
  c.guardarAjustes({ topviewKey: "clave-topview-123", topviewUid: "u1", cuentaId: "111", paginaId: "PAG1" });
  const p = c.crear({ producto: { nombre: "Magnesio", precio: 69900 }, fotos: ["https://fotos.test/1.jpg"], imagenes: 1, videos: 0, tienda: "nueva" });
  c.importarPlan(
    p.id,
    JSON.stringify({
      creativos: [{ tipo: "imagen", angulo: "Malo", prompt: 'Textos: "Elimina el cansancio en 7 días"; "$69.900". Look: x', copy: { texto: "$69.900", titulo: "t" } }],
    }),
  );
  const conRev = c.get(p.id).creativos[0];
  assert.ok(conRev.revision.some((r) => r.nivel === "error"), "trae errores de revision");
  await assert.rejects(() => c.generar(p.id), /La revisión encontró problemas en «Malo»/);
  assert.equal(llamadas.filter((l) => l.u.includes("image_edit/task/submit")).length, 0, "no se gastaron creditos");
  const g = await c.generar(p.id, { forzar: true });
  assert.equal(g.creativos[0].estado, "generando");
  // al corregirlo, la revision se limpia
  c.editar(p.id, { creativos: [{ id: "img1", prompt: 'Textos: "Una cápsula al día". Look: x', copy: { texto: "Una al día. $69.900\nEste producto es un suplemento dietario, no es un medicamento y no suple una alimentación equilibrada." } }] });
  assert.equal(c.get(p.id).creativos[0].revision, undefined);
});

test("límite de tareas a la vez en TopView: quedan en cola y se mandan solas", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "creador-"));
  const f = falso();
  let lleno = true;
  const enviados = [];
  const fetcher = async (url, op = {}) => {
    if (String(url).includes("/task/submit")) {
      if (lleno) {
        return { ok: true, status: 200, headers: { get: () => "" }, json: async () => ({ code: "400", message: "The task of creating the Board failed: You've reached your active task limit. Upgrade to unlock higher concurrency." }) };
      }
      enviados.push(String(url));
    }
    return f.fetcher(url, op);
  };
  const creador = crearCreadorCampanas({ baseDir: dir, credencialMeta: () => null, fetcher, log: { warn() {}, log() {} }, esperaVideoMs: 1 });
  const c = creador.para("ana@zunto.co", { llm: { base: "https://ia.test/v1", modelo: "m", apiKey: "k" } });
  c.guardarAjustes({ topviewKey: "clave-topview-123", topviewUid: "u1" });
  const p = c.crear({ producto: { nombre: "Taladro", precio: 199900 }, fotos: ["https://fotos.test/1.jpg"], imagenes: 1, videos: 1 });
  c.importarPlan(p.id, JSON.stringify(PLAN));
  const g = await c.generar(p.id);
  assert.deepEqual(g.creativos.map((x) => x.estado), ["en-cola", "en-cola"]);
  assert.match(g.creativos[0].error, /En cola/);
  // sigue lleno: no pasa nada
  await creador.revisarTareas();
  assert.deepEqual(c.get(p.id).creativos.map((x) => x.estado), ["en-cola", "en-cola"]);
  // se libero: la siguiente revision los manda
  lleno = false;
  await creador.revisarTareas();
  assert.deepEqual(c.get(p.id).creativos.map((x) => x.estado), ["generando", "generando"]);
  assert.equal(enviados.length, 2);
});
