// Transportadora con tope de envio y oficina de Interrapidisimo, probadas en
// un Chromium real contra una pagina que imita el formulario Crear Orden de
// Dropi (mismos data-cy). Si no hay Chromium en la maquina, se saltan.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { coincideUbicacion, crearDropiNavegador, direccionOficinaInter, montoDeTexto, precioDeTarjeta, variantesUbicacion } from "../dropiNavegador.js";

const RUTAS = [process.env.CHROMIUM_PATH, "/opt/pw-browsers/chromium", "/usr/bin/chromium", "/usr/bin/chromium-browser"].filter(Boolean);
let navegador = null;
let motivoSalto = null;

before(async () => {
  try {
    const { chromium } = await import("playwright-core");
    const ruta = RUTAS.find((r) => fs.existsSync(r));
    if (!ruta) throw new Error("sin Chromium");
    navegador = await chromium.launch({ executablePath: ruta, args: ["--no-sandbox"] });
  } catch (e) {
    motivoSalto = `no hay Chromium para probar el formulario (${e?.message ?? e})`;
  }
});
after(async () => {
  await navegador?.close().catch(() => {});
});

const nav = crearDropiNavegador({ DROPI_NAVEGADOR_MS: 3000 });

/** Tarjetas de transportadora: precio que llega tarde y radio que marca. */
function paginaTransportadoras({ coordinadora = "$ 25.000", inter = "$ 12.300", interDisponible = true } = {}) {
  return `<!doctype html><html><head><style>
    .card-logistic { display: block; padding: 10px; border: 1px solid #ccc; margin: 6px; }
    .radio { display: inline-block; width: 16px; height: 16px; border-radius: 50%; border: 1px solid #999; }
  </style></head><body>
  <div data-cy="order-create-carrier-option-5" class="card-logistic disabled">Coordinadora
    <span class="precio">$ - -</span> 2-3 días
    <div class="checker"><div class="radio"></div></div></div>
  <div data-cy="order-create-carrier-option-3" class="card-logistic ${interDisponible ? "" : "disabled"}">Interrapidisimo
    <div class="price" data-cy="order-create-carrier-option-price-3"><currency>${interDisponible ? inter.replace(" ", "&nbsp;") : "$ - -"}</currency></div>
    <div class="checker"><div class="radio"></div></div></div>
  <script>
    setTimeout(() => {
      const c = document.querySelector('[data-cy="order-create-carrier-option-5"]');
      c.classList.remove("disabled");
      c.querySelector(".precio").textContent = ${JSON.stringify(coordinadora)};
    }, 400);
    document.querySelectorAll(".card-logistic").forEach((card) => {
      card.querySelector(".radio").addEventListener("click", () => {
        if (card.classList.contains("disabled")) return;
        document.querySelectorAll(".card-logistic").forEach((x) => x.classList.remove("selected"));
        card.classList.add("selected");
      });
    });
  </script></body></html>`;
}

/** Selector de oficinas de Inter (dropi-select) con N oficinas. */
function paginaOficinas(oficinas) {
  return `<!doctype html><html><body>
  <dropi-select data-cy="centro-servicio-interrapidisimo"><div class="custom-select"><div class="dropdown-container">
    <button type="button" class="select-button" data-cy="centro-servicio-interrapidisimo-field">
      <div class="button-content"><div class="elipsis"> Selecciona la oficina Interrapidísimo </div></div>
    </button>
  </div></div></dropi-select>
  <script>
    const host = document.querySelector("dropi-select");
    const boton = host.querySelector("button");
    // como Dropi: <ul class="select-dropdown-overlay"> con <li><button
    // class="option" data-cy="centro-servicio-interrapidisimo-option-…">,
    // que se va llenando durante la animacion de apertura
    const slug = (t) => t.toLowerCase().normalize("NFD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    boton.addEventListener("click", () => {
      if (document.querySelector("ul.select-dropdown-overlay")) return;
      const ul = document.createElement("ul");
      ul.className = "select-dropdown-overlay";
      document.body.appendChild(ul);
      ${JSON.stringify(oficinas)}.forEach((nombre, i) => {
        setTimeout(() => {
          const li = document.createElement("li");
          const b = document.createElement("button");
          b.className = "option";
          b.setAttribute("data-cy", "centro-servicio-interrapidisimo-option-" + slug(nombre));
          b.innerHTML = "<span>" + nombre + " </span>";
          b.addEventListener("click", () => {
            boton.querySelector(".elipsis").textContent = " " + nombre + " ";
            ul.remove();
          });
          li.appendChild(b);
          ul.appendChild(li);
        }, 150 + i * 120);
      });
    });
  </script></body></html>`;
}

async function pagina(html) {
  const p = await navegador.newPage();
  await p.setContent(html);
  return p;
}

test("precioDeTarjeta lee el flete de la tarjeta", () => {
  assert.equal(precioDeTarjeta("Coordinadora\n$ 18.500\n2-3 días"), 18500);
  assert.equal(precioDeTarjeta("$18.500,00"), 18500);
  assert.equal(precioDeTarjeta("Inter $ 12,300"), 12300);
  assert.equal(precioDeTarjeta("$ - -"), null);
  // tal cual lo pinta Dropi: <currency>$&nbsp;27.870</currency>
  assert.equal(precioDeTarjeta("$\u00a027.870"), 27870);
  assert.equal(precioDeTarjeta("Interrapidisimo\n$\u00a027.870"), 27870);
});

