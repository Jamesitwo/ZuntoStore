// Creador de campañas IA (server/creadorCampanas.js): producto -> plan de la
// IA -> creativos en TopView -> campaña de Meta a WhatsApp (pausada).
import { backend } from "./backend";

/** en-cola: TopView no dejaba mas tareas a la vez; se manda sola cuando haya cupo */
export type EstadoCreativo = "borrador" | "generando" | "en-cola" | "listo" | "fallo";

export interface Creativo {
  id: string;
  tipo: "imagen" | "video";
  angulo: string;
  /** estilo visual o formato que eligio la IA */
  estilo?: string;
  /** por que funciona para este producto */
  porque?: string;
  prompt: string;
  copy: { texto: string; titulo: string; descripcion: string };
  incluir: boolean;
  estado: EstadoCreativo;
  error?: string;
  tarea?: { tipo: string; taskId: string; desde: string };
  /** la IA esta escribiendo su prompt y copy */
  ideando?: string;
  errorIdea?: string;
  resultado?: { url: string; portada?: string | null; creditos?: number | null; listo?: string; original?: string; sobrepuesto?: boolean };
  /** revision automatica: lo que Meta/INVIMA rechazan o la IA va a deformar */
  revision?: Array<{ nivel: "error" | "aviso"; texto: string }>;
  /** no se pudo poner el logo/precio/leyenda encima */
  errorSobrepuesto?: string;
}

export type Creatividad = "segura" | "equilibrada" | "atrevida";

export const CREATIVIDADES: Array<{ id: Creatividad; nombre: string; ayuda: string }> = [
  { id: "segura", nombre: "Segura", ayuda: "Formatos probados de e-commerce, con variedad de escenas" },
  { id: "equilibrada", nombre: "Equilibrada", ayuda: "Mezcla lo que funciona con ideas frescas" },
  { id: "atrevida", nombre: "Atrevida", ayuda: "Conceptos poco vistos y ganchos audaces" },
];

export interface PasoCampana {
  texto: string;
  ok: boolean;
  en: string;
}

export interface Proyecto {
  id: string;
  estado: "nuevo" | "plan" | "creativos" | "campana";
  creado: string;
  actualizado: string;
  producto: {
    id: string | null;
    nombre: string;
    precio: number;
    descripcion: string;
    contenido: string;
    variantes: string;
    idDropi?: string | null;
    dropiLink?: string | null;
    nombreDropi?: string | null;
    precioProveedor?: number | null;
    precioSugerido?: number | null;
  };
  fotos: string[];
  conPersonaje: boolean;
  cantidades: { imagenes: number; videos: number };
  notas: string;
  creatividad?: Creatividad;
  /** textos en pantalla en los videos (por defecto no: la IA de video deforma las letras) */
  textosVideo?: boolean;
  /** modelo de video de TopView para este proyecto ("" = el de los ajustes) */
  modeloVideo?: string;
  /** tienda del producto: Zunto o la segunda (bienestar y suplementos) */
  tienda?: "zunto" | "nueva";
  /** declaraciones de funcion que trae la etiqueta (bienestar) */
  declaraciones?: string;
  /** la gran idea de la campaña */
  concepto?: string;
  presupuesto: number;
  meta: { cuentaId: string; paginaId: string };
  creativos: Creativo[];
  ficha?: { descripcion: string; modoUso: string; caracteristicas: string; contenido: string };
  bienvenida?: string;
  mensajePredefinido?: string;
  faltan?: string[];
  planeando?: string;
  /** IA que escribio el plan */
  ia?: string;
  errorPlan?: string;
  ocupado?: boolean;
  /** publicaciones normales en la pagina de Facebook */
  publicaciones?: Array<{ creativo: string; tipo: string; angulo: string; enlace: string; en: string }>;
  campana: null | {
    estado: "creando" | "creada" | "activa" | "error";
    pasos: PasoCampana[];
    error?: string;
    enlace?: string;
    cuenta?: { id: string; nombre: string; moneda: string };
    revision?: { nombre: string; estado: string; presupuestoDiario: number | null; problemas: string[] } | null;
    ids?: { campana?: string; conjunto?: string };
  };
}

export interface ResumenProyecto {
  id: string;
  producto: string;
  estado: Proyecto["estado"];
  creado: string;
  actualizado: string;
  portada: string | null;
  creativos: number;
  listos: number;
  campana: string | null;
}

