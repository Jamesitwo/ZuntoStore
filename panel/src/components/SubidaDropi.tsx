import { useConfirmar } from "../components/Confirmar";
import { useCallback, useEffect, useRef, useState } from "react";
import { errMsg } from "../api/client";
import { backend, backendSuave } from "../api/backend";
import { ESTADOS_PEDIDO } from "../api/endpoints";
import { useAuth } from "../auth/AuthContext";
import { useEtiquetaTienda } from "../lib/tiendas";
import { useInboxBot } from "../lib/botInbox";
import { AnalisisPedido } from "./AnalisisPedido";
import { IdPedidoLucidBot } from "./IdPedidoLucidBot";
import { ProductosAgotados } from "./ProductosAgotados";
import { VolverASubir } from "./VolverASubir";
import { OrdenesDropi } from "./OrdenesDropi";
import { SubidasRepetidas } from "./SubidasRepetidas";
import { ReglasEnvio, type ConfigEnvio, type ReglaProducto } from "./ReglasEnvio";
import { SesionesSubida } from "./SesionesSubida";
import { SheetProductos } from "./SheetProductos";
import { useToast } from "./Toast";
import { Campo, ErrorBanner, Spinner } from "./ui";

/**
 * Subida AUTOMATICA de pedidos a Dropi (con el seguro antidevoluciones).
 *
 * Es el motor que vive en server/subidaAutomatica.js: cada N segundos mira los
 * pedidos recientes de las tiendas marcadas, lee el chat que mando el bot, lo
 * pasa por el agente (producto/precio/direccion/confirmacion) y SOLO si todo
 * calza lo sube a Dropi por el navegador, con el seguro activado.
 *
 *   GET  /api/subida          -> config + ultimos pedidos tratados
 *   PUT  /api/subida/config   -> encender/apagar y configurar
 *   POST /api/subida/probar   -> ejecuta una vuelta ahora mismo
 *
 * Si el backend no esta arrancado, la tarjeta lo dice y queda deshabilitada.
 */

/** Cada cuánto revisa: de 30 segundos a 12 horas. */
const MAX_SEGUNDOS = 12 * 3600;

/** Resultados que se pueden reintentar desde el panel. */
/** Mensaje de Zunto para pedir la direccion (el servidor usa el mismo). */
const MENSAJE_CORREGIR_DEFECTO =
  "Hola {nombre} 👋 La dirección que nos diste («{direccion}») no es válida para la transportadora.\n\n¿Nos puedes dar otra dirección completa? Por ejemplo: *Calle 10 # 5-20, Barrio Centro* (tipo de vía, número # número-número y barrio).\n\nO, si prefieres, te lo enviamos a una *oficina de Interrapidísimo* cerca de ti y lo recoges allá 📦";

/** Motivos por los que el bot no sube un pedido y se le puede asignar a alguien. */
const MOTIVOS_ASIGNABLES: Array<[string, string]> = [
  ["direccion-invalida", "Dirección inválida"],
  ["requiere-revision", "Intentos agotados (frenado por el agente, sin chat, errores)"],
  ["requiere-humano", "Revisión manual (oficina, prepago, variantes)"],
  ["envio-caro", "Envío demasiado caro"],
  ["sin-transportadora", "Sin transportadora disponible"],
  ["sin-stock", "Producto agotado en Dropi"],
  ["posible-duplicado", "Posible pedido duplicado"],
  ["resultado-incierto", "Resultado incierto (verificar en Dropi)"],
];

const REINTENTABLES = ["requiere-revision", "direccion-invalida", "envio-caro", "sin-transportadora", "sin-stock"];
const EN_ALERTA = [...REINTENTABLES, "resultado-incierto", "posible-duplicado"];

/** "2 h 30 min", "45 min", "90 s". */
function textoDuracion(seg: number): string {
  if (!Number.isFinite(seg) || seg <= 0) return "";
  if (seg < 120) return `${seg} s`;
  const h = Math.floor(seg / 3600);
  const m = Math.round((seg % 3600) / 60);
  return h ? `${h} h${m ? ` ${m} min` : ""}` : `${m} min`;
}

/** Se pega en la consola de app.dropi.co: copia su localStorage (la sesion). */
const COMANDO_SESION = "copy(JSON.stringify(localStorage))";
/**
 * Lo mismo para el celular (sin consola): un marcador cuya direccion es este
 * codigo. Tocado dentro de app.dropi.co copia la sesion (o la muestra para
 * copiarla si el navegador no deja copiar solo).
 */
// Copia la sesion de Dropi del navegador (tambien en el celular). Si no hay
// token avisa. Al portapapeles va completa; si toca mostrarla para copiar a
// mano, solo lo necesario (las listas grandes cortan el texto en el celular).
const MARCADOR_SESION =
  "javascript:(()=>{if(!/dropi\\.co$/.test(location.hostname)){alert('Abre primero app.dropi.co con tu sesión iniciada');return}" +
  "if(!localStorage.getItem('DROPI_token')){alert('No hay sesión iniciada en Dropi en este navegador: entra con tu usuario, espera a que cargue el panel y vuelve a tocar el marcador.');return}" +
  "const L=localStorage,f={},o={};for(const k of ['DROPI_token','DROPI_LoginResult'])f[k]=o[k]=L.getItem(k)||'';const g=[];" +
  "for(let i=0;i<L.length;i++){const k=L.key(i),v=L.getItem(k)||'';if(k in f)continue;if(v.length<5000){f[k]=o[k]=v}else g.push([k,v])}for(const [k,v] of g)f[k]=v;const t=JSON.stringify(f);" +
  "const m=()=>prompt('Copia TODO este texto y pégalo en Zunto:',JSON.stringify(o));" +
  "navigator.clipboard?navigator.clipboard.writeText(t).then(()=>alert('Sesión de Dropi copiada. Vuelve a Zunto y pégala.'),m):m()})()";

function textoEstadoSesion(s: any): { texto: string; ok: boolean } {
  const desde = s?.desde ? new Date(s.desde).toLocaleString("es-CO") : "";
  if (s?.estado === "ok") return { texto: `Activa${desde ? ` · última confirmación ${desde}` : ""}`, ok: true };
  if (s?.estado === "requiere-login") return { texto: `VENCIDA desde ${desde}: la subida está detenida`, ok: false };
  if (s?.estado === "requiere-captcha") return { texto: `Dropi pide CAPTCHA desde ${desde}: la subida está detenida`, ok: false };
  return { texto: "Sin datos todavía (se sabrá en el primer intento)", ok: true };
}

function normalizaConfig(c: any): {
  automatico: boolean;
  dryRun: boolean;
  cadaSegundos: number;
  horario: { modo: "intervalo" | "horas"; horas: string[]; vueltas: number };
  transportadoraId: number;
  maxIntentos: number;
  maxDiasPedido: number;
  asignarFallidos: { activo: boolean; motivos: string[]; soloEnTurno: boolean };
  corregirDireccion: { activo: boolean; mensaje: string; esperarMin: number; maxHoras: number; flujoDespues: string };
  tiendas: string[];
  estados: number[];
  tiendasDropi: Record<string, string>;
  minCalificacionDireccion: number;
  programados: { diasAntes: number; subirSolo: boolean };
} & ConfigEnvio {
  const lista = (v: any) => (Array.isArray(v) ? v.map(Number).filter((x: number) => x > 0) : []) as number[];
  const num = (v: any) => (Number(v) > 0 ? Number(v) : null);
  const reglas: Record<string, ReglaProducto> = {};
  for (const [k, r] of Object.entries((c?.reglasProducto ?? {}) as Record<string, any>)) {
    reglas[k] = {
      nombre: String(r?.nombre ?? ""),
      transportadoras: lista(r?.transportadoras),
      maxPesos: num(r?.maxPesos),
      maxPorcentaje: num(r?.maxPorcentaje),
      gananciaMin: num(r?.gananciaMin),
    };
  }
  const generales = lista(c?.transportadoras);
  return {
    automatico: !!c?.automatico,
    dryRun: c?.dryRun !== false, // por defecto se prepara sin crear
    cadaSegundos: Math.max(30, Math.min(Number(c?.cadaSegundos) || 120, MAX_SEGUNDOS)),
    horario: {
      modo: c?.horario?.modo === "horas" ? "horas" : "intervalo",
      horas: Array.isArray(c?.horario?.horas) && c.horario.horas.length ? c.horario.horas.map(String) : ["23:00"],
      vueltas: Math.max(1, Math.min(Number(c?.horario?.vueltas) || 4, 10)),
    },
    transportadoraId: Number(c?.transportadoraId) || 5,
    transportadoras: generales.length ? generales : [Number(c?.transportadoraId) || 5],
    envio: { maxPesos: num(c?.envio?.maxPesos), maxPorcentaje: num(c?.envio?.maxPorcentaje), gananciaMin: num(c?.envio?.gananciaMin) },
    reglasProducto: reglas,
    oficinaInter: c?.oficinaInter === true,
    detectarOficinaInter: c?.detectarOficinaInter !== false,
    programados: {
      diasAntes: Number.isFinite(Number(c?.programados?.diasAntes)) ? Math.max(0, Math.min(30, Number(c.programados.diasAntes))) : 5,
      subirSolo: c?.programados?.subirSolo !== false,
    },
    minCalificacionDireccion: Number.isFinite(Number(c?.minCalificacionDireccion))
      ? Math.max(0, Math.min(100, Number(c.minCalificacionDireccion)))
      : 70,
    maxIntentos: Math.max(1, Math.min(Number(c?.maxIntentos) || 2, 10)),
    asignarFallidos: {
      activo: c?.asignarFallidos?.activo === true,
      motivos: Array.isArray(c?.asignarFallidos?.motivos) ? c.asignarFallidos.motivos.map(String) : MOTIVOS_ASIGNABLES.map(([m]) => m),
      soloEnTurno: c?.asignarFallidos?.soloEnTurno === true,
    },
    corregirDireccion: {
      activo: c?.corregirDireccion?.activo === true,
      mensaje: String(c?.corregirDireccion?.mensaje ?? ""),
      esperarMin: Number(c?.corregirDireccion?.esperarMin) || 30,
      maxHoras: Number(c?.corregirDireccion?.maxHoras) || 24,
      flujoDespues: String(c?.corregirDireccion?.flujoDespues ?? ""),
    },
    maxDiasPedido: Number.isFinite(Number(c?.maxDiasPedido)) ? Math.max(0, Math.min(365, Math.floor(Number(c.maxDiasPedido)))) : 5,
    tiendas: (Array.isArray(c?.tiendas) ? c.tiendas : []).map(String) as string[],
    estados: (Array.isArray(c?.estados) ? c.estados : []).map(Number) as number[],
    tiendasDropi:
      c?.tiendasDropi && typeof c.tiendasDropi === "object"
        ? Object.fromEntries(Object.entries(c.tiendasDropi).map(([k, v]) => [String(k), String(v ?? "")]))
        : {},
  };
}