test("la direccion de oficina siempre dice «Oficina Interrapidisimo»", () => {
  assert.equal(direccionOficinaInter("Oficina Interrapidísimo Sincelejo"), "Oficina Interrapidísimo Sincelejo");
  assert.equal(direccionOficinaInter("recoger en la de inter"), "Oficina Interrapidisimo - recoger en la de inter");
});

test("elige la primera transportadora si el envio no pasa el tope", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaTransportadoras());
  try {
    const r = await nav.elegirTransportadora(p, [5, 3], { maxEnvio: 30000 });
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.id, 5);
    assert.equal(r.precio, 25000);
    assert.equal(await p.locator('[data-cy="order-create-carrier-option-5"]').evaluate((el) => el.classList.contains("selected")), true);
  } finally {
    await p.close();
  }
});

test("si la primera es muy cara pasa a la segunda opcion", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaTransportadoras());
  try {
    const r = await nav.elegirTransportadora(p, [5, 3], { maxEnvio: 20000 });
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.id, 3);
    assert.equal(r.precio, 12300);
    assert.match(r.intentos[0].motivo, /supera el tope/);
  } finally {
    await p.close();
  }
});

test("si todas pasan el tope: envio caro y no se elige ninguna", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaTransportadoras());
  try {
    const r = await nav.elegirTransportadora(p, [5, 3], { maxEnvio: 10000 });
    assert.equal(r.ok, false);
    assert.equal(r.envioCaro, true);
    assert.match(r.detalle, /Coordinadora.*\$25\.000.*Interrapidisimo.*\$12\.300/);
    assert.equal(await p.locator(".selected").count(), 0);
  } finally {
    await p.close();
  }
});

function paginaVariaciones({ ignorarClics = 0 } = {}) {
  return `<div id="sel" class="p-dropdown"><span class="p-dropdown-label">ARBOL COPO: Árbol 90 Cm</span></div>
    <div id="panel"></div>
    <script>
      const opciones = ["ARBOL COPO: Árbol 90 Cm", "ARBOL COPO: Blanco", "ARBOL COPO: Verde"];
      let ignorar = ${ignorarClics};
      const label = document.querySelector(".p-dropdown-label");
      const panel = document.getElementById("panel");
      const cerrar = () => { panel.innerHTML = ""; };
      const elegir = (t) => { label.textContent = t; cerrar(); };
      document.getElementById("sel").addEventListener("click", () => {
        if (panel.innerHTML) return cerrar();
        panel.innerHTML = '<div class="p-dropdown-panel"><ul>' + opciones.map((o, i) => '<li role="option" data-i="' + i + '">' + o + "</li>").join("") + "</ul></div>";
        panel.querySelectorAll("li").forEach((li) => li.addEventListener("click", () => {
          if (ignorar > 0) { ignorar--; cerrar(); return; } // Dropi se "come" el clic
          elegir(li.textContent);
        }));
      });
    </script>`;
}

test("variación: si Dropi no registra el clic se reintenta hasta que queda elegida", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaVariaciones({ ignorarClics: 1 }));
  try {
    const r = await nav.elegirVariacion(p, p.locator("#sel"), { hayVariacion: true, varianteDropi: "77", valores: ["Verde"] });
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.elegida, "ARBOL COPO: Verde");
    assert.equal(r.intentos, 2);
  } finally {
    await p.close();
  }
});

test("variación: si nunca queda elegida, lo dice (no sube la equivocada)", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaVariaciones({ ignorarClics: 99 }));
  try {
    const r = await nav.elegirVariacion(p, p.locator("#sel"), { hayVariacion: true, varianteDropi: "77", valores: ["Verde"] });
    assert.equal(r.ok, false);
    assert.match(r.detalle, /tras 3 intentos \(quedó «ARBOL COPO: Árbol 90 Cm»\)/);
  } finally {
    await p.close();
  }
});

test("si Dropi borró la dirección (al cambiar la ciudad), se vuelve a escribir", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(`<input data-cy="client-address" value="">
    <div id="oficinas" hidden data-cy="centro-servicio-interrapidisimo-field">Elegir oficina</div>
    <script>
      const dir = document.querySelector('[data-cy="client-address"]');
      dir.addEventListener("blur", () => { document.getElementById("oficinas").hidden = !/oficina/i.test(dir.value); });
    </script>`);
  try {
    // Dropi la dejo vacia: se reescribe y aparece el selector de oficinas
    assert.equal(await nav.asegurarDireccion(p, "Oficina Interrapidisimo"), true);
    assert.equal(await p.locator('[data-cy="client-address"]').inputValue(), "Oficina Interrapidisimo");
    assert.equal(await p.locator("#oficinas").isVisible(), true);
    // si sigue escrita no se toca
    assert.equal(await nav.asegurarDireccion(p, "Oficina Interrapidísimo"), false);
    // Dropi bloqueó el campo (oficina ya elegida): no se escribe ni se queda esperando
    await p.evaluate(() => {
      const d = document.querySelector('[data-cy="client-address"]');
      d.value = "Cra 6 # 5-10 Riosucio";
      d.disabled = true;
    });
    const t0 = Date.now();
    assert.equal(await nav.asegurarDireccion(p, "Oficina Interrapidísimo"), false);
    assert.ok(Date.now() - t0 < 5000, "no espera 30 s");
    assert.equal(await p.locator('[data-cy="client-address"]').inputValue(), "Cra 6 # 5-10 Riosucio");
  } finally {
    await p.close();
  }
});