export interface AjustesCreador {
  topview: {
    configurada: boolean;
    /** "cuenta": por el conector con los créditos del plan · "api": API key */
    modo: "cuenta" | "api" | null;
    cuenta: { conectado: string | null } | null;
    key: string;
    uid: string;
  };
  cuentaId: string;
  paginaId: string;
  paginaNombre: string;
  presupuesto: number;
  fotoModelo: string;
  /** modelo de la segunda tienda (Día Uno) */
  fotoModeloSegunda?: string;
  /** logo PNG de la segunda tienda: se pone por codigo sobre las imagenes */
  logoSegunda?: string;
  /** poner logo, sello de precio y leyenda por codigo (por defecto si) */
  sobreponerSegunda?: boolean;
  marca: string;
  contraEntrega: boolean;
  meta: { conectada: boolean; cuentas: Array<{ id: string; nombre: string; moneda: string; activa: boolean }> };
  costos: { imagen: number; video: number };
  modelos: { imagen: string; video: string };
  /** modelo de video por defecto de Zunto (Seedance) y los que se pueden elegir */
  modeloVideoDefecto: string;
  /** marca de la segunda tienda en los creativos ("" = la de por defecto) */
  marcaSegunda: string;
  marcaSegundaDefecto: string;
  /** identidad visual de la segunda tienda ("" = la de por defecto: DÍA UNO) */
  identidadSegunda: string;
  identidadSegundaDefecto: string;
  modelosVideo: string[];
  ia: {
    proveedor: "claude" | "zunto";
    claude: { configurada: boolean; key: string; modelo: string };
    modelosClaude: Array<{ id: string; nombre: string }>;
    zunto: { configurada: boolean; modelo: string };
  };
}

export interface FichaDropi {
  idDropi: string | null;
  nombre: string;
  precioProveedor: number | null;
  precioSugerido: number | null;
  stock: number;
  descripcion: string;
  contenido: string;
  imagenes: string[];
  url: string;
}

const P = "/api/creador";

export const creador = {
  ajustes: () => backend<AjustesCreador & { ok: boolean }>(`${P}/ajustes`),
  guardarAjustes: (cambios: Record<string, unknown>) =>
    backend<AjustesCreador & { ok: boolean }>(`${P}/ajustes`, { method: "POST", body: cambios }),
  probarIA: () => backend<{ ok: boolean; msg: string }>(`${P}/probar-ia`, { method: "POST", body: {} }),
  conectarTopView: () =>
    backend<{ ok: boolean; url: string; pegar?: boolean }>(`${P}/topview/conectar`, { method: "POST", body: { origen: window.location.origin } }),
  completarTopView: (url: string) =>
    backend<{ ok: boolean; creditos: number | null }>(`${P}/topview/completar`, { method: "POST", body: { url } }),
  /** Ficha del producto en Dropi (con la sesion del servidor): tarda 20-40 s. */
  fichaDropi: (url: string) => backend<{ ok: boolean; producto: FichaDropi }>(`${P}/dropi-producto`, { method: "POST", body: { url } }),
  creditos: () => backend<{ ok: boolean; creditos: number | null }>(`${P}/creditos`),
  paginas: () => backend<{ ok: boolean; paginas: Array<{ id: string; nombre: string }> }>(`${P}/paginas`),
  lista: () => backend<{ ok: boolean; proyectos: ResumenProyecto[] }>(`${P}/proyectos`),
  crear: (datos: Record<string, unknown>) =>
    backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos`, { method: "POST", body: datos }),
  get: (id: string) => backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}`),
  editar: (id: string, cambios: Record<string, unknown>) =>
    backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}`, { method: "POST", body: cambios }),
  planear: (id: string) => backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}/planear`, { method: "POST", body: {} }),
  /** Plan pegado (JSON con el formato del plan de la IA): sin llamar a la IA. */
  importarPlan: (id: string, json: string) =>
    backend<{ ok: boolean; proyecto: Proyecto; avisos?: string[] }>(`${P}/proyectos/${id}/importar`, { method: "POST", body: { json } }),
  agregarCreativo: (id: string, tipo: "imagen" | "video") =>
    backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}/creativos`, { method: "POST", body: { tipo } }),
  /** La IA escribe un creativo: uno nuevo del tipo pedido, o uno existente (cid). */
  idearCreativo: (id: string, d: { tipo?: "imagen" | "video"; cid?: string; indicacion?: string }) =>
    backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}/creativos`, { method: "POST", body: { idear: true, ...d } }),
  generar: (id: string, ids?: string[], forzar = false) =>
    backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}/generar`, {
      method: "POST",
      body: { ...(ids ? { ids } : {}), ...(forzar ? { forzar: true } : {}) },
    }),
  crearCampana: (id: string) =>
    backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}/campana`, { method: "POST", body: {} }),
  publicar: (id: string, cid: string, texto: string) =>
    backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}/publicar`, { method: "POST", body: { cid, texto } }),
  activar: (id: string, pausar = false) =>
    backend<{ ok: boolean; proyecto: Proyecto }>(`${P}/proyectos/${id}/activar`, { method: "POST", body: { pausar } }),
  borrar: (id: string) => backend<{ ok: boolean }>(`${P}/proyectos/${id}`, { method: "DELETE" }),
};

export const pesos = (n: number) => `$${Math.round(Number(n) || 0).toLocaleString("es-CO").replace(/,/g, ".")}`;
