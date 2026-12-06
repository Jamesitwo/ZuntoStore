// Validador de direcciones propio: formato + Google Maps (fetch falso).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  restoEsBarrio,
  calificar,
  candidatosNumeroPegado,
  crearValidadorDireccion,
  evaluarGeocodificacion,
  mismoLugar,
} from "../validadorDireccion.js";

const comp = (municipio, depto) => [
  { long_name: municipio, types: ["locality", "political"] },
  { long_name: depto, types: ["administrative_area_level_1", "political"] },
  { long_name: "Colombia", types: ["country", "political"] },
];
const ok = ({ tipo = "street_address", precision = "ROOFTOP", municipio = "Medellín", depto = "Antioquia", parcial = false, texto = "Cra. 40 #23-23, Medellín, Antioquia, Colombia" } = {}) => ({
  status: "OK",
  results: [
    {
      formatted_address: texto,
      types: [tipo],
      partial_match: parcial || undefined,
      geometry: { location: { lat: 6.24, lng: -75.57 }, location_type: precision },
      address_components: comp(municipio, depto),
    },
  ],
});

/** Google falso: responde segun la direccion pedida (o una funcion). */
function armar(respuestas, { conKey = true } = {}) {
  const pedidas = [];
  const fetcher = async (url) => {
    const q = new URL(url).searchParams;
    pedidas.push(q.get("address"));
    const dir = q.get("address");
    const r = typeof respuestas === "function" ? respuestas(dir) : respuestas;
    return { json: async () => r };
  };
  const ruta = path.join(os.tmpdir(), `mapas-${Date.now()}-${Math.random()}.json`);
  const v = crearValidadorDireccion({
    ruta,
    config: conKey ? { GOOGLE_MAPS_KEY: "AIza-clave-de-prueba-123456" } : {},
    fetcher,
    log: { warn() {} },
  });
  return { v, pedidas, ruta };
}

test("mismoLugar tolera tildes y «D.C.»", () => {
  assert.equal(mismoLugar("Bogota D.C.", "Bogotá"), true);
  assert.equal(mismoLugar("Cartagena de Indias", "Cartagena"), true);
  assert.equal(mismoLugar("Bello", "Medellín"), false);
});

test("numero pegado: arma los candidatos posibles", () => {
  assert.deepEqual(candidatosNumeroPegado("cr 21 #1212, centro"), ["Cra 21 # 12-12, Centro", "Cra 21 # 1-212, Centro"]);
  // sin "#": via y luego el numero pegado
  assert.deepEqual(candidatosNumeroPegado("Calle 7A 1375"), ["Calle 7A # 13-75", "Calle 7A # 1-375"]);
  assert.deepEqual(candidatosNumeroPegado("Calle 5 #123"), ["Calle 5 # 1-23", "Calle 5 # 12-3"]);
  assert.deepEqual(candidatosNumeroPegado("Cra 40 # 23-23"), []);
});

test("Google: placa exacta en la ciudad del pedido", () => {
  const r = evaluarGeocodificacion(ok(), { ciudad: "Medellin", departamento: "Antioquia" });
  assert.equal(r.veredicto, "exacta");
  assert.match(r.mapa, /google\.com\/maps/);
});

test("Google: solo la calle o coincidencia parcial = aproximada", () => {
  assert.equal(evaluarGeocodificacion(ok({ tipo: "route", precision: "GEOMETRIC_CENTER" }), { ciudad: "Medellín" }).veredicto, "aproximada");
  const parcial = evaluarGeocodificacion(ok({ parcial: true }), { ciudad: "Medellín" });
  assert.equal(parcial.veredicto, "aproximada");
  assert.match(parcial.detalle, /parcial/);
});

test("Google: la encuentra en otra ciudad = otra-ciudad", () => {
  const r = evaluarGeocodificacion(ok({ municipio: "Bello" }), { ciudad: "Medellín", departamento: "Antioquia" });
  assert.equal(r.veredicto, "otra-ciudad");
  assert.match(r.detalle, /Bello/);
});

test("Google: key rechazada da un error claro", () => {
  assert.throws(
    () => evaluarGeocodificacion({ status: "REQUEST_DENIED", error_message: "API key not valid" }),
    /rechazó la API key/,
  );
});