test("con ganancia mínima: si todas pasan el tope elige la más barata y marca sobreTope", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaTransportadoras());
  try {
    const r = await nav.elegirTransportadora(p, [5, 3], { maxEnvio: 10000, permitirSobreTope: true });
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.sobreTope, true);
    assert.equal(r.id, 3, "la más barata de las que pasan el tope");
    assert.equal(r.precio, 12300);
    assert.equal(await p.locator('[data-cy="order-create-carrier-option-3"]').evaluate((el) => el.classList.contains("selected")), true);
  } finally {
    await p.close();
  }
});

test("si la segunda no esta disponible y la primera es cara: envio caro", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaTransportadoras({ interDisponible: false }));
  try {
    const r = await nav.elegirTransportadora(p, [5, 3], { maxEnvio: 20000 });
    assert.equal(r.ok, false);
    assert.equal(r.envioCaro, true);
    assert.match(r.intentos[1].motivo, /no está disponible/);
  } finally {
    await p.close();
  }
});

test("una transportadora que no existe se salta y se usa la siguiente", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaTransportadoras());
  try {
    const r = await nav.elegirTransportadora(p, [10, 3], {});
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.id, 3);
    assert.match(r.intentos[0].motivo, /no aparece/);
  } finally {
    await p.close();
  }
});

test("oficina de Inter: con UNA oficina la elige", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaOficinas(["PTO/SINCELEJO/SUC/COL/CRA 20 # 22-15"]));
  try {
    const r = await nav.elegirOficinaInter(p);
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.oficina, "PTO/SINCELEJO/SUC/COL/CRA 20 # 22-15");
    assert.match(await p.locator(".elipsis").innerText(), /SINCELEJO/);
  } finally {
    await p.close();
  }
});

test("oficina de Inter: con VARIAS no elige ninguna (la hace una persona)", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(
    paginaOficinas([
      "COL/MEDELLIN/ANT/COL/OF. PRINC CL 30 A 65 B 59",
      "PTO/MEDELLIN/ANT/COL/CALLE 96 #67-18",
      "PTO/MEDELLIN/ANT/COL/CL 104 65 43 R.O",
      "PTO/MEDELLIN/ANT/COL/KR 99D 49A 13",
    ]),
  );
  try {
    const r = await nav.elegirOficinaInter(p);
    assert.equal(r.ok, false);
    assert.equal(r.varias, true);
    assert.equal(r.oficinas.length, 4, "cuenta TODAS aunque lleguen de a poco");
    assert.match(r.detalle, /Hay 4 oficinas/);
    assert.match(await p.locator(".elipsis").innerText(), /Selecciona/);
  } finally {
    await p.close();
  }
});

test("oficina de Inter: si Dropi no muestra el selector, no se sube", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina("<!doctype html><html><body><p>sin selector</p></body></html>");
  try {
    const r = await nav.elegirOficinaInter(p);
    assert.equal(r.ok, false);
    assert.match(r.detalle, /no mostró el selector/);
  } finally {
    await p.close();
  }
});

test("oficina de Inter: con objetivo elige ESA entre varias", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(
    paginaOficinas([
      "COL/MEDELLIN/ANT/COL/OF. PRINC CL 30 A 65 B 59",
      "PTO/MEDELLIN/ANT/COL/CALLE 96 #67-18",
      "PTO/MEDELLIN/ANT/COL/KR 50 NO 39 67 R.O",
    ]),
  );
  try {
    const r = await nav.elegirOficinaInter(p, { objetivo: "Carrera 50 # 39-67" });
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.oficina, "PTO/MEDELLIN/ANT/COL/KR 50 NO 39 67 R.O");
    assert.match(await p.locator(".elipsis").innerText(), /KR 50 NO 39 67/);
  } finally {
    await p.close();
  }
});

test("oficina de Inter: objetivo que no esta en la lista -> una persona", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaOficinas(["PTO/MEDELLIN/ANT/COL/CALLE 96 #67-18", "PTO/MEDELLIN/ANT/COL/KR 50 NO 39 67 R.O"]));
  try {
    const r = await nav.elegirOficinaInter(p, { objetivo: "Calle 10 # 5-20" });
    assert.equal(r.ok, false);
    assert.match(r.detalle, /no coincide con ninguna de las 2 oficinas/);
  } finally {
    await p.close();
  }
});

test("oficina de Inter: objetivo sin direccion legible usa la regla de una sola", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaOficinas(["PTO/SINCELEJO/SUC/COL/CRA 20 # 22-15"]));
  try {
    const r = await nav.elegirOficinaInter(p, { objetivo: "Oficina Interrapidisimo Sincelejo" });
    assert.equal(r.ok, true, r.detalle);
  } finally {
    await p.close();
  }
});

test("ficha: el boton aparece tarde y se espera", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(`<!doctype html><body><script>setTimeout(() => { const b = document.createElement("button"); b.setAttribute("data-cy","send-to-client-button"); b.textContent = "Enviar al cliente"; document.body.appendChild(b); }, 800)</script></body>`);
  try {
    assert.deepEqual(await nav.esperarFicha(p, 3000), { ok: true });
  } finally {
    await p.close();
  }
});

test("ficha: captcha que aparece despues de cargar se reconoce", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(`<!doctype html><body><script>setTimeout(() => { document.body.innerHTML = '<div class="cf-turnstile">Verify you are human</div>'; }, 600)</script></body>`);
  try {
    assert.deepEqual(await nav.esperarFicha(p, 3000), { captcha: true });
  } finally {
    await p.close();
  }
});

test("ficha: sin boton dice por que y que se ve", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await navegador.newPage();
  await p.route("https://app.dropi.co/**", (r) =>
    r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Dropi</title><body>Este producto está agotado por ahora en el catálogo del proveedor</body>" }),
  );
  await p.goto("https://app.dropi.co/dashboard/product-details/1/taladro");
  try {
    const r = await nav.esperarFicha(p, 1200);
    assert.equal(r.ok, undefined);
    assert.match(r.motivo, /agotado/);
    assert.match(r.texto, /agotado/);
  } finally {
    await p.close();
  }
});