/** Cuenta regresiva hasta la próxima revisión de la subida automática. */
function RelojSubida({
  reloj,
  cadaSegundos,
  onVuelta,
  onParar,
}: {
  reloj: any;
  cadaSegundos: number;
  onVuelta: () => void;
  onParar: () => void;
}) {
  const [ahora, setAhora] = useState(() => Date.now());
  // diferencia entre el reloj del servidor y el de este equipo
  const desfase = reloj?.ahora ? Date.parse(reloj.ahora) - Date.now() : 0;
  const avisado = useRef<string | null>(null);
  useEffect(() => {
    const t = setInterval(() => setAhora(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const proxima = reloj?.proxima ? Date.parse(reloj.proxima) : null;
  const falta = proxima ? Math.round((proxima - (ahora + desfase)) / 1000) : null;
  // al llegar a cero (y un rato después) se refresca para ver la vuelta
  useEffect(() => {
    if (falta === null || !reloj?.proxima) return;
    if (falta <= -5 && avisado.current !== reloj.proxima) {
      avisado.current = reloj.proxima;
      onVuelta();
    }
  }, [falta, reloj?.proxima, onVuelta]);
  if (reloj?.enCurso || reloj?.ronda) {
    const seg = reloj.desde ? Math.max(0, Math.round((ahora + desfase - Date.parse(reloj.desde)) / 1000)) : null;
    return (
      <div className="reloj-subida en-curso row between wrap" role="status">
        <span>
          <span className="reloj-punto" />
          {reloj.parando
            ? "Parando: termina el pedido que está subiendo y se detiene…"
            : reloj.enCurso
              ? `Subiendo pedidos ahora${seg !== null ? ` (${textoReloj(seg)})` : ""}…`
              : "Pausa entre vueltas de la ronda…"}
        </span>
        <button type="button" className="btn sm danger" disabled={!!reloj.parando} onClick={onParar}>
          {reloj.parando ? "Parando…" : "⏹ Parar subida"}
        </button>
      </div>
    );
  }
  if (falta === null) return null;
  const pct = Math.max(0, Math.min(100, 100 - (falta / Math.max(1, cadaSegundos)) * 100));
  return (
    <div className="reloj-subida" role="status" title={proxima ? `Próxima revisión: ${new Date(proxima - desfase).toLocaleTimeString("es-CO")}` : ""}>
      <div className="row between" style={{ marginBottom: 4 }}>
        <span>
          Próxima revisión en <strong>{falta > 0 ? textoReloj(falta) : "unos segundos"}</strong>
          {reloj?.detenida ? <span className="muted"> · la subida está en pausa hasta arreglar la sesión de Dropi</span> : null}
        </span>
        <span className="muted small">{proxima ? new Date(proxima - desfase).toLocaleTimeString("es-CO", { hour: "numeric", minute: "2-digit", second: "2-digit" }) : ""}</span>
      </div>
      <div className="reloj-barra">
        <div style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

/** 3725 -> "1:02:05", 75 -> "1:15". */
function textoReloj(seg: number) {
  const h = Math.floor(seg / 3600);
  const m = Math.floor((seg % 3600) / 60);
  const s = seg % 60;
  const dos = (n: number) => String(n).padStart(2, "0");
  return h ? `${h}:${dos(m)}:${dos(s)}` : `${m}:${dos(s)}`;
}

export function SubidaDropi() {
  const { session } = useAuth();
  const toast = useToast();
  const confirmar = useConfirmar();
  const etiqueta = useEtiquetaTienda();
  const inbox = useInboxBot();

  const [config, setConfig] = useState<any>(null);
  const [lucidBotConfig, setLucidBotConfig] = useState<any>(null);
  const [lucidBotForm, setLucidBotForm] = useState<any>({ activo: false, adminPhone: "", summaryField: "resumen_dropi", conversationFieldId: "", conversationFlowId: "", conversationFlowEnSubida: false, tagName: "", flowId: "", fields: [], pedidoFieldId: "", pedidoValor: "id", pedidoActivo: false });
  const [lucidBotToken, setLucidBotToken] = useState("");
  const [guardandoLucidBot, setGuardandoLucidBot] = useState(false);
  const [ultimos, setUltimos] = useState<any[]>([]);
  const [sesion, setSesion] = useState<any>(null);
  const [llm, setLlm] = useState<any>(null);
  const [llmForm, setLlmForm] = useState<{ proveedor: string; base: string; modelo: string }>({ proveedor: "openai", base: "", modelo: "" });
  // modelo escrito a mano (no esta en la lista del proveedor)
  const [llmModeloOtro, setLlmModeloOtro] = useState(false);
  const [llmKey, setLlmKey] = useState("");
  const [llmOcupado, setLlmOcupado] = useState<"" | "guardar" | "probar" | "borrar">("");
  const [llmPrueba, setLlmPrueba] = useState<{ ok: boolean; msg: string } | null>(null);
  const [promptTexto, setPromptTexto] = useState("");
  const [guardandoPrompt, setGuardandoPrompt] = useState(false);
  const [sesionTexto, setSesionTexto] = useState("");
  const [enviandoSesion, setEnviandoSesion] = useState(false);
  const [form, setForm] = useState(normalizaConfig({}));
  const [nota, setNota] = useState<string | null>(null);
  const [guardando, setGuardando] = useState(false);
  const [probando, setProbando] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [recarga, setRecarga] = useState(0);
  const cargado = useRef(false);

  const refrescar = () => setRecarga((x) => x + 1);
  // solo estado y últimos pedidos (no toca lo que estés editando)
  const refrescarEstado = useCallback(() => {
    void backendSuave<any>("/api/subida").then((r) => {
      if (!r?.ok) return;
      setConfig(r.config ?? null);
      setUltimos(Array.isArray(r.ultimos) ? r.ultimos : []);
    });
  }, []);
  // mientras corre una vuelta, se mira cada 5 s hasta que termine
  useEffect(() => {
    if (!config?.reloj?.enCurso && !config?.reloj?.ronda) return;
    const t = setTimeout(refrescarEstado, 5000);
    return () => clearTimeout(t);
  }, [config, refrescarEstado]);

  useEffect(() => {
    let cancel = false;
    void (async () => {
      const [r, rb, rs, rl] = await Promise.all([
        backendSuave<any>("/api/subida"),
        backendSuave<any>("/api/lucidbot/config"),
        backendSuave<any>("/api/dropi/sesion"),
        backendSuave<any>("/api/llm/config"),
      ]);
      if (cancel) return;
      setSesion(rs?.sesion ?? null);
      if (rl?.ok) {
        setLlm(rl);
        setLlmForm({ proveedor: rl.proveedor ?? "openai", base: rl.base ?? "", modelo: rl.modelo ?? "" });
        setPromptTexto(String(rl.prompt ?? ""));
      }
      if (rb?.config) {
        setLucidBotConfig(rb.config);
        setLucidBotForm({
          activo: !!rb.config.activo,
          adminPhone: rb.config.adminPhone ?? "",
          summaryField: rb.config.summaryField ?? "resumen_dropi",
          conversationFieldId: rb.config.conversationFieldId ?? rb.config.summaryFieldId ?? "",
          conversationFlowId: rb.config.conversationFlowId ?? "",
          conversationFlowEnSubida: !!rb.config.conversationFlowEnSubida,
          tagName: rb.config.tagName ?? "",
          flowId: rb.config.flowId ?? "",
          fields: Array.isArray(rb.config.fields) ? rb.config.fields : [],
          pedidoFieldId: rb.config.pedidoFieldId ?? "",
          pedidoValor: rb.config.pedidoValor === "numero" ? "numero" : "id",
          pedidoActivo: !!rb.config.pedidoActivo,
        });
      }
      if (!r || r.ok === false) {
        setConfig(null);
        setNota(
          (r && typeof r.msg === "string" && r.msg) ||
            "Backend propio no disponible: arranca server/ con npm start para configurar la subida a Dropi.",
        );
        return;
      }
      setNota(null);
      setConfig(r.config ?? null);
      setUltimos(Array.isArray(r.ultimos) ? r.ultimos : []);
      if (!cargado.current && r.config) {
        cargado.current = true;
        setForm(normalizaConfig(r.config));
      }
    })();
    return () => {
      cancel = true;
    };
  }, [recarga]);

  const enviarSesion = async () => {
    const texto = sesionTexto.trim();
    if (!texto) return;
    setEnviandoSesion(true);
    setErr(null);
    try {
      const r: any = await backend("/api/dropi/sesion", { method: "POST", body: { localStorage: texto } });
      setSesion(r?.sesion ?? null);
      setSesionTexto("");
      toast.success(r?.msg || "Sesión de Dropi actualizada");
      refrescar();
    } catch (e) {
      const m = errMsg(e);
      setErr(m);
      toast.error(m);
    } finally {
      setEnviandoSesion(false);
    }
  };

  /** Cuerpo para guardar/probar: la key solo si se escribio una nueva. */
  const cuerpoLlm = () => ({
    proveedor: llmForm.proveedor,
    ...(llmForm.proveedor === "otro" ? { base: llmForm.base } : {}),
    modelo: llmForm.modelo,
    ...(llmKey.trim() ? { apiKey: llmKey.trim() } : {}),
  });

  const guardarLlm = async () => {
    setLlmOcupado("guardar");
    setErr(null);
    try {
      const r: any = await backend("/api/llm/config", { method: "PUT", body: cuerpoLlm() });
      setLlm(r);
      setLlmKey("");
      toast.success(r?.aviso || "Configuración de la IA guardada");
    } catch (e) {
      const m = errMsg(e);
      setErr(m);
      toast.error(m);
    } finally {
      setLlmOcupado("");
    }
  };

  const probarLlm = async () => {
    setLlmOcupado("probar");
    setLlmPrueba(null);
    try {
      const r: any = await backend("/api/llm/probar", { method: "POST", body: cuerpoLlm() }).catch((e) => ({ ok: false, msg: errMsg(e) }));
      setLlmPrueba({ ok: !!r?.ok, msg: String(r?.msg ?? "") });
    } finally {
      setLlmOcupado("");
    }
  };

  /** Guarda las instrucciones; `null` vuelve a las predeterminadas. */
  const guardarPrompt = async (texto: string | null) => {
    if (texto === null && !(await confirmar({ titulo: "¿Volver a las instrucciones predeterminadas?", mensaje: "Se perderán las instrucciones que escribiste.", confirmar: "Restablecer", peligro: true }))) return;
    setGuardandoPrompt(true);
    try {
      const r: any = await backend("/api/llm/config", { method: "PUT", body: { prompt: texto } });
      setLlm(r);
      setPromptTexto(String(r?.prompt ?? ""));
      toast.success(texto === null ? "Se restauraron las instrucciones predeterminadas" : "Instrucciones de la IA guardadas");
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setGuardandoPrompt(false);
    }
  };

  const borrarLlm = async () => {
    if (!(await confirmar({ titulo: "¿Borrar la API key de la IA?", mensaje: "Se volverá a usar la del archivo .env del servidor, si hay una.", confirmar: "Borrar", peligro: true }))) return;
    setLlmOcupado("borrar");
    try {
      const r: any = await backend("/api/llm/config", { method: "DELETE" });
      setLlm(r);
      setLlmForm({ proveedor: r.proveedor ?? "openai", base: r.base ?? "", modelo: r.modelo ?? "" });
      toast.info("API key del panel borrada");
    } catch (e) {
      toast.error(errMsg(e));
    } finally {
      setLlmOcupado("");
    }
  };

  const copiarMarcador = async () => {
    try {
      await navigator.clipboard.writeText(MARCADOR_SESION);
      toast.success("Código del marcador copiado");
    } catch {
      window.prompt("Copia este código:", MARCADOR_SESION);
    }
  };
  const copiarComando = async () => {
    try {
      await navigator.clipboard.writeText(COMANDO_SESION);
      toast.success("Comando copiado");
    } catch {
      toast.error("No se pudo copiar: selecciónalo y cópialo a mano");
    }
  };

  const guardarLucidBot = async (borrarToken = false) => {
    setGuardandoLucidBot(true);
    setErr(null);
    try {
      const r: any = await backend("/api/lucidbot/config", {
        method: "PUT",
        body: {
          ...lucidBotForm,
          ...(lucidBotToken.trim() ? { token: lucidBotToken.trim() } : {}),
          ...(borrarToken ? { borrarToken: true, activo: false } : {}),
        },
      });
      setLucidBotConfig(r?.config ?? null);
      setLucidBotToken("");
      toast.success(borrarToken ? "Token de Lucid Bot eliminado" : "Notificación a Lucid Bot guardada");
    } catch (e) {
      const m = errMsg(e);
      setErr(m);
      toast.error(m);
    } finally {
      setGuardandoLucidBot(false);
    }
  };

  const actualizarCampoLucidBot = (i: number, campo: "field_name" | "value", valor: string) => {
    setLucidBotForm((f: any) => ({
      ...f,
      fields: f.fields.map((x: any, j: number) => j === i ? { ...x, [campo]: valor } : x),
    }));
  };

  const guardar = async () => {
    setGuardando(true);
    setErr(null);
    try {
      const r: any = await backend("/api/subida/config", { method: "PUT", body: { ...form } });
      setConfig(r?.config ?? null);
      if (r?.config) setForm(normalizaConfig(r.config));
      toast.success("Configuración de la subida a Dropi guardada");
      refrescar();
    } catch (e) {
      const m = errMsg(e);
      setErr(m);
      toast.error(m);
    } finally {
      setGuardando(false);
    }
  };

  const probar = async () => {
    setProbando(true);
    setErr(null);
    try {
      const r: any = await backend("/api/subida/probar", { method: "POST", body: {} });
      if (r?.ok === false) throw new Error(r.error || r.msg || "La subida no pudo ejecutarse");
      if (r?.saltado === "en curso") {
        toast.info("Ya hay una vuelta en curso");
        return;
      }
      const subidos = Number(r?.subidos ?? 0);
      const frenados = Number(r?.frenados ?? 0);
      const omitidos = Number(r?.omitidos ?? 0);
      const inciertos = Number(r?.inciertos ?? 0);
      if (inciertos) {
        toast.error(`${inciertos} resultado(s) incierto(s): verifica en Dropi antes de reintentar`);
        refrescar();
        return;
      }
      const resumen = r?.dryRun
        ? `${subidos} pedido(s) preparado(s)`
        : subidos
          ? `${subidos} pedido(s) creado(s) en Dropi`
          : "Vuelta ejecutada: no había nada que subir";
      const conteoAdicional = [
        frenados ? `${frenados} frenados` : "",
        omitidos ? `${omitidos} omitidos` : "",
        r?.revision ? `${r.revision} pasaron a revisión` : "",
      ].filter(Boolean).join(" · ");
      toast.success(`${resumen}${conteoAdicional ? ` · ${conteoAdicional}` : ""}`);
      refrescar();
    } catch (e) {
      const m = errMsg(e);
      setErr(m);
      toast.error(m);
    } finally {
      setProbando(false);
    }
  };

  const aprobarDuplicado = async (id: string) => {
    if (!(await confirmar({ titulo: `Pedido ${id}: ¿es una compra nueva?`, mensaje: "Confirma que revisaste el chat y que es una compra NUEVA, no el mismo pedido repetido. Se subirá a Dropi.", confirmar: "Sí, es nueva", icono: "🛒" }))) return;
    try {
      await backend(`/api/subida/pedido/${encodeURIComponent(id)}/aprobar-duplicado`, { method: "POST", body: {} });
      toast.info(`Pedido ${id}: se subirá en la próxima vuelta`);
      refrescar();
    } catch (e) {
      toast.error(errMsg(e));
    }
  };

  const reintentarRevision = async (id?: string) => {
    try {
      const r: any = await backend("/api/subida/reintentar", {
        method: "POST",
        body: id ? { id } : { todos: true },
      });
      toast.info(
        id
          ? r?.ahora
            ? `Pedido ${id}: se está subiendo ya`
            : `Pedido ${id}: se volverá a intentar en la próxima vuelta`
          : `${r?.rearmados ?? 0} pedido(s) se volverán a intentar`,
      );
      refrescar();
    } catch (e) {
      const m = errMsg(e);
      setErr(m);
      toast.error(m);
    }
  };

  const yaSubido = async (id: string) => {
    if (!(await confirmar({ titulo: `¿Ya subiste el pedido ${id} a mano?`, mensaje: "Sale de revisión y Zunto no lo vuelve a intentar subir.", confirmar: "Sí, ya lo subí", icono: "✓" }))) return;
    try {
      await backend(`/api/subida/pedido/${encodeURIComponent(id)}/resuelto`, { method: "POST", body: {} });
      toast.success(`Pedido ${id} marcado como subido a mano`);
      refrescar();
    } catch (e) {
      const m = errMsg(e);
      setErr(m);
      toast.error(m);
    }
  };

  const reintentarIncierto = async (id: string) => {
    if (!(await confirmar({ titulo: `¿El pedido ${id} NO está en Dropi?`, mensaje: "Confirma que lo buscaste en Dropi y verificaste que no existe. Solo entonces se vuelve a intentar, para no duplicarlo.", confirmar: "No está, reintentar", peligro: true }))) return;
    try {
      await backend("/api/subida/reintentar", {
        method: "POST",
        body: { id, confirmarNoCreado: true },
      });
      toast.info(`Pedido ${id} habilitado para un nuevo intento`);
      refrescar();
    } catch (e) {
      const m = errMsg(e);
      setErr(m);
      toast.error(m);
    }
  };

  const pararSubida = async () => {
    const si = await confirmar({
      titulo: "¿Parar la subida?",
      mensaje:
        "Zunto termina el pedido que está subiendo en este momento (para no dejarlo a medias en Dropi) y no sigue con los demás. Los que falten se suben en la próxima revisión.",
      confirmar: "Parar subida",
      peligro: true,
    });
    if (!si) return;
    try {
      const r: any = await backend("/api/subida/parar", { method: "POST", body: {} });
      if (r?.config) setConfig(r.config);
      if (r?.ok) toast.success(r.msg ?? "Se detiene al terminar el pedido actual");
      else toast.error(r?.msg ?? "No se pudo parar");
    } catch (e) {
      toast.error(errMsg(e));
    }
    refrescarEstado();
  };

  return (
    <section className="card">
      <div className="row between wrap">
        <div className="card-title" style={{ marginBottom: 0 }}>
          Subida automática a Dropi
        </div>
        <span className={`chip${config?.automatico ? " ok" : ""}`}>
          {config === null
            ? "sin conectar"
            : config.automatico
              ? "ACTIVA"
              : "apagada"}
        </span>
      </div>
      {config?.automatico || config?.reloj?.enCurso || config?.reloj?.ronda ? (
        <RelojSubida
          reloj={config.reloj}
          cadaSegundos={config.horario?.modo === "horas" ? 86400 : Number(config.cadaSegundos) || 120}
          onVuelta={refrescarEstado}
          onParar={() => void pararSubida()}
        />
      ) : null}

      <p className="muted small" style={{ marginTop: 8 }}>
        Con <strong>la subida encendida</strong>, el backend mira cada N segundos los pedidos
        recientes de las tiendas marcadas, lee el chat que envió el bot, lo valida con el agente
        (producto, cantidad, precio, dirección, confirmación y fecha de entrega futura) y <strong>solo si todo calza</strong>{" "}
        lo sube a Dropi por el navegador con el <strong>seguro antidevoluciones</strong> activado.
        Si algo no calza, <strong>no sube nada</strong>: lo deja registrado como pendiente de
        revisión. Con <em>Preparar sin crear</em> solo arma el formulario para revisarlo.
      </p>

      {nota ? <p className="muted small">{nota}</p> : null}

      <SesionesSubida sesiones={config?.sesiones} />

      {config !== null ? (
        <details className="card" open={sesion?.estado === "requiere-login" || sesion?.estado === "requiere-captcha"}>
          <summary className="card-title">
            Sesión de Dropi{" "}
            <span className={`chip${textoEstadoSesion(sesion).ok ? " ok" : ""}`}>
              {sesion?.estado === "ok" ? "activa" : sesion?.estado === "requiere-login" ? "vencida" : sesion?.estado === "requiere-captcha" ? "captcha" : "—"}
            </span>
          </summary>
          <p className="muted small">
            {textoEstadoSesion(sesion).texto}
            {sesion?.pendientes ? ` · al menos ${sesion.pendientes} pedido(s) esperando` : ""}
            {sesion?.aviso ? ` · aviso por Lucid Bot: ${sesion.aviso}` : ""}
          </p>
          <p className="muted small">
            El servidor sube los pedidos con una copia de tu sesión de Dropi. Cuando vence, la subida se
            detiene, te llega un aviso por Lucid Bot y los pedidos quedan pendientes: se suben solos en
            cuanto la actualizas así:
          </p>
          <ol className="small">
            <li>
              Abre <strong>app.dropi.co</strong> en tu navegador e inicia sesión (si hay captcha, lo resuelves ahí).
            </li>
            <li>
              Pulsa <strong>F12</strong> → pestaña <strong>Consola</strong>, pega este comando y pulsa Enter
              (la primera vez Chrome puede pedirte escribir <code>allow pasting</code>):{" "}
              <code>{COMANDO_SESION}</code>{" "}
              <button className="btn sm" onClick={() => void copiarComando()}>Copiar comando</button>
            </li>
            <li>Vuelve aquí, pega con Ctrl+V en el cuadro y pulsa «Actualizar sesión».</li>
          </ol>
          <details className="sesion-celular">
            <summary className="small">¿Estás en el celular? (sin F12)</summary>
            <ol className="small">
              <li>
                Copia este código:{" "}
                <button className="btn sm" onClick={() => void copiarMarcador()}>
                  Copiar código del marcador
                </button>
              </li>
              <li>
                En Chrome (Android) o Safari (iPhone), guarda cualquier página como <strong>favorito</strong> y edítalo:
                nómbralo <strong>Zunto sesión</strong> y en la <strong>dirección (URL)</strong> borra lo que haya y pega
                el código. Esto se hace una sola vez.
              </li>
              <li>
                Abre <strong>app.dropi.co</strong> con tu sesión iniciada. Toca la barra de direcciones, escribe{" "}
                <strong>Zunto sesión</strong> y toca el favorito que aparece (el de la estrella). En iPhone ábrelo desde
                Favoritos.
              </li>
              <li>
                Sale «Sesión de Dropi copiada» (o un cuadro con el texto: tócalo, selecciona todo y copia). Vuelve aquí,
                pégalo en el cuadro y pulsa «Actualizar sesión».
              </li>
            </ol>
          </details>
          <div className="field">
            <label htmlFor="dropi-sesion">Sesión copiada de Dropi</label>
            <textarea
              id="dropi-sesion"
              rows={3}
              value={sesionTexto}
              onChange={(e) => setSesionTexto(e.target.value)}
              placeholder='{"..." : "..."}'
              spellCheck={false}
              autoComplete="off"
            />
            <span className="campo-ayuda">
              Es como tu contraseña de Dropi: no la compartas ni la pegues en otro sitio. El servidor la
              usa solo para subir pedidos y no la muestra.
            </span>
          </div>
          <div className="row gap" style={{ marginTop: 8 }}>
            <button className="btn primary" onClick={() => void enviarSesion()} disabled={enviandoSesion || !sesionTexto.trim()}>
              {enviandoSesion ? "Comprobando en Dropi..." : "Actualizar sesión"}
            </button>
          </div>
        </details>
      ) : null}

      {llm ? (
        <details className="card" open={!llm.configurada}>
          <summary className="card-title">
            IA que lee los chats{" "}
            <span className={`chip${llm.configurada ? " ok" : ""}`}>{llm.configurada ? "configurada" : "sin API key"}</span>
          </summary>
          <p className="muted small">
            La IA solo extrae los datos del chat (producto, cantidad, precio, dirección, confirmación); la decisión
            de subir la toma el sistema. El consumo se cobra a la cuenta dueña de la API key.
            {llm.configurada
              ? ` Ahora: ${llm.proveedores?.[llm.proveedor]?.nombre ?? llm.base} · ${llm.modelo} · key ${llm.apiKeyVista} (guardada en ${llm.origen === "panel" ? "el panel" : "el .env del servidor"}).`
              : " Sin API key, todos los pedidos se frenan."}
          </p>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="llm-prov">Proveedor</label>
              <select
                id="llm-prov"
                value={llmForm.proveedor}
                onChange={(e) => {
                  const prov = e.target.value;
                  const p = llm.proveedores?.[prov];
                  setLlmForm((f) => ({ proveedor: prov, base: p?.base ?? f.base, modelo: p?.modelo ?? f.modelo }));
                  setLlmModeloOtro(false);
                  setLlmPrueba(null);
                }}
              >
                {Object.entries(llm.proveedores ?? {}).map(([id, p]: [string, any]) => (
                  <option key={id} value={id}>{p.nombre}</option>
                ))}
                <option value="otro">Otro (compatible con OpenAI)</option>
              </select>
            </div>
            {llmForm.proveedor === "otro" ? (
              <div className="field">
                <label htmlFor="llm-base">URL de la API</label>
                <input
                  id="llm-base"
                  value={llmForm.base}
                  onChange={(e) => setLlmForm((f) => ({ ...f, base: e.target.value }))}
                  placeholder="https://.../v1"
                />
              </div>
            ) : null}
            <div className="field">
              <label htmlFor="llm-modelo">Modelo</label>
              {(() => {
                const lista: Array<{ id: string; nombre: string }> = llm.proveedores?.[llmForm.proveedor]?.modelos ?? [];
                const enLista = lista.some((m) => m.id === llmForm.modelo);
                const otro = !lista.length || llmModeloOtro || (Boolean(llmForm.modelo) && !enLista);
                return (
                  <>
                    {lista.length ? (
                      <select
                        id="llm-modelo"
                        value={otro ? "__otro" : llmForm.modelo}
                        onChange={(e) => {
                          const v = e.target.value;
                          setLlmPrueba(null);
                          if (v === "__otro") {
                            setLlmModeloOtro(true);
                            return;
                          }
                          setLlmModeloOtro(false);
                          setLlmForm((f) => ({ ...f, modelo: v }));
                        }}
                      >
                        {lista.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.nombre}
                          </option>
                        ))}
                        <option value="__otro">Otro (escribir el nombre)…</option>
                      </select>
                    ) : null}
                    {otro ? (
                      <input
                        id={lista.length ? "llm-modelo-otro" : "llm-modelo"}
                        style={lista.length ? { marginTop: 6 } : undefined}
                        value={llmForm.modelo}
                        onChange={(e) => setLlmForm((f) => ({ ...f, modelo: e.target.value }))}
                        placeholder="nombre exacto del modelo"
                      />
                    ) : null}
                    {llmForm.modelo && !enLista && lista.length ? (
                      <p className="campo-ayuda">Este modelo no está en la lista: dale «Probar» antes de guardar (puede estar retirado).</p>
                    ) : null}
                  </>
                );
              })()}
            </div>
            <div className="field">
              <label htmlFor="llm-key">API key</label>
              <input
                id="llm-key"
                type="password"
                autoComplete="new-password"
                value={llmKey}
                onChange={(e) => setLlmKey(e.target.value)}
                placeholder={llm.configurada ? `Guardada (${llm.apiKeyVista}); vacío conserva la actual` : "Pega tu API key"}
              />
            </div>
          </div>
          {llmPrueba ? (
            <div className={`banner ${llmPrueba.ok ? "info" : "warn"}`} style={{ marginTop: 8 }}>{llmPrueba.msg}</div>
          ) : null}
          <div className="row gap" style={{ marginTop: 8 }}>
            <button className="btn" onClick={() => void probarLlm()} disabled={!!llmOcupado}>
              {llmOcupado === "probar" ? "Probando..." : "Probar"}
            </button>
            <button className="btn primary" onClick={() => void guardarLlm()} disabled={!!llmOcupado}>
              {llmOcupado === "guardar" ? "Guardando..." : "Guardar IA"}
            </button>
            {llm.origen === "panel" ? (
              <button className="btn danger" onClick={() => void borrarLlm()} disabled={!!llmOcupado}>
                Borrar key del panel
              </button>
            ) : null}
          </div>

          <details className="prompt-ia" style={{ marginTop: 12 }}>
            <summary>
              Instrucciones de la IA (prompt){" "}
              <span className={`chip${llm.promptPersonalizado ? " alerta" : " ok"}`}>
                {llm.promptPersonalizado ? "personalizadas" : "predeterminadas"}
              </span>
            </summary>
            <p className="muted small">
              Es lo que la IA recibe para leer cada chat. Puedes ajustar el lenguaje o agregar casos propios de tu
              tienda, pero <strong>conserva los nombres de los campos del JSON</strong> (producto, cantidad,
              precioAcordado, direccion, clienteConfirmo, entregaFutura, direccionEnvio, evidencia…): si la IA deja
              de devolver alguno, ese chequeo falla y los pedidos se frenan. La decisión de subir sigue siendo del
              sistema. Después de cambiarlas, prueba con <em>Validar pedido</em> en un pedido antes de dejarlo en
              automático.
            </p>
            <textarea
              className="prompt-ia-texto"
              rows={18}
              spellCheck={false}
              value={promptTexto}
              onChange={(e) => setPromptTexto(e.target.value)}
            />
            <div className="row gap" style={{ marginTop: 8 }}>
              <button
                className="btn primary"
                onClick={() => void guardarPrompt(promptTexto)}
                disabled={guardandoPrompt || promptTexto.trim() === String(llm.prompt ?? "").trim()}
              >
                {guardandoPrompt ? "Guardando..." : "Guardar instrucciones"}
              </button>
              {promptTexto.trim() !== String(llm.prompt ?? "").trim() ? (
                <button className="btn" onClick={() => setPromptTexto(String(llm.prompt ?? ""))} disabled={guardandoPrompt}>
                  Descartar cambios
                </button>
              ) : null}
              {llm.promptPersonalizado ? (
                <button className="btn danger" onClick={() => void guardarPrompt(null)} disabled={guardandoPrompt}>
                  Restaurar las predeterminadas
                </button>
              ) : null}
              <span className="muted small">{promptTexto.length.toLocaleString("es-CO")} caracteres</span>
            </div>
          </details>
        </details>
      ) : null}

      {lucidBotConfig ? (
        <details className="card" open>
          <summary className="card-title">Conversación y avisos de Lucid Bot</summary>
          <p className="muted small">
            Antes de validar el pedido, el servidor consulta en LucidBot la conversación más reciente del cliente. Después de un intento real, te avisa a ti (el teléfono del admin) por la API de contactos: los datos del pedido y del cliente van en los campos personalizados para que el flujo los use. Al cliente no se le envía nada. Las pruebas en modo preparación no envían avisos.
          </p>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="lb-token">X-ACCESS-TOKEN</label>
              <input
                id="lb-token"
                type="password"
                autoComplete="new-password"
                value={lucidBotToken}
                onChange={(e) => setLucidBotToken(e.target.value)}
                placeholder={lucidBotConfig.tokenConfigurado ? "Guardado (" + lucidBotConfig.tokenVista + "); vacío conserva el actual" : "Token de Lucid Bot"}
              />
            </div>
            <div className="field">
              <label htmlFor="lb-conversation-field-id">ID del campo que contiene la conversación</label>
              <input
                id="lb-conversation-field-id"
                inputMode="numeric"
                value={lucidBotForm.conversationFieldId}
                onChange={(e) => setLucidBotForm((f: any) => ({ ...f, conversationFieldId: e.target.value }))}
                placeholder="Ej. 12345"
              />
              <span className="campo-ayuda">Se consulta con GET /contacts/ID/custom_fields/ID antes de subir. El ID del contacto sale del enlace del inbox.</span>
            </div>
            <div className="field">
              <label htmlFor="lb-conversation-flow-id">ID del flujo que actualiza la conversación (opcional)</label>
              <input
                id="lb-conversation-flow-id"
                inputMode="numeric"
                value={lucidBotForm.conversationFlowId}
                onChange={(e) => setLucidBotForm((f: any) => ({ ...f, conversationFlowId: e.target.value }))}
                placeholder="Ej. 67890"
              />
              <span className="campo-ayuda">
                Antes de leer el chat, Zunto ejecuta este flujo (POST /contacts/ID/send/FLUJO), espera 3 s y lee el campo: así
                el chat llega hasta la última interacción. El flujo solo debe guardar la conversación en el campo (sin mensajes
                al cliente). En la subida automática cada pedido tarda ~3 s más.
              </span>
              {lucidBotForm.conversationFlowId ? (
                <label className="switch" htmlFor="lb-flow-subida" style={{ marginTop: 8 }}>
                  <input
                    id="lb-flow-subida"
                    type="checkbox"
                    checked={!!lucidBotForm.conversationFlowEnSubida}
                    onChange={(e) => setLucidBotForm((f: any) => ({ ...f, conversationFlowEnSubida: e.target.checked }))}
                  />
                  <span className="switch-pista" aria-hidden="true" />
                  <span className="switch-texto small">
                    {lucidBotForm.conversationFlowEnSubida ? "También en la subida automática" : "Solo al ver o subir a mano"}
                  </span>
                </label>
              ) : null}
            </div>
            <div className="field">
              <label htmlFor="lb-admin-phone">Teléfono del admin que recibe los avisos</label>
              <input
                id="lb-admin-phone"
                type="tel"
                inputMode="tel"
                value={lucidBotForm.adminPhone}
                onChange={(e) => setLucidBotForm((f: any) => ({ ...f, adminPhone: e.target.value }))}
                placeholder="+573001234567"
              />
              <span className="campo-ayuda">Va en el <code>phone</code> del POST /contacts. Debe ser un contacto que ya exista en Lucid Bot.</span>
            </div>
            <div className="field">
              <label htmlFor="lb-summary-field">Nombre del campo para el resumen de subida</label>
              <input
                id="lb-summary-field"
                value={lucidBotForm.summaryField}
                onChange={(e) => setLucidBotForm((f: any) => ({ ...f, summaryField: e.target.value }))}
                placeholder="resumen_dropi"
              />
              <span className="campo-ayuda">Campo del contacto del admin donde se escribe el resumen de cada intento real (úsalo en el mensaje del flujo).</span>
            </div>
            <div className="field">
              <label htmlFor="lb-flow-id">ID del flujo que te notifica (opcional)</label>
              <input
                id="lb-flow-id"
                inputMode="numeric"
                value={lucidBotForm.flowId}
                onChange={(e) => setLucidBotForm((f: any) => ({ ...f, flowId: e.target.value }))}
                placeholder="Ej. 54321"
              />
            </div>
            <div className="field">
              <label htmlFor="lb-tag">Etiqueta (opcional)</label>
              <input
                id="lb-tag"
                value={lucidBotForm.tagName}
                onChange={(e) => setLucidBotForm((f: any) => ({ ...f, tagName: e.target.value }))}
                placeholder="dropi_resultado"
              />
            </div>
          </div>
          <div className="field" style={{ marginTop: 8 }}>
            <label className="switch" htmlFor="lb-on">
              <input
                id="lb-on"
                type="checkbox"
                checked={lucidBotForm.activo}
                onChange={(e) => setLucidBotForm((f: any) => ({ ...f, activo: e.target.checked }))}
              />
              <span className="switch-pista" aria-hidden="true" />
              <span className="switch-texto">{lucidBotForm.activo ? "Notificaciones activas" : "Notificaciones apagadas"}</span>
            </label>
          </div>
          <IdPedidoLucidBot
            form={lucidBotForm}
            onChange={(patch) => setLucidBotForm((f: any) => ({ ...f, ...patch }))}
          />
          <div className="card-title" style={{ marginTop: 12 }}>Campos personalizados adicionales</div>
          <p className="muted small">
            Se guardan en el contacto del admin para dar contexto al aviso. Valores dinámicos: <code>{"{{resumen}}"}</code>, <code>{"{{resultado}}"}</code>, <code>{"{{pedido}}"}</code>, <code>{"{{idDropi}}"}</code> y, del cliente, <code>{"{{cliente}}"}</code>, <code>{"{{phone}}"}</code>, <code>{"{{first_name}}"}</code>, <code>{"{{last_name}}"}</code> y <code>{"{{email}}"}</code>.
          </p>
          {(lucidBotForm.fields ?? []).map((f: any, i: number) => (
            <div className="form-grid" key={i} style={{ marginBottom: 8 }}>
              <div className="field">
                <label>Nombre de campo</label>
                <input value={f.field_name ?? ""} onChange={(e) => actualizarCampoLucidBot(i, "field_name", e.target.value)} placeholder="campo_personalizado" />
              </div>
              <div className="field">
                <label>Valor</label>
                <input value={f.value ?? ""} onChange={(e) => actualizarCampoLucidBot(i, "value", e.target.value)} placeholder="{{resumen}}" />
              </div>
              <button className="btn sm danger" onClick={() => setLucidBotForm((v: any) => ({ ...v, fields: v.fields.filter((_: any, j: number) => j !== i) }))}>Quitar</button>
            </div>
          ))}
          <div className="row gap" style={{ marginTop: 8 }}>
            <button className="btn sm" onClick={() => setLucidBotForm((f: any) => ({ ...f, fields: [...(f.fields ?? []), { field_name: "", value: "" }] }))}>+ Añadir campo</button>
            <button className="btn primary" onClick={() => void guardarLucidBot()} disabled={guardandoLucidBot}>
              {guardandoLucidBot ? "Guardando..." : "Guardar Lucid Bot"}
            </button>
            {lucidBotConfig.tokenConfigurado ? <button className="btn danger" onClick={() => void guardarLucidBot(true)} disabled={guardandoLucidBot}>Borrar token</button> : null}
          </div>
        </details>
      ) : null}

      {config === null ? (
        nota ? null : (
          <Spinner label="Consultando la subida automática..." />
        )
      ) : (
        <>
          <div className="form-grid">
            <div className="field">
              <label htmlFor="sub-on">Subida automática</label>
              <label className="switch" htmlFor="sub-on">
                <input
                  id="sub-on"
                  type="checkbox"
                  checked={form.automatico}
                  onChange={(e) => setForm((f) => ({ ...f, automatico: e.target.checked }))}
                />
                <span className="switch-pista" aria-hidden="true" />
                <span className="switch-texto">{form.automatico ? "Encendida" : "Apagada"}</span>
              </label>
              <p className="campo-ayuda">
                Se hace efectiva al guardar. El chip de arriba refleja lo guardado ahora mismo.
              </p>
            </div>

            <div className="field">
              <label htmlFor="sub-dry">Modo de prueba</label>
              <label className="switch" htmlFor="sub-dry">
                <input
                  id="sub-dry"
                  type="checkbox"
                  checked={form.dryRun}
                  onChange={(e) => setForm((f) => ({ ...f, dryRun: e.target.checked }))}
                />
                <span className="switch-pista" aria-hidden="true" />
                <span className="switch-texto">
                  {form.dryRun ? "Preparar sin crear" : "Subir de verdad"}
                </span>
              </label>
              <p className="campo-ayuda">
                Con <em>Preparar sin crear</em> se rellena el formulario de Dropi pero no se pulsa
                crear. Apágalo para que los pedidos se suban de verdad.
              </p>
            </div>

            <div className="field campo-modo-subida">
              <label>Cuándo revisa los pedidos</label>
              <div className="creador-niveles subida-modo" role="radiogroup" aria-label="Cuándo revisa los pedidos">
                {(
                  [
                    ["intervalo", "Cada cierto tiempo", "Revisa todo el día, cada X minutos u horas"],
                    ["horas", "A una hora fija", "Por ejemplo a las 11 p. m., todos los del día de una vez"],
                  ] as const
                ).map(([id, nombre, ayuda]) => (
                  <button
                    key={id}
                    type="button"
                    role="radio"
                    aria-checked={form.horario.modo === id}
                    className={`creador-nivel${form.horario.modo === id ? " activo" : ""}`}
                    onClick={() => setForm((f) => ({ ...f, horario: { ...f.horario, modo: id } }))}
                  >
                    <strong>{nombre}</strong>
                    <span>{ayuda}</span>
                  </button>
                ))}
              </div>
            </div>

            {form.horario.modo === "horas" ? (
              <div className="field">
                <label>Horas (hora de Colombia)</label>
                <div className="horas-subida">
                  {form.horario.horas.map((h, i) => (
                    <span key={i} className="hora-subida">
                      <input
                        type="time"
                        aria-label={`Hora ${i + 1}`}
                        value={h}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            horario: { ...f.horario, horas: f.horario.horas.map((x, j) => (j === i ? e.target.value : x)) },
                          }))
                        }
                      />
                      {form.horario.horas.length > 1 ? (
                        <button
                          type="button"
                          className="btn ghost sm"
                          aria-label={`Quitar la hora ${h}`}
                          onClick={() =>
                            setForm((f) => ({ ...f, horario: { ...f.horario, horas: f.horario.horas.filter((_, j) => j !== i) } }))
                          }
                        >
                          ✕
                        </button>
                      ) : null}
                    </span>
                  ))}
                  {form.horario.horas.length < 6 ? (
                    <button
                      type="button"
                      className="btn ghost sm"
                      onClick={() => setForm((f) => ({ ...f, horario: { ...f.horario, horas: [...f.horario.horas, "12:00"] } }))}
                    >
                      + Otra hora
                    </button>
                  ) : null}
                </div>
                <p className="campo-ayuda">
                  A esa hora revisa todos los pedidos pendientes. Si hay muchos (más de 700) o alguno falla y toca reintentar, da hasta{" "}
                  {form.horario.vueltas} vueltas seguidas, con 1,5 minutos entre una y otra. El resto del día no sube nada solo; el botón
                  «Probar ahora» sigue funcionando.
                </p>
              </div>
            ) : null}

            {form.horario.modo === "intervalo" ? (
            <Campo
              id="sub-cada"
              label="Cada cuánto revisa"
              ayuda={`De 30 segundos a 12 horas${form.cadaSegundos ? ` · ahora: cada ${textoDuracion(form.cadaSegundos)}` : ""}. Solo mira pedidos nuevos: nunca reenvía.`}
            >
              <span className="intervalo">
                <input
                  id="sub-cada"
                  type="number"
                  min={form.cadaSegundos >= 3600 ? 1 : form.cadaSegundos >= 60 ? 1 : 30}
                  value={
                    form.cadaSegundos >= 3600 && form.cadaSegundos % 3600 === 0
                      ? form.cadaSegundos / 3600
                      : form.cadaSegundos >= 60 && form.cadaSegundos % 60 === 0
                        ? form.cadaSegundos / 60
                        : form.cadaSegundos
                  }
                  onChange={(e) => {
                    const n = Number(e.target.value) || 0;
                    const unidad =
                      form.cadaSegundos >= 3600 && form.cadaSegundos % 3600 === 0
                        ? 3600
                        : form.cadaSegundos >= 60 && form.cadaSegundos % 60 === 0
                          ? 60
                          : 1;
                    setForm((f) => ({ ...f, cadaSegundos: Math.min(n * unidad, MAX_SEGUNDOS) }));
                  }}
                />
                <select
                  aria-label="Unidad"
                  value={
                    form.cadaSegundos >= 3600 && form.cadaSegundos % 3600 === 0
                      ? 3600
                      : form.cadaSegundos >= 60 && form.cadaSegundos % 60 === 0
                        ? 60
                        : 1
                  }
                  onChange={(e) => {
                    const unidad = Number(e.target.value);
                    // se conserva el numero y se cambia la unidad (2 min -> 2 h)
                    const actual =
                      form.cadaSegundos >= 3600 && form.cadaSegundos % 3600 === 0
                        ? form.cadaSegundos / 3600
                        : form.cadaSegundos >= 60 && form.cadaSegundos % 60 === 0
                          ? form.cadaSegundos / 60
                          : form.cadaSegundos;
                    setForm((f) => ({ ...f, cadaSegundos: Math.max(30, Math.min(actual * unidad, MAX_SEGUNDOS)) }));
                  }}
                >
                  <option value={1}>segundos</option>
                  <option value={60}>minutos</option>
                  <option value={3600}>horas</option>
                </select>
              </span>
            </Campo>
            ) : null}

            <Campo
              id="sub-calif"
              label="Calificación mínima de la dirección"
              ayuda="De 0 a 100. El validador propio califica la dirección (formato 40 + mapa 50 + barrio 10) y por debajo de este número el pedido no se sube. 70 deja pasar placa exacta, o calle encontrada con barrio. 0 = no mirar el mapa. Sin API key de Google no frena."
            >
              <input
                id="sub-calif"
                type="number"
                min={0}
                max={100}
                value={form.minCalificacionDireccion}
                onChange={(e) =>
                  setForm((f) => ({ ...f, minCalificacionDireccion: Math.max(0, Math.min(100, Number(e.target.value) || 0)) }))
                }
              />
            </Campo>

            <Campo
              id="sub-intentos"
              label="Intentos por pedido"
              ayuda="Si un pedido falla (error de Dropi, frenado o sin conversación) esta cantidad de veces, pasa a «requiere-revision» y deja de intentarse. La sesión de Dropi vencida no cuenta."
            >
              <input
                id="sub-intentos"
                type="number"
                min={1}
                max={10}
                value={form.maxIntentos}
                onChange={(e) => setForm((f) => ({ ...f, maxIntentos: Number(e.target.value) }))}
              />
            </Campo>

            <Campo
              id="sub-dias"
              label="Antigüedad máxima del pedido (días)"
              ayuda="Los pedidos con más días que esto no se suben solos: quedan como «pedido antiguo» y, si hay que enviarlos, se suben desde el pedido. 0 = sin límite. Las entregas programadas no cuentan."
            >
              <input
                id="sub-dias"
                type="number"
                min={0}
                max={365}
                value={form.maxDiasPedido}
                onChange={(e) => setForm((f) => ({ ...f, maxDiasPedido: Math.max(0, Math.min(365, Math.floor(Number(e.target.value) || 0))) }))}
              />
            </Campo>

          </div>

          <div className="asignar-fallidos">
            <label className="switch" htmlFor="sub-corregir-dir">
              <input
                id="sub-corregir-dir"
                type="checkbox"
                checked={form.corregirDireccion.activo}
                onChange={(e) => setForm((f) => ({ ...f, corregirDireccion: { ...f.corregirDireccion, activo: e.target.checked } }))}
              />
              <span className="switch-pista" aria-hidden="true" />
              <span className="switch-texto">
                {form.corregirDireccion.activo
                  ? "Si la dirección no sirve, el bot le pide al cliente que la corrija"
                  : "Si la dirección no sirve, queda como dirección inválida"}
              </span>
            </label>
            <p className="campo-ayuda">
              Zunto le escribe al cliente por Lucid Bot, espera, vuelve a leer el chat y, si respondió con una dirección válida
              (o pidió una oficina de Interrapidísimo), corrige el pedido en LucidSales y lo sube. Si no responde a tiempo, queda
              como dirección inválida. En el modo «preparar sin crear» no se escribe a nadie.
            </p>
            {form.corregirDireccion.activo ? (
              <>
                <div className="row gap wrap">
                  <Campo id="sub-corregir-espera" label="Volver a leer el chat a los (minutos)">
                    <input
                      id="sub-corregir-espera"
                      type="number"
                      min={5}
                      max={720}
                      value={form.corregirDireccion.esperarMin}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, corregirDireccion: { ...f.corregirDireccion, esperarMin: Number(e.target.value) || 30 } }))
                      }
                    />
                  </Campo>
                  <Campo id="sub-corregir-plazo" label="Plazo para que responda (horas)">
                    <input
                      id="sub-corregir-plazo"
                      type="number"
                      min={1}
                      max={168}
                      value={form.corregirDireccion.maxHoras}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, corregirDireccion: { ...f.corregirDireccion, maxHoras: Number(e.target.value) || 24 } }))
                      }
                    />
                  </Campo>
                </div>
                <Campo
                  id="sub-corregir-msg"
                  label="Mensaje al cliente"
                  ayuda="Puedes usar {nombre}, {direccion}, {ciudad} y {producto}. Vacío = el mensaje de Zunto."
                >
                  <textarea
                    id="sub-corregir-msg"
                    rows={6}
                    value={form.corregirDireccion.mensaje}
                    placeholder={MENSAJE_CORREGIR_DEFECTO}
                    onChange={(e) => setForm((f) => ({ ...f, corregirDireccion: { ...f.corregirDireccion, mensaje: e.target.value } }))}
                  />
                </Campo>
                <Campo
                  id="sub-corregir-flujo"
                  label="Flujo de Lucid Bot al enviar el mensaje (opcional)"
                  ayuda="ID del flujo que se ejecuta para ese contacto justo después del mensaje, por ejemplo el que apaga el bot de ventas para que no le conteste al cliente mientras corrige la dirección. Vacío = no se ejecuta ninguno."
                >
                  <input
                    id="sub-corregir-flujo"
                    type="text"
                    inputMode="numeric"
                    placeholder="Ej.: 1712345678901"
                    value={form.corregirDireccion.flujoDespues}
                    onChange={(e) =>
                      setForm((f) => ({ ...f, corregirDireccion: { ...f.corregirDireccion, flujoDespues: e.target.value.trim() } }))
                    }
                  />
                </Campo>
              </>
            ) : null}
          </div>

          <div className="asignar-fallidos">
            <label className="switch" htmlFor="sub-asignar">
              <input
                id="sub-asignar"
                type="checkbox"
                checked={form.asignarFallidos.activo}
                onChange={(e) => setForm((f) => ({ ...f, asignarFallidos: { ...f.asignarFallidos, activo: e.target.checked } }))}
              />
              <span className="switch-pista" aria-hidden="true" />
              <span className="switch-texto">
                {form.asignarFallidos.activo
                  ? "Los pedidos que el bot no sube se asignan a un usuario"
                  : "Los pedidos que el bot no sube quedan sin asignar"}
              </span>
            </label>
            <p className="campo-ayuda">
              Se reparten de forma equitativa entre los mismos usuarios del reparto automático (los que tienen menos pedidos
              reciben primero). Un pedido que ya tiene dueño no se cambia. En el modo «preparar sin crear» no se asigna nada.
            </p>
            {form.asignarFallidos.activo ? (
              <>
                <div className="asignar-motivos">
                  {MOTIVOS_ASIGNABLES.map(([m, t]) => (
                    <label key={m} className="chip-check">
                      <input
                        type="checkbox"
                        checked={form.asignarFallidos.motivos.includes(m)}
                        onChange={(e) =>
                          setForm((f) => ({
                            ...f,
                            asignarFallidos: {
                              ...f.asignarFallidos,
                              motivos: e.target.checked
                                ? [...f.asignarFallidos.motivos, m]
                                : f.asignarFallidos.motivos.filter((x) => x !== m),
                            },
                          }))
                        }
                      />
                      <span>{t}</span>
                    </label>
                  ))}
                </div>
                <label className="switch" htmlFor="sub-asignar-turno" style={{ marginTop: 8 }}>
                  <input
                    id="sub-asignar-turno"
                    type="checkbox"
                    checked={form.asignarFallidos.soloEnTurno}
                    onChange={(e) => setForm((f) => ({ ...f, asignarFallidos: { ...f.asignarFallidos, soloEnTurno: e.target.checked } }))}
                  />
                  <span className="switch-pista" aria-hidden="true" />
                  <span className="switch-texto small">
                    {form.asignarFallidos.soloEnTurno
                      ? "Preferir a quien esté en turno (si nadie lo está, entre todos)"
                      : "Entre todos, sin mirar horarios"}
                  </span>
                </label>
              </>
            ) : null}
          </div>

          <Campo
            id="sub-tiendas"
            label="Tiendas que revisa"
            ayuda="Si no marcas ninguna, el backend usa su LUCID_TIENDA (o las del reparto automático)."
          >
            <div className="permisos-grid">
              {(session?.idEmpresa ?? []).map((t) => (
                <label className="check-permiso" key={t} htmlFor={`sub-t-${t}`}>
                  <input
                    id={`sub-t-${t}`}
                    type="checkbox"
                    checked={form.tiendas.includes(String(t))}
                    onChange={() =>
                      setForm((f) => ({
                        ...f,
                        tiendas: f.tiendas.includes(String(t))
                          ? f.tiendas.filter((x) => x !== String(t))
                          : [...f.tiendas, String(t)],
                      }))
                    }
                  />
                  <span>
                    <strong>{etiqueta(t)}</strong>
                  </span>
                </label>
              ))}
            </div>
          </Campo>

          <SheetProductos />

          <Campo
            id="sub-tiendas-dropi"
            label="Tienda en Dropi de cada tienda"
            ayuda="Nombre EXACTO como aparece en el selector «Tienda» del formulario Crear Orden de Dropi. Sin él, los pedidos de esa tienda no se suben (ni automática ni manualmente)."
          >
            <div className="form-grid">
              {(session?.idEmpresa ?? []).map((t) => (
                <div className="field" key={t}>
                  <label htmlFor={`sub-td-${t}`}>{etiqueta(t)}</label>
                  <input
                    id={`sub-td-${t}`}
                    value={form.tiendasDropi[String(t)] ?? ""}
                    onChange={(e) =>
                      setForm((f) => ({
                        ...f,
                        tiendasDropi: { ...f.tiendasDropi, [String(t)]: e.target.value },
                      }))
                    }
                    placeholder="Nombre de la tienda en Dropi"
                  />
                </div>
              ))}
            </div>
          </Campo>

          <Campo
            id="sub-estados"
            label="Estados que considera pendientes"
            ayuda="Por defecto solo «Por confirmar» (0). Si no marcas ninguno, revisa cualquiera."
          >
            <div className="permisos-grid">
              {Object.entries(ESTADOS_PEDIDO).map(([code, label]) => (
                <label className="check-permiso" key={code} htmlFor={`sub-e-${code}`}>
                  <input
                    id={`sub-e-${code}`}
                    type="checkbox"
                    checked={form.estados.includes(Number(code))}
                    onChange={() =>
                      setForm((f) => ({
                        ...f,
                        estados: f.estados.includes(Number(code))
                          ? f.estados.filter((x) => x !== Number(code))
                          : [...f.estados, Number(code)].sort((a, b) => a - b),
                      }))
                    }
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </Campo>

          <Campo label="Entregas programadas" id="sub-prog-dias">
            <p className="campo-ayuda" style={{ marginTop: 0 }}>
              Si el cliente pide una fecha que cae dentro de lo que tarda un envío, se sube ya. Si pide una fecha más
              lejana («lo quiero para el 30»), queda programado (lo detecta la IA o se marca a mano en el pedido), no se
              sube antes de tiempo y la lista de pedidos lo resalta cuando le toca.
            </p>
            <div className="row gap" style={{ flexWrap: "wrap", marginBottom: 0 }}>
              <label className="small">
                Los envíos tardan hasta
                <input
                  id="sub-prog-dias"
                  type="number"
                  min={0}
                  max={30}
                  value={form.programados.diasAntes}
                  onChange={(e) =>
                    setForm((f) => ({ ...f, programados: { ...f.programados, diasAntes: Math.max(0, Math.min(30, Number(e.target.value) || 0)) } }))
                  }
                  style={{ width: 64, margin: "0 6px" }}
                />
                día(s)
              </label>
              <label className="check-linea">
                <input
                  type="checkbox"
                  checked={form.programados.subirSolo}
                  onChange={(e) => setForm((f) => ({ ...f, programados: { ...f.programados, subirSolo: e.target.checked } }))}
                />
                <span>Cuando llegue la fecha, la subida automática lo sube sola</span>
              </label>
            </div>
          </Campo>

          <ReglasEnvio
            valor={form}
            onChange={(v) =>
              setForm((f) => ({
                ...f,
                transportadoras: v.transportadoras,
                envio: v.envio,
                reglasProducto: v.reglasProducto,
                oficinaInter: v.oficinaInter,
                detectarOficinaInter: v.detectarOficinaInter,
              }))
            }
          />

          <p className="muted small">
            {Number(config.procesados ?? 0) > 0
              ? `${config.procesados} pedido(s) tratados en total.`
              : "Todavía no ha tratado ningún pedido."}
          </p>

          <ProductosAgotados />

          <SubidasRepetidas />

          <OrdenesDropi />

          <VolverASubir />

          {ultimos.some((u) => REINTENTABLES.includes(u.accion)) ? (
            <div className="banner warn" style={{ marginTop: 4 }}>
              {[
                ["requiere-revision", "en revisión"],
                ["direccion-invalida", "con dirección inválida"],
                ["envio-caro", "con envío muy caro"],
                ["sin-transportadora", "sin transportadora disponible"],
                ["sin-stock", "con el producto agotado en Dropi"],
              ]
                .map(([a, t]) => [ultimos.filter((u) => u.accion === a).length, t] as const)
                .filter(([n]) => n > 0)
                .map(([n, t]) => `${n} ${t}`)
                .join(", ")}
              : no se volverán a intentar solos. Revisa el motivo (o ajusta el pedido o los topes de
              envío) y cuando esté resuelto pulsa «Reintentar».{" "}
              <button className="btn sm" onClick={() => void reintentarRevision()}>
                Reintentar todos
              </button>
            </div>
          ) : null}

          {ultimos.length > 0 ? (
            <div className="table-wrap" style={{ marginTop: 4 }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Pedido</th>
                    <th>Cliente</th>
                    <th>Chat</th>
                    <th>Resultado</th>
                    <th className="hide-sm">Cuándo</th>
                    <th>Detalle</th>
                    <th>Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {ultimos.map((u) => (
                    <tr key={String(u.id)}>
                      <td>
                        <strong>#{u.id}</strong>
                      </td>
                      <td className="small">
                        {u.cliente?.nombre ? <div>{u.cliente.nombre}</div> : null}
                        {u.cliente?.telefono ? (
                          <a className="muted" href={`tel:${u.cliente.telefono}`}>{u.cliente.telefono}</a>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        {u.cliente?.telefono && inbox(u.cliente.telefono) ? (
                          <a
                            className="btn sm"
                            href={inbox(u.cliente.telefono)!}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Abrir el chat del cliente en Lucid Bot"
                          >
                            Abrir chat
                          </a>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                      <td>
                        <span
                          className={`chip${
                            u.accion === "subido" || u.accion === "preparado"
                              ? " ok"
                              : EN_ALERTA.includes(u.accion)
                                ? " alerta"
                                : ""
                          }`}
                        >
                          {u.accion}
                        </span>
                        {u.asignado?.nombre ? <div className="small">👤 {u.asignado.nombre}</div> : null}
                        {u.intentos && u.accion !== "requiere-revision" && u.accion !== "subido" && u.accion !== "preparado" ? (
                          <div className="muted small">intento {u.intentos} de {form.maxIntentos}</div>
                        ) : null}
                      </td>
                      <td className="hide-sm">
                        {u.ts ? new Date(u.ts).toLocaleString("es-CO") : "—"}
                      </td>
                      <td className="muted small wrap">
                        {u.detalle || "—"}
                        {u.analisis ? <AnalisisPedido analisis={u.analisis} /> : null}
                      </td>
                      <td>
                        <div className="row gap" style={{ marginBottom: 0, flexWrap: "wrap" }}>
                        {u.accion === "resultado-incierto" ? (
                          <button className="btn sm" onClick={() => void reintentarIncierto(String(u.id))}>
                            Verifiqué que no existe
                          </button>
                        ) : u.accion === "posible-duplicado" ? (
                          <button className="btn sm" onClick={() => void aprobarDuplicado(String(u.id))}>
                            Es compra nueva
                          </button>
                        ) : REINTENTABLES.includes(u.accion) ? (
                          <button className="btn sm" onClick={() => void reintentarRevision(String(u.id))}>
                            Reintentar
                          </button>
                        ) : null}
                        {EN_ALERTA.includes(u.accion) ? (
                          <button className="btn sm" title="Ya lo subiste a Dropi tú: sale de revisión y no se reintenta" onClick={() => void yaSubido(String(u.id))}>
                            Ya lo subí a mano
                          </button>
                        ) : u.accion === "resuelto-a-mano" ? null : !["resultado-incierto", "posible-duplicado"].includes(u.accion) && !REINTENTABLES.includes(u.accion) ? "—" : null}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : null}

          <div className="acciones-form">
            <button className="btn primary" onClick={() => void guardar()} disabled={guardando}>
              {guardando ? "Guardando..." : "Guardar configuración"}
            </button>
            <button
              className="btn"
              onClick={() => void probar()}
              disabled={probando}
              title="Ejecuta una vuelta ahora mismo, aunque la subida esté apagada"
            >
              {probando ? "Ejecutando..." : "Probar ahora"}
            </button>
          </div>
          <ErrorBanner error={err} />
        </>
      )}
    </section>
  );
}