test("valida: buen formato y existe -> valida, con la direccion escrita bien", async () => {
  const { v, pedidas, ruta } = armar(ok());
  const r = await v.validar({ direccion: "cra 40#23-23, centro", ciudad: "Medellín", departamento: "Antioquia" });
  assert.equal(r.veredicto, "valida");
  assert.equal(r.sugerida, "Cra 40 # 23-23, Centro");
  // a Google va solo la calle (el barrio queda en la direccion final)
  assert.match(pedidas[0], /^Cra 40 # 23-23, Medellín, Antioquia, Colombia$/);
  // segunda vez: sale de la cache, no gasta otra consulta
  await v.validar({ direccion: "cra 40#23-23, centro", ciudad: "Medellín", departamento: "Antioquia" });
  assert.equal(pedidas.length, 1);
  fs.rmSync(ruta, { force: true });
});

test("valida: formato bien pero Google solo ubica la calle -> revisar", async () => {
  const { v, ruta } = armar(ok({ tipo: "route", precision: "GEOMETRIC_CENTER" }));
  const r = await v.validar({ direccion: "Calle 10 # 5-20, Laureles", ciudad: "Medellín" });
  assert.equal(r.veredicto, "revisar");
  assert.match(r.resumen, /solo la calle/);
  fs.rmSync(ruta, { force: true });
});

test("valida: en otra ciudad -> invalida", async () => {
  const { v, ruta } = armar(ok({ municipio: "Envigado" }));
  const r = await v.validar({ direccion: "Calle 10 # 5-20, Laureles", ciudad: "Medellín" });
  assert.equal(r.veredicto, "invalida");
  fs.rmSync(ruta, { force: true });
});

test("valida: sin nomenclatura -> invalida sin preguntarle a Google", async () => {
  const { v, pedidas, ruta } = armar(ok());
  const r = await v.validar({ direccion: "casa verde al lado de la panaderia", ciudad: "Medellín" });
  assert.equal(r.veredicto, "invalida");
  assert.equal(r.sugerida, null);
  assert.equal(pedidas.length, 1, "consulta el texto tal cual solo para informar");
  fs.rmSync(ruta, { force: true });
});

test("valida: numero pegado -> el mapa elige el candidato que existe", async () => {
  // solo "Calle 5 # 12-3" existe como placa
  const { v, ruta } = armar((dir) =>
    dir.startsWith("Calle 5 # 12-3") ? ok() : ok({ tipo: "route", precision: "GEOMETRIC_CENTER" }),
  );
  const r = await v.validar({ direccion: "Calle 5 #123, Centro", ciudad: "Medellín" });
  assert.equal(r.veredicto, "valida");
  assert.equal(r.sugerida, "Calle 5 # 12-3, Centro");
  assert.equal(r.formato.origen, "reglas+mapa");
  fs.rmSync(ruta, { force: true });
});

test("valida: numero pegado que el mapa no confirma -> invalida", async () => {
  const { v, ruta } = armar({ status: "ZERO_RESULTS", results: [] });
  const r = await v.validar({ direccion: "cr 21 #1212, centro", ciudad: "Medellín" });
  assert.equal(r.veredicto, "invalida");
  assert.equal(r.sugerida, null);
  fs.rmSync(ruta, { force: true });
});

test("valida: oficina de transportadora no se busca en el mapa", async () => {
  const { v, pedidas, ruta } = armar(ok());
  const r = await v.validar({ direccion: "Oficina Interrapidisimo Sincelejo", ciudad: "Sincelejo" });
  assert.equal(r.veredicto, "oficina");
  assert.equal(pedidas.length, 0);
  fs.rmSync(ruta, { force: true });
});

test("sin barrio ni referencia: avisa", async () => {
  const { v, ruta } = armar(ok());
  const r = await v.validar({ direccion: "Cra 40 # 23-23", ciudad: "Medellín" });
  assert.match(r.avisos.join(" "), /barrio/);
  fs.rmSync(ruta, { force: true });
});

test("sin API key: solo formato, queda en revisar", async () => {
  const { v, pedidas, ruta } = armar(ok(), { conKey: false });
  const r = await v.validar({ direccion: "Cra 40 # 23-23, Centro", ciudad: "Medellín" });
  assert.equal(r.veredicto, "revisar");
  assert.equal(pedidas.length, 0);
  assert.match(r.avisos.join(" "), /API key/);
  fs.rmSync(ruta, { force: true });
});

test("la key se guarda enmascarada y se puede borrar", () => {
  const { v, ruta } = armar(ok(), { conKey: false });
  assert.throws(() => v.guardar({ apiKey: "corta" }), /no parece válida/);
  const e = v.guardar({ apiKey: "AIzaSyD-una-clave-larga-de-prueba" });
  assert.equal(e.configurada, true);
  assert.equal(e.origen, "panel");
  assert.equal(e.apiKeyVista, "AIza…ueba");
  assert.equal(v.borrar().configurada, false);
  fs.rmSync(ruta, { force: true });
});

// --------------------------------------------------------- endpoints
import { crearServidor } from "../servidor.js";

test("endpoints: validar usa la ciudad del pedido y guardar actualiza LucidSales", async () => {
  const API_KEY = "k".repeat(40);
  const pedido = {
    id: 7, idPedido: 70, idEmpresa: 6881, Nombre: "Ana", Movil: "3001112233",
    Direccion: "cra 40#23-23, centro", Pais: 47, Departamento: 2, Ciudad: 71,
    EstadoPedido: 0, Json: "[]", Observaciones: "[]",
  };
  const actualizados = [];
  const cliente = {
    async obtenerPedido() { return { ...pedido }; },
    async actualizarPedido(body) { actualizados.push(body); return { ok: true, msg: "ok" }; },
  };
  const llamadas = [];
  const validadorDireccion = {
    async validar(x) { llamadas.push(x); return { veredicto: "valida", sugerida: "Cra 40 # 23-23, Centro", resumen: "ok" }; },
    estado: () => ({}), guardar: () => ({}), borrar: () => ({}), probar: async () => ({ ok: true }),
  };
  const inter = { async nombresDeIds() { return { departamento: "Antioquia", municipio: "Medellín" }; } };
  const server = crearServidor({
    config: { API_KEY, CORS_ORIGIN: "*", CONVERSACION: path.join(os.tmpdir(), `conv-${Date.now()}.jsonl`) },
    cliente, inter, validadorDireccion,
    historial: { registrar() {}, listar: () => [] },
    subidaAuto: { estadoPedido: () => null, config: () => ({}), ultimos: () => [] },
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (ruta, cuerpo) =>
    fetch(base + ruta, { method: "POST", headers: { "x-api-key": API_KEY, "content-type": "application/json" }, body: JSON.stringify(cuerpo) })
      .then(async (r) => ({ status: r.status, json: await r.json() }));
  try {
    const v = await post("/api/pedidos/7/direccion/validar", {});
    assert.equal(v.status, 200, JSON.stringify(v.json));
    assert.equal(v.json.veredicto, "valida");
    assert.deepEqual(
      { direccion: llamadas[0].direccion, ciudad: llamadas[0].ciudad, departamento: llamadas[0].departamento },
      { direccion: "cra 40#23-23, centro", ciudad: "Medellín", departamento: "Antioquia" },
    );

    const g = await post("/api/pedidos/7/direccion", { direccion: "Cra 40 # 23-23, Centro" });
    assert.equal(g.status, 200, JSON.stringify(g.json));
    assert.equal(actualizados.length, 1);
    assert.equal(actualizados[0].Direccion, "Cra 40 # 23-23, Centro");
    assert.equal(actualizados[0].EstadoPedido, 0, "no toca el estado");
    assert.equal(actualizados[0].Ciudad, 71, "conserva la ciudad");

    const corta = await post("/api/pedidos/7/direccion", { direccion: "x" });
    assert.equal(corta.status, 400);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("calificacion: formato 40 + mapa hasta 50 + barrio 10", () => {
  const f = { ok: true };
  assert.equal(calificar({ formato: f, mapa: { veredicto: "exacta" }, tieneBarrio: true }).puntos, 100);
  assert.equal(calificar({ formato: f, mapa: { veredicto: "exacta" }, tieneBarrio: false }).puntos, 90);
  assert.equal(calificar({ formato: f, mapa: { veredicto: "aproximada", tipos: ["route"] }, tieneBarrio: true }).puntos, 75);
  assert.equal(calificar({ formato: f, mapa: { veredicto: "aproximada", tipos: ["route"], parcial: true }, tieneBarrio: false }).puntos, 55);
  assert.equal(calificar({ formato: f, mapa: { veredicto: "no-encontrada" }, tieneBarrio: true }).puntos, 50);
  assert.equal(calificar({ formato: f, mapa: { veredicto: "otra-ciudad" }, tieneBarrio: true }).puntos, 10);
  assert.equal(calificar({ formato: { ok: false }, mapa: { veredicto: "exacta" }, tieneBarrio: true }).puntos, 0);
  const sinMapa = calificar({ formato: f, mapa: null, tieneBarrio: true });
  assert.equal(sinMapa.puntos, 50);
  assert.equal(sinMapa.verificada, false);
});

test("validar devuelve la calificacion", async () => {
  const { v, ruta } = armar(ok());
  const r = await v.validar({ direccion: "Cra 40 # 23-23, Centro", ciudad: "Medellín" });
  assert.equal(r.calificacion.puntos, 100);
  assert.equal(r.calificacion.verificada, true);
  fs.rmSync(ruta, { force: true });
});

test("el nombre de la ciudad no cuenta como barrio", () => {
  assert.equal(restoEsBarrio("Calle Bogotá", ["Bogotá D.C.", "Cundinamarca"]), false);
  assert.equal(restoEsBarrio("Colombia", []), false);
  assert.equal(restoEsBarrio("Barrio Centro", ["Medellín"]), true);
  assert.equal(restoEsBarrio("Chapinero Alto", ["Bogotá"]), true);
});

test("pueblo: si Google no tiene la placa no frena (sin cobertura)", async () => {
  // Google solo ubica el municipio
  const { v, ruta } = armar(ok({ tipo: "locality", precision: "APPROXIMATE", municipio: "Chinú", depto: "Córdoba" }));
  const r = await v.validar({ direccion: "Calle 10 # 5-20, Centro", ciudad: "Chinú", departamento: "Córdoba" });
  assert.equal(r.mapa.sinCobertura, true);
  assert.equal(r.calificacion.verificada, false);
  assert.match(r.resumen, /no tiene las calles/);
  fs.rmSync(ruta, { force: true });
});

test("pueblo: si Google la ubica en OTRO municipio no frena (adivina)", async () => {
  const { v, ruta } = armar(ok({ municipio: "Montería", depto: "Córdoba" }));
  const r = await v.validar({ direccion: "Car 5, 4-98 calle Bogotá", ciudad: "Ayapel", departamento: "Córdoba" });
  assert.equal(r.veredicto, "revisar");
  assert.equal(r.mapa.sinCobertura, true);
  assert.equal(r.calificacion.verificada, false);
  assert.equal(r.calificacion.puntos, 50); // formato 40 + referencia 10
  assert.match(r.mapa.detalle, /Montería/);
  fs.rmSync(ruta, { force: true });
});

test("ciudad principal: en OTRO municipio si frena", async () => {
  const { v, ruta } = armar(ok({ municipio: "Bello" }));
  const r = await v.validar({ direccion: "Calle 10 # 5-20, Centro", ciudad: "Medellín", departamento: "Antioquia" });
  assert.equal(r.veredicto, "invalida");
  assert.equal(r.calificacion.verificada, true);
  fs.rmSync(ruta, { force: true });
});

test("ciudad principal: si Google no encuentra la placa, si cuenta", async () => {
  const { v, ruta } = armar(ok({ tipo: "locality", precision: "APPROXIMATE" }));
  const r = await v.validar({ direccion: "Calle 10 # 5-20, Centro", ciudad: "Medellín", departamento: "Antioquia" });
  assert.equal(r.mapa.sinCobertura, undefined);
  assert.equal(r.calificacion.verificada, true);
  assert.equal(r.calificacion.puntos, 50);
  fs.rmSync(ruta, { force: true });
});

test("Bogotá: Google la pone en el departamento «Bogotá», LucidSales en Cundinamarca", async () => {
  const { v, ruta } = armar(ok({ municipio: "Bogotá", depto: "Bogotá" }));
  const r = await v.validar({ direccion: "Cra 5 # 4-98, Centro", ciudad: "Bogota", departamento: "Cundinamarca" });
  assert.equal(r.veredicto, "valida");
  assert.equal(r.mapa.veredicto, "exacta");
  fs.rmSync(ruta, { force: true });
});

test("numero pegado sin «#»: Google dice como se separa (aunque no tenga la placa)", async () => {
  // lo que respondio Google para Puerto Lleras: coincidencia parcial
  const { v, ruta } = armar(
    ok({ tipo: "route", precision: "GEOMETRIC_CENTER", parcial: true, municipio: "Puerto Lleras", depto: "Meta", texto: "Cl. 7ª # 13-75, Puerto Lleras, Meta, Colombia" }),
  );
  const r = await v.validar({ direccion: "Calle 7A 1375, sobre la avenida central", ciudad: "Puerto Lleras", departamento: "Meta" });
  assert.equal(r.formato.ok, true);
  assert.equal(r.sugerida, "Calle 7A # 13-75, Sobre la avenida central");
  assert.match(r.formato.detalle, /así la lee Google/);
  // pueblo: el mapa no tiene la placa -> no frena
  assert.equal(r.mapa.sinCobertura, true);
  assert.equal(r.calificacion.puntos, 50);
  fs.rmSync(ruta, { force: true });
});

test("numero pegado en pueblo: si Google solo ubica el pueblo, 4 cifras se leen 2-2", async () => {
  // lo que paso en Puerto Lleras: Google solo devolvio el municipio
  const { v, ruta } = armar(
    ok({ tipo: "locality", precision: "APPROXIMATE", parcial: true, municipio: "Puerto Lleras", depto: "Meta", texto: "Puerto Lleras, Meta, Colombia" }),
  );
  const r = await v.validar({ direccion: "Calle 7A 1375, sobre la avenida central", ciudad: "Puerto Lleras", departamento: "Meta" });
  assert.equal(r.formato.ok, true);
  assert.equal(r.sugerida, "Calle 7A # 13-75, Sobre la avenida central");
  assert.match(r.formato.detalle, /lectura habitual/);
  assert.equal(r.calificacion.verificada, false); // pueblo: no frena
  fs.rmSync(ruta, { force: true });
});

test("numero pegado de 3 cifras en pueblo sin ayuda de Google: no se adivina", async () => {
  const { v, ruta } = armar(ok({ tipo: "locality", precision: "APPROXIMATE", municipio: "Puerto Lleras", depto: "Meta", texto: "Puerto Lleras, Meta, Colombia" }));
  const r = await v.validar({ direccion: "Calle 7A 137", ciudad: "Puerto Lleras", departamento: "Meta" });
  assert.equal(r.formato.ok, false);
  fs.rmSync(ruta, { force: true });
});

test("pueblo con formato invalido: «otra ciudad» de Google no sale como error del mapa", async () => {
  const { v, ruta } = armar(ok({ tipo: "route", precision: "GEOMETRIC_CENTER", municipio: "Salento", depto: "Quindío" }));
  const r = await v.validar({ direccion: "Manzana A, casa 14", ciudad: "Quimbaya", departamento: "Quindío" });
  assert.equal(r.veredicto, "invalida"); // por el formato (falta el barrio)
  assert.match(r.resumen, /barrio/);
  assert.equal(r.mapa.sinCobertura, true);
  fs.rmSync(ruta, { force: true });
});

test("manzana con el barrio en las referencias: valida", async () => {
  const { v, ruta } = armar(ok({ tipo: "locality", precision: "APPROXIMATE", municipio: "Quimbaya", depto: "Quindío" }));
  const r = await v.validar({ direccion: "Manzana A, casa 14", referencias: "Barrio Los Pinos", ciudad: "Quimbaya", departamento: "Quindío" });
  assert.equal(r.formato.ok, true);
  assert.equal(r.sugerida, "Mz A Cs 14, Barrio Los Pinos");
  fs.rmSync(ruta, { force: true });
});

test("Google pone el barrio como localidad pero la ciudad esta en la direccion: es de la ciudad", () => {
  const r = evaluarGeocodificacion(
    {
      status: "OK",
      results: [
        {
          formatted_address: "VILLA CIELO, Montería, Córdoba, Colombia",
          types: ["locality", "political"],
          geometry: { location: { lat: 8.75, lng: -75.84 }, location_type: "APPROXIMATE" },
          address_components: [
            { long_name: "VILLA CIELO", types: ["locality", "political"] },
            { long_name: "Montería", types: ["administrative_area_level_2", "political"] },
            { long_name: "Córdoba", types: ["administrative_area_level_1", "political"] },
          ],
        },
      ],
    },
    { ciudad: "Monteria", departamento: "Córdoba" },
  );
  assert.equal(r.veredicto, "aproximada");
  assert.equal(r.municipio, "Montería");
  assert.match(r.detalle, /solo el barrio/);
});

test("manzana y casa: un punto aproximado en el municipio vecino no la invalida", async () => {
  // Google no ubica "Mz 28 Cs 13" y tantea un plus code en Ricaurte (al lado de Girardot)
  const { v, ruta } = armar(ok({ tipo: "plus_code", precision: "GEOMETRIC_CENTER", municipio: "Ricaurte", depto: "Cundinamarca", texto: "76JP+4H, Girardot-Carmen De Apicalá, Ricaurte, Cundinamarca, Colombia" }));
  const r = await v.validar({ direccion: "Conjunto José María Córdoba, Manzana 28 Casa 13", ciudad: "Girardot", departamento: "Cundinamarca" });
  assert.notEqual(r.veredicto, "invalida", r.resumen);
  assert.equal(r.mapa.sinCobertura, true);
  assert.match(r.resumen, /manzana y casa/);
  assert.ok(r.calificacion.puntos >= 50, `calificación ${r.calificacion.puntos}`);
  fs.rmSync(ruta, { force: true });
});

test("con calle y placa en otra ciudad (no un punto aproximado) sí se invalida", async () => {
  const { v, ruta } = armar(ok({ tipo: "route", precision: "GEOMETRIC_CENTER", municipio: "Ricaurte", depto: "Cundinamarca", texto: "Cl. 10, Ricaurte, Cundinamarca, Colombia" }));
  const r = await v.validar({ direccion: "Calle 10 # 5-20, Centro", ciudad: "Girardot", departamento: "Cundinamarca" });
  assert.equal(r.veredicto, "invalida");
  fs.rmSync(ruta, { force: true });
});

test("número pegado con 'No.' / 'n' en lugar de '#': Calle 10 No. 1957 → el mapa decide entre 19-57 y 1-957", async () => {
  const { candidatosNumeroPegado } = await import("../validadorDireccion.js");
  assert.deepEqual(candidatosNumeroPegado("Calle 10 No. 1957"), ["Calle 10 # 19-57", "Calle 10 # 1-957"]);
  assert.deepEqual(candidatosNumeroPegado("Calle 10 n 1957"), ["Calle 10 # 19-57", "Calle 10 # 1-957"]);
  // con guion no esta pegado
  assert.deepEqual(candidatosNumeroPegado("Calle 10 No. 19-57"), []);
});

test("puntos sueltos: Calle 4. Sur #.1193 → número pegado, el mapa decide entre 11-93 y 1-193", async () => {
  const { candidatosNumeroPegado } = await import("../validadorDireccion.js");
  const { validarDireccion } = await import("../direccionColombia.js");
  assert.deepEqual(candidatosNumeroPegado("Calle 4. Sur #.1193"), ["Calle 4 Sur # 11-93", "Calle 4 Sur # 1-193"]);
  assert.equal(validarDireccion("Calle 4. Sur #.11-93").normalizada, "Calle 4 Sur # 11-93");
});

test("Google marca 'parcial' pero devuelve la misma placa: cuenta como exacta", async () => {
  const { evaluarGeocodificacion } = await import("../validadorDireccion.js");
  const r = (dir) => ({
    status: "OK",
    results: [{ formatted_address: `${dir}, Rafael Uribe Uribe, Bogotá, D.C., Colombia`, types: ["street_address"], partial_match: true, geometry: { location_type: "GEOMETRIC_CENTER", location: { lat: 4.57, lng: -74.1 } }, address_components: [{ long_name: "Bogotá", types: ["locality"] }, { long_name: "Bogotá, D.C.", types: ["administrative_area_level_1"] }] }],
  });
  assert.equal(evaluarGeocodificacion(r("Cl. 32 B Sur # 19-34"), { ciudad: "Bogota", direccion: "Calle 32B Sur # 19-34" }).veredicto, "exacta");
  assert.equal(evaluarGeocodificacion(r("Cl. 32 B Sur # 19-40"), { ciudad: "Bogota", direccion: "Calle 32B Sur # 19-34" }).veredicto, "aproximada");
});

test("cruce antes del # y placa después: «Krera 1 Bis 9 # 10» = Cra 1 Bis # 9-10 (lo confirma el mapa)", () => {
  assert.deepEqual(candidatosNumeroPegado("Krera 1 Bis 9 # 10, Barrio Bista Almar (x la cancha Brisas del Mar)"), [
    "Cra 1 Bis # 9-10, Barrio Bista Almar (x la cancha Brisas del Mar)",
  ]);
  assert.deepEqual(candidatosNumeroPegado("Calle 5 12 # 30"), ["Calle 5 # 12-30"]);
  assert.deepEqual(candidatosNumeroPegado("Calle 5 # 12-30"), []);
  assert.deepEqual(candidatosNumeroPegado("Calle 10 No. 1957"), ["Calle 10 # 19-57", "Calle 10 # 1-957"]);
});

test("tres números sin # ni guion: «Calle 52 D7 H23» = Calle 52D # 7H-23 (lo confirma el mapa)", () => {
  assert.deepEqual(candidatosNumeroPegado("Calle 52 D7 H23, diagonal a mercadito El Guerrero"), [
    "Calle 52D # 7H-23, Diagonal a mercadito El Guerrero",
  ]);
  assert.deepEqual(candidatosNumeroPegado("Calle 52D 7H 23"), ["Calle 52D # 7H-23"]);
  assert.deepEqual(candidatosNumeroPegado("Calle 5 12 30"), ["Calle 5 # 12-30"]);
  // los casos de antes siguen igual
  assert.deepEqual(candidatosNumeroPegado("Calle 7A 1375"), ["Calle 7A # 13-75", "Calle 7A # 1-375"]);
  assert.deepEqual(candidatosNumeroPegado("Carrera 3 # 4-5"), []);
});

test("esquina + número de casa: el mapa decide sobre cuál vía queda la casa", () => {
  assert.deepEqual(candidatosNumeroPegado("Calle 10 Sur con Carrera 18, Casa 33, después de la tienda"), [
    "Calle 10 Sur # 18-33, Después de la tienda",
    "Cra 18 # 10 Sur-33, Después de la tienda",
  ]);
  assert.deepEqual(candidatosNumeroPegado("Cra 5 con calle 8 casa 12"), ["Cra 5 # 8-12", "Calle 8 # 5-12"]);
});

test("esquina separada con coma: «Calle 8A, Carrera 12, Casa 77» -> dos candidatos para el mapa", () => {
  assert.deepEqual(candidatosNumeroPegado("Calle 8A, Carrera 12, Casa 77"), ["Calle 8A # 12-77", "Cra 12 # 8A-77"]);
  // la segunda parte tiene que ser una via (no una manzana o un barrio)
  assert.deepEqual(candidatosNumeroPegado("Calle 8A, Manzana 12, Casa 77"), []);
});

test("esquina sin separador: «Carrera 19A calle 10 casa 2» -> dos candidatos para el mapa", () => {
  assert.deepEqual(candidatosNumeroPegado("Carrera 19A calle 10 casa 2"), ["Cra 19A # 10-2", "Calle 10 # 19A-2"]);
  assert.deepEqual(candidatosNumeroPegado("Calle 8A Manzana 12 Casa 77"), []);
});

test("sin tipo de vía («26-C Este No. 56A-68»): candidatos como carrera y como calle, el mapa decide", () => {
  assert.deepEqual(candidatosNumeroPegado("26-C Este No. 56A-68"), ["Cra 26C Este # 56A-68", "Calle 26C Este # 56A-68"]);
  assert.deepEqual(candidatosNumeroPegado("45 # 12-30"), ["Calle 45 # 12-30", "Cra 45 # 12-30"]);
});