test("ficha: si Dropi redirige a otra pagina lo dice (no que el producto no existe)", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await navegador.newPage();
  await p.route("https://app.dropi.co/**", (r) =>
    r.fulfill({ contentType: "text/html", body: "<!doctype html><title>Dropi</title><body>Miembro De: TIENDA Inicio Dashboard Productos No encontramos productos</body>" }),
  );
  await p.goto("https://app.dropi.co/dashboard/search");
  try {
    const r = await nav.esperarFicha(p, 1000);
    assert.match(r.motivo, /redirigió/);
  } finally {
    await p.close();
  }
});

/** Autocomplete de departamento como el de Dropi: filtra por lo que se escribe. */
function paginaDepartamentos(opciones, cy = "client-state") {
  return `<!doctype html><html><body>
  <div data-cy="${cy}"><input type="text"></div>
  <ul class="p-autocomplete-panel"></ul>
  <script>
    const ops = ${JSON.stringify(opciones)};
    const caja = document.querySelector('[data-cy="${cy}"] input');
    const panel = document.querySelector("ul");
    const norm = (t) => t.normalize("NFD").replace(/[\\u0300-\\u036f]/g, "").toLowerCase();
    caja.addEventListener("input", () => {
      panel.innerHTML = "";
      setTimeout(() => {
        for (const o of ops.filter((x) => norm(x).includes(norm(caja.value)))) {
          const li = document.createElement("li");
          li.textContent = o;
          li.addEventListener("click", () => { caja.value = o; panel.innerHTML = ""; });
          panel.appendChild(li);
        }
      }, 150);
    });
  </script></body></html>`;
}

test("departamento: «Valle del Cauca» se encuentra como «VALLE» en Dropi", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaDepartamentos(["VALLE", "VAUPES", "CAUCA"]));
  try {
    const r = await nav.autocompletar(p, "client-state", "Valle del Cauca");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.elegido, "VALLE");
    assert.equal(await p.locator('[data-cy="client-state"] input').inputValue(), "VALLE");
  } finally {
    await p.close();
  }
});

test("departamento: un nombre que no esta no elige uno parecido", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaDepartamentos(["SANTANDER", "NORTE DE SANTANDER"]));
  try {
    const r = await nav.autocompletar(p, "client-state", "Santander");
    assert.equal(r.elegido, "SANTANDER");
    const r2 = await nav.autocompletar(p, "client-state", "Antioquia");
    assert.equal(r2.ok, false);
  } finally {
    await p.close();
  }
});

test("ciudad repetida: «Armenia (Q)» es la del Quindio, no la de Antioquia", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaDepartamentos(["Armenia (A)", "Armenia (Q)"], "client-city"));
  try {
    const r = await nav.autocompletar(p, "client-city", "Armenia", { departamento: "Quindío" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.elegido, "Armenia (Q)");
    const r2 = await nav.autocompletar(p, "client-city", "Armenia", { departamento: "Antioquia" });
    assert.equal(r2.elegido, "Armenia (A)");
    // sin saber el departamento no adivina
    const r3 = await nav.autocompletar(p, "client-city", "Armenia");
    assert.equal(r3.ok, false);
  } finally {
    await p.close();
  }
});

/**
 * Formulario nuevo de Dropi (nov 2026): <dropi-select-lib> con shadow DOM
 * abierto, boton "<cy>-field" y lista de <button class="option"> que se
 * llena tarde. `selectores` = { cy: [opciones] }.
 */
function paginaSelectLib(selectores) {
  const hosts = Object.keys(selectores).map((cy) => `<dropi-select-lib data-cy="${cy}"></dropi-select-lib>`).join("");
  return `<!doctype html><html><body>${hosts}
  <script>
    const datos = ${JSON.stringify(selectores)};
    customElements.define("dropi-select-lib", class extends HTMLElement {
      connectedCallback() {
        const cy = this.getAttribute("data-cy");
        const raiz = this.attachShadow({ mode: "open" });
        raiz.innerHTML = '<div class="custom-select"><div class="dropdown-container"><button type="button" class="select-button" data-cy="' + cy + '-field"><div class="button-content"><div class="elipsis">Elegir</div></div></button></div></div>';
        const boton = raiz.querySelector("button");
        boton.addEventListener("click", () => {
          const ul0 = raiz.querySelector("ul");
          if (ul0) return ul0.remove();
          const ul = document.createElement("ul");
          ul.className = "select-dropdown-overlay";
          ul.innerHTML = '<li class="sticky-search"><input class="search-input" placeholder="Buscar"></li>';
          raiz.appendChild(ul);
          datos[cy].forEach((t, i) => setTimeout(() => {
            const li = document.createElement("li");
            const b = document.createElement("button");
            b.className = "option";
            b.setAttribute("data-cy", cy + "-option-" + i);
            b.innerHTML = '<span class="elipsis">' + t + "</span>";
            b.addEventListener("click", () => { boton.querySelector(".elipsis").textContent = t; ul.remove(); });
            li.appendChild(b);
            ul.appendChild(li);
          }, 60 * i));
        });
      }
    });
  </script></body></html>`;
}

test("formulario nuevo: departamento y ciudad en el selector con shadow DOM", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaSelectLib({ "client-state": ["Amazonas", "Antioquia", "Valle"], "client-city": ["Abejorral", "Armenia", "La Cruzada (remedios)", "Remedios"] }));
  try {
    const d = await nav.autocompletar(p, "client-state", "Valle del Cauca");
    assert.equal(d.ok, true, JSON.stringify(d));
    assert.equal(d.elegido, "Valle");
    const c = await nav.autocompletar(p, "client-city", "La Cruzada", { departamento: "Antioquia" });
    assert.equal(c.ok, true, JSON.stringify(c));
    assert.equal(c.elegido, "La Cruzada (remedios)");
    const no = await nav.autocompletar(p, "client-city", "Medellín", { departamento: "Antioquia" });
    assert.equal(no.ok, false);
    assert.equal(no.paso, "sin coincidencia exacta");
  } finally {
    await p.close();
  }
});

test("un aviso de Dropi encima del formulario se cierra (sin tocar descartar)", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const html = `<!doctype html><html><body>
    <button id="atras" onclick="window.clic='atras'">Botón del formulario</button>
    <div class="cdk-overlay-container">
      <div class="dropi-modal__mask" style="position:fixed;inset:0;background:rgba(0,0,0,.4)"></div>
      <div id="m" style="position:fixed;top:40px;left:40px;background:#fff;padding:20px">
        Historial del comprador: 2 pedidos anteriores
        <button data-cy="order-create-discard-alert-confirm-field" onclick="window.descartado=true">Descartar</button>
        <button onclick="document.querySelector('.cdk-overlay-container').innerHTML=''">Entendido</button>
      </div>
    </div></body></html>`;
  const p = await pagina(html);
  try {
    // el Escape no lo cierra: tiene que dar con "Entendido" y no con "Descartar"
    const vistos = await nav.cerrarModalesDropi(p);
    assert.match(vistos.join(" "), /Historial del comprador/);
    assert.equal(await p.evaluate(() => Boolean(window.descartado)), false);
    await p.locator("#atras").click({ timeout: 2000 });
    assert.equal(await p.evaluate(() => window.clic), "atras");
    assert.deepEqual(await nav.cerrarModalesDropi(p), []);
  } finally {
    await p.close();
  }
});

test("formulario nuevo: tienda en el selector con shadow DOM", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaSelectLib({ "order-create-client-store": ["Zunto Store", "Dia Uno"] }));
  try {
    const r = await nav.seleccionarTienda(p, "Día Uno");
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(await r.verificar(), true);
    const r2 = await nav.seleccionarTienda(p, "Otra");
    assert.equal(r2.ok, false);
  } finally {
    await p.close();
  }
});

test("formulario nuevo: variación en el selector con shadow DOM", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(paginaSelectLib({ "order-create-products-row-variation-5": ["ARBOL COPO: Árbol 90 Cm", "ARBOL COPO: Verde"] }));
  try {
    const sel = p.locator('dropi-select-lib[data-cy^="order-create-products-row-variation-"]').first();
    const r = await nav.elegirVariacion(p, sel, { hayVariacion: true, varianteDropi: "77", valores: ["Verde"] });
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.elegida, "ARBOL COPO: Verde");
  } finally {
    await p.close();
  }
});

test("formulario nuevo: la variación se elige por su id (data-cy ...-option-<id>)", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  // como Dropi: data-cy="order-create-products-row-variation-<producto>-option-<variacion>"
  const html = paginaSelectLib({ "order-create-products-row-variation-2232418": ["Color: azul", "Color: rosa", "Color: rojo"] }).replace(
    'b.setAttribute("data-cy", cy + "-option-" + i);',
    'b.setAttribute("data-cy", cy + "-option-" + [2493017, 2493018, 2493019][i]);',
  );
  const p = await pagina(html);
  try {
    const sel = p.locator('dropi-select-lib[data-cy^="order-create-products-row-variation-"]').first();
    const r = await nav.elegirVariacion(p, sel, { hayVariacion: true, varianteDropi: "2493019", valores: [] });
    assert.equal(r.ok, true, r.detalle);
    assert.equal(r.elegida, "Color: rojo");
    const r2 = await nav.elegirVariacion(p, sel, { hayVariacion: true, varianteDropi: "999", valores: [] });
    assert.equal(r2.ok, false);
  } finally {
    await p.close();
  }
});

test("resumen de Dropi: ganancia y precio del envio del formulario", async (t) => {
  if (motivoSalto) return t.skip(motivoSalto);
  const p = await pagina(`<!doctype html><body>
    <div class="total bold"><div class="left Label-S">Ganancias</div><div data-cy="order-create-summary-earnings" class="right Label-S"><dropi-icon name="dolar-top"><svg width="16px"></svg></dropi-icon><currency>$&nbsp;14.806</currency></div></div>
    <div class="total"><div class="left"> Precio de envío: </div><div data-cy="order-create-summary-shipping" class="right"><currency>$&nbsp;25.295</currency></div></div>
  </body>`);
  try {
    assert.deepEqual(await nav.leerResumenDropi(p), { ganancia: 14806, envio: 25295 });
  } finally {
    await p.close();
  }
});

test("montoDeTexto: con signo y cero", () => {
  assert.equal(montoDeTexto("$ 14.806"), 14806);
  assert.equal(montoDeTexto("-$ 1.200"), -1200);
  assert.equal(montoDeTexto("$ 0"), 0);
  assert.equal(montoDeTexto(""), null);
});

test("«Puerto Inírida» se busca como «Inírida» en Dropi", () => {
  const v = variantesUbicacion("Puerto Inírida");
  assert.deepEqual(v, ["puerto inirida", "inirida"]);
  assert.equal(coincideUbicacion("INIRIDA", v, "Guainía"), true);
  assert.equal(coincideUbicacion("Inírida", variantesUbicacion("Inirida"), "Guainía"), true);
});

test("variaciones: de la API de Dropi a la opcion del desplegable", async () => {
  const { variacionesDeJson, opcionDeVariante } = await import("../dropiNavegador.js");
  const mapa = variacionesDeJson({
    isSuccess: true,
    objects: {
      id: 1960650,
      variations: [
        { id: 1859317, attribute_values: [{ value: "árbol 90 cm", attribute: { name: "ARBOL COPO" } }] },
        { id: 1837487, attribute_values: [{ value: "árbol 150 cm", attribute: { name: "ARBOL COPO" } }] },
      ],
    },
  });
  assert.deepEqual(mapa.get("1837487"), ["árbol 150 cm"]);
  const ops = ["ARBOL COPO: árbol 90 cm", "ARBOL COPO: árbol 150 cm"];
  assert.deepEqual(opcionDeVariante(ops, mapa.get("1837487")), { indice: 1 });
  assert.deepEqual(opcionDeVariante(ops, mapa.get("1859317")), { indice: 0 });
  assert.match(opcionDeVariante(ops, ["árbol 200 cm"]).error, /ninguna/);
  assert.match(opcionDeVariante(["COLOR: rojo, TALLA: M", "COLOR: rojo, TALLA: L"], ["rojo"]).error, /varias/);
  assert.deepEqual(opcionDeVariante(["COLOR: rojo, TALLA: M", "COLOR: rojo, TALLA: L"], ["rojo", "L"]), { indice: 1 });
});

test("variacion por el nombre de Dropi (getVariantesDropi)", async () => {
  const { opcionDeVariante } = await import("../dropiNavegador.js");
  const ops = ["ARBOL COPO: árbol 90 cm", "ARBOL COPO: verde", "ARBOL COPO: blanco", "ARBOL COPO: luz navidad rgb 10 metros"];
  assert.deepEqual(opcionDeVariante(ops, ["BLANCO"]), { indice: 2 });
  assert.deepEqual(opcionDeVariante(ops, ["ÁRBOL 90 CM"]), { indice: 0 });
});

test("ciudad con la marca del departamento suelta: «Cordoba N» es Córdoba de Nariño", () => {
  const v = variantesUbicacion("Córdoba");
  assert.equal(coincideUbicacion("Cordoba N", v, "Nariño"), true);
  assert.equal(coincideUbicacion("Cordoba Q", v, "Nariño"), false);
  assert.equal(coincideUbicacion("Cordoba Q", v, "Quindío"), true);
  assert.equal(coincideUbicacion("Cordoba N", v, ""), false);
  // sigue funcionando con parentesis
  assert.equal(coincideUbicacion("Armenia (Q)", variantesUbicacion("Armenia"), "Quindío"), true);
});

test("Calima - El Darien en Dropi es Darien (calima)", () => {
  const v = variantesUbicacion("Calima - El Darién");
  assert.equal(v[0], "calima el darien");
  assert.ok(v.includes("darien"), "se prueba a escribir solo Darien");
  assert.equal(coincideUbicacion("Darien (calima)", v, "Valle del Cauca"), true);
  assert.equal(coincideUbicacion("Darien (calima)", variantesUbicacion("Calima"), "Valle"), true);
  assert.equal(coincideUbicacion("Cali", v, "Valle"), false);
});

test("si Dropi rechaza la transportadora al crear (sin contraentrega), se prueba con la siguiente", async () => {
  const { crearDropiNavegador, rechazaTransportadora } = await import("../dropiNavegador.js");
  const MSG = '3. La ciudad no tiene habilitado el médoto de envío: CON RECAUDO - UBALA-CUNDINAMARCA-COORDINADORA-["SIN RECAUDO"]-';
  assert.equal(rechazaTransportadora(MSG), true);
  assert.equal(rechazaTransportadora("El teléfono no es válido"), false);
  const n = crearDropiNavegador({});
  const vistas = [];
  n.subirUnaVez = async (d) => {
    vistas.push(d.excluirTransportadoras.slice());
    const quedan = d.transportadoras.filter((x) => !d.excluirTransportadoras.includes(x));
    if (quedan[0] === 3) return { ok: false, creado: false, transportadoraRechazada: 3, motivoRechazo: "sin contraentrega en esa ciudad", envio: { id: 3, transportadora: "Coordinadora" }, detalle: MSG };
    return { ok: true, creado: true, idDropi: 999, envio: { id: quedan[0], transportadora: "Interrapidísimo" }, detalle: "Orden confirmada por Dropi" };
  };
  const r = await n.subirUna({ transportadoras: [3, 4], ciudad: "Ubalá" });
  assert.equal(r.creado, true);
  assert.equal(r.envio.transportadora, "Interrapidísimo");
  assert.deepEqual(vistas, [[], [3]]);
  assert.match(r.detalle, /rechazó antes Coordinadora \(sin contraentrega en esa ciudad\)/);
});

test("Puerto Leguizamo en Dropi es Leguizamo", () => {
  const v = variantesUbicacion("Puerto Leguízamo");
  assert.ok(v.includes("leguizamo"));
  assert.equal(coincideUbicacion("LEGUIZAMO", v, "Putumayo"), true);
});

test("Tierra Alta en Dropi es Tierralta (letra repetida en la union)", () => {
  const v = variantesUbicacion("Tierra Alta");
  assert.ok(v.includes("tierralta"), "se escribe junto sin repetir la a");
  assert.equal(coincideUbicacion("TIERRALTA", v, "Córdoba"), true);
  assert.equal(coincideUbicacion("Tierra Alta", variantesUbicacion("Tierralta"), "Córdoba"), true);
  assert.equal(coincideUbicacion("Tierra Blanca", v, "Córdoba"), false);
});

test("Toluviejo en Dropi es Tolu Viejo (se busca separado)", () => {
  const v = variantesUbicacion("Toluviejo");
  assert.ok(v.includes("tolu viejo"), "se escribe separado en el buscador de Dropi");
  assert.equal(coincideUbicacion("TOLU VIEJO", v, "Sucre"), true);
});

test("Chibolo en Dropi es Chivolo", () => {
  const v = variantesUbicacion("Chibolo");
  assert.ok(v.includes("chivolo"));
  assert.equal(coincideUbicacion("Chivolo", v, "Magdalena"), true);
});

test("Dos Quebradas = Dosquebradas (nombres escritos junto o separado)", () => {
  const v = variantesUbicacion("Dos Quebradas");
  assert.equal(v[0], "dos quebradas");
  assert.ok(v.includes("dosquebradas"), "se prueba a escribir junto");
  assert.equal(coincideUbicacion("Dosquebradas", v, "Risaralda"), true);
  // cualquier otro nombre escrito junto o separado tambien calza
  assert.equal(coincideUbicacion("Santarosa de Cabal", variantesUbicacion("Santa Rosa de Cabal"), "Risaralda"), true);
  assert.equal(coincideUbicacion("Pereira", v, "Risaralda"), false);
});

test("Mesitas del Colegio en Dropi es El Colegio (mesitas)", () => {
  const v = variantesUbicacion("Mesitas Del Colegio");
  assert.equal(v[0], "mesitas del colegio");
  assert.ok(v.includes("el colegio"), "se prueba a escribir El Colegio");
  assert.equal(coincideUbicacion("El Colegio (mesitas)", v, "Cundinamarca"), true);
  assert.equal(coincideUbicacion("Colegio", v, "Cundinamarca"), false);
});

test("Copey en Dropi es EL COPEY", () => {
  assert.equal(coincideUbicacion("EL COPEY", variantesUbicacion("Copey"), "Cesar"), true);
  assert.equal(coincideUbicacion("EL COPEY", variantesUbicacion("El Copey"), "Cesar"), true);
});

test("Yondó en Dropi es Casabe - Yondo", () => {
  assert.equal(coincideUbicacion("Casabe - Yondo", variantesUbicacion("Yondó"), "Antioquia"), true);
  assert.equal(coincideUbicacion("Casabe - Yondo", variantesUbicacion("Yondo"), "Antioquia"), true);
  assert.equal(coincideUbicacion("Casabe - Yondo", variantesUbicacion("Medellín"), "Antioquia"), false);
});

test("Ansermanuevo en Dropi es Anserma Nuevo (y no Anserma de Caldas)", () => {
  assert.equal(coincideUbicacion("Anserma Nuevo", variantesUbicacion("Ansermanuevo"), "Valle"), true);
  assert.equal(coincideUbicacion("Anserma Nuevo", variantesUbicacion("Anserma Nuevo"), "Valle"), true);
  assert.equal(coincideUbicacion("Anserma", variantesUbicacion("Ansermanuevo"), "Caldas"), false);
  assert.equal(coincideUbicacion("Anserma Nuevo", variantesUbicacion("Anserma"), "Valle"), false);
});

test("Isnos en Dropi es San Jose De Isnos", () => {
  const v = variantesUbicacion("Isnos");
  assert.equal(coincideUbicacion("San Jose De Isnos", v, "Huila"), true);
  assert.equal(coincideUbicacion("San Jose De Isnos", variantesUbicacion("San José de Isnos"), "Huila"), true);
  assert.equal(coincideUbicacion("San Jose", v, "Huila"), false);
});

test("La Cruzada en Dropi es La Cruzada (remedios)", () => {
  const v = variantesUbicacion("La Cruzada");
  assert.equal(v[0], "la cruzada");
  assert.equal(coincideUbicacion("La Cruzada (remedios)", v, "Antioquia"), true);
  assert.equal(coincideUbicacion("Remedios", v, "Antioquia"), false, "Remedios (el pueblo) es otro destino");
  assert.equal(coincideUbicacion("La Cruzada (remedios)", variantesUbicacion("Remedios"), "Antioquia"), false);
});

test("el chat de Intercom no tapa los botones de Dropi", async () => {
  const { SELECTOR_ESTORBOS } = await import("../dropiNavegador.js");
  assert.match(SELECTOR_ESTORBOS, /#intercom-container/);
  assert.match(SELECTOR_ESTORBOS, /iframe\[data-intercom-frame\]/);
});

test("ficha de un producto de Dropi para el Creador IA", async () => {
  const { fichaDeDropi, urlProductoDropi } = await import("../dropiNavegador.js");
  assert.equal(urlProductoDropi("2280755"), "https://app.dropi.co/dashboard/product-details/2280755");
  assert.match(urlProductoDropi("https://app.dropi.co/dashboard/product-details/2280755/lijadora-electrica-dewalt"), /2280755/);
  assert.equal(urlProductoDropi("https://otra.com/product-details/1"), null);
  const f = fichaDeDropi({
    nombre: " Lijadora Electrica Dewalt ",
    id: "ID:2280755",
    precio: "$ 102.000",
    sugerido: "$ 110.000",
    stock: " 211 ",
    descripcion: [
      'Lijadora Excéntrica Eléctrica 5"',
      "Lijadora excéntrica eléctrica diseñada para trabajos de lijado.",
      "Características:",
      'Disco de lijado de 5" (125 mm).',
      "Velocidad variable de 5.000 a 12.000 RPM.",
      "Incluye:",
      "1 Lijadora excéntrica.",
      "1 Bolsa recolectora de polvo.",
      "1 Disco de lija.",
      "Garantía",
      "Golpes, caídas o mal uso del producto.",
      "Importante: La garantía cubre únicamente fallas de fábrica.",
    ].join("\n"),
    imagenes: ["https://d39ru7awumhhs2.cloudfront.net/colombia/products/2280755/a.jpeg", "https://d39ru7awumhhs2.cloudfront.net/colombia/products/2280755/a.jpeg", "data:x"],
  });
  assert.equal(f.nombre, "Lijadora Electrica Dewalt");
  assert.equal(f.idDropi, "2280755");
  assert.equal(f.precioProveedor, 102000);
  assert.equal(f.precioSugerido, 110000);
  assert.equal(f.stock, 211);
  assert.equal(f.contenido, "1 Lijadora excéntrica + 1 Bolsa recolectora de polvo + 1 Disco de lija");
  assert.match(f.descripcion, /12\.000 RPM/);
  assert.doesNotMatch(f.descripcion, /Golpes|Incluye|fallas de fábrica/);
  assert.equal(f.imagenes.length, 1);
});

test("link de Dropi desde el nombre (como lo arma Dropi)", async () => {
  const { slugDropi } = await import("../dropiNavegador.js");
  assert.equal(slugDropi("Combo Taladro 3/8 Y Pulidora 4 Dewalt"), "combo-taladro-38-y-pulidora-4-dewalt");
  assert.equal(slugDropi("Difusor De Aromas Gato TX-5"), "difusor-de-aromas-gato-tx5");
  assert.equal(slugDropi("Bola voladora con luces de colores"), "bola-voladora-con-luces-de-colores");
});

test("La Apartada en Dropi es La Apartada Y La Frontera", () => {
  assert.equal(coincideUbicacion("La Apartada Y La Frontera", variantesUbicacion("La Apartada"), "Córdoba"), true);
  assert.equal(coincideUbicacion("La Apartada Y La Frontera", variantesUbicacion("Apartada"), "Córdoba"), true);
  assert.equal(coincideUbicacion("Apartadó", variantesUbicacion("La Apartada"), "Córdoba"), false);
});

test("sin apellido: en Dropi va el nombre otra vez", async () => {
  const { apellidoParaDropi } = await import("../dropiNavegador.js");
  assert.equal(apellidoParaDropi("Yeison", ""), "Yeison");
  assert.equal(apellidoParaDropi("Yeison", "   "), "Yeison");
  assert.equal(apellidoParaDropi("Yeison", undefined), "Yeison");
  assert.equal(apellidoParaDropi("Ana", "Pérez Gómez"), "Pérez Gómez");
});

test("Bahía Solano en Dropi es Bahia Solano Mutis", () => {
  assert.equal(coincideUbicacion("Bahia Solano Mutis", variantesUbicacion("Bahía Solano"), "Chocó"), true);
  assert.equal(coincideUbicacion("Bahia Solano Mutis", variantesUbicacion("Ciudad Mutis"), "Chocó"), true);
  assert.equal(coincideUbicacion("Bahia Solano Mutis", variantesUbicacion("Quibdó"), "Chocó"), false);
});

test("San Jose Del Nus en Dropi es «San Jose Del Nus (san Jose De Nuestra Señora)»", () => {
  const op = "San Jose Del Nus (san Jose De Nuestra Señora)";
  for (const c of ["San Jose Del Nus (Jose De Nuestra Senora)", "San José del Nus", "San Jose de Nuestra Señora", "Nus"]) {
    assert.equal(coincideUbicacion(op, variantesUbicacion(c), "Antioquia"), true, c);
  }
  assert.equal(coincideUbicacion(op, variantesUbicacion("San Roque"), "Antioquia"), false);
  assert.equal(coincideUbicacion("San Jose De Isnos", variantesUbicacion("San Jose Del Nus"), "Antioquia"), false);
});

test("San Carlos Guaroa en Dropi es San Carlos De Guaroa", () => {
  assert.equal(coincideUbicacion("San Carlos De Guaroa", variantesUbicacion("San Carlos Guaroa"), "Meta"), true);
  assert.equal(coincideUbicacion("San Carlos De Guaroa", variantesUbicacion("Guaroa"), "Meta"), true);
  assert.equal(coincideUbicacion("San Carlos", variantesUbicacion("San Carlos Guaroa"), "Meta"), false);
});

test("Ecopetrol Cicuco en Dropi es Cicuco", () => {
  assert.equal(coincideUbicacion("Cicuco", variantesUbicacion("Ecopetrol Cicuco"), "Bolívar"), true);
  assert.equal(coincideUbicacion("Cicuco", variantesUbicacion("Cicuco"), "Bolívar"), true);
  assert.equal(coincideUbicacion("Mompox", variantesUbicacion("Ecopetrol Cicuco"), "Bolívar"), false);
});

test("Armenia Mantequilla (Antioquia) en Dropi es ARMENIA", () => {
  assert.equal(coincideUbicacion("ARMENIA", variantesUbicacion("Armenia Mantequilla"), "Antioquia"), true);
  assert.equal(coincideUbicacion("ARMENIA", variantesUbicacion("Armenia"), "Quindío"), true);
  assert.equal(coincideUbicacion("Medellín", variantesUbicacion("Armenia Mantequilla"), "Antioquia"), false);
});
