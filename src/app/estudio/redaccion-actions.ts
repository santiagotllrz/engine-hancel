"use server"

import crypto from "node:crypto"
import { revalidatePath } from "next/cache"

import { modeloDe } from "@/engine/agents/modelos"
import { promptDe } from "@/engine/agents/prompts"
import { analizarPendientes } from "@/engine/content/analisis"
import { contarPalabras, limpiarMarcasCita, redactarDesdeInsumos, type Redaccion } from "@/engine/redaccion/agente"
import { imagenDeNoticia, renombrarImagenSeo, slugSeoImagen, subirImagenManual, type CreditoImagen, type ImagenNoticia } from "@/engine/redaccion/imagen"
import {
  armarPromptExterno,
  extraerArchivo,
  parsearRespuestaExterna,
  type ArchivoExtraido,
  type FuenteManual,
  type InsumoTexto,
  type ResultadoImportacion,
} from "@/engine/redaccion/insumos"
import { nichoDeNoticia, nichosDeCuenta } from "@/engine/redaccion/nicho"
import { pedirRedaccion } from "@/engine/redaccion/tick"
import type { RecursoRed } from "@/engine/render/recursos-manuales"
import { supabaseAdmin } from "@/engine/supabase-admin"
import { cuentaActual } from "@/lib/accounts"
import { despertarRedaccion } from "@/lib/redaccion-despertar"

/**
 * Las acciones del tablero de redaccion. Analizar es la misma accion del
 * pipeline de redes (el analisis es uno solo); redactar y descartar son de
 * este pipeline y no tocan la noticia en el otro.
 */

export type Resultado = { ok: true; aviso?: string } | { ok: false; error: string }

function refrescar() {
  revalidatePath("/")
}

async function noticiaDeLaCuenta(newsId: string) {
  const cuenta = await cuentaActual()
  const { data } = await supabaseAdmin()
    .from("raw_news")
    .select("id, status")
    .eq("id", newsId)
    .eq("account_id", cuenta.id)
    .maybeSingle()
  return { cuenta, noticia: data as { id: string; status: string } | null }
}

export async function moverEnRedaccion(newsId: string, destino: "analizada" | "redaccion" | "descartado" | "web"): Promise<Resultado> {
  try {
    const { cuenta, noticia } = await noticiaDeLaCuenta(newsId)
    if (!noticia) return { ok: false, error: "Esa noticia no es de esta empresa." }

    if (destino === "analizada") {
      if (noticia.status !== "pending_analysis") return { ok: false, error: "Esta noticia ya pasó por el análisis." }
      const { analizadas, errores } = await analizarPendientes(cuenta.id, 1, [newsId])
      refrescar()
      return analizadas ? { ok: true } : { ok: false, error: errores[0] ?? "El análisis no devolvió nada." }
    }

    if (destino === "redaccion") {
      if (noticia.status === "vetada") return { ok: false, error: "Es un tema vetado: no se redacta." }
      if (noticia.status === "discarded_date") return { ok: false, error: "Es una noticia vieja: no se redacta." }
      if (noticia.status === "pending_analysis") return { ok: false, error: "Primero hay que analizarla." }
      await pedirRedaccion(cuenta.id, newsId)
      await despertarRedaccion(cuenta.slug)
      refrescar()
      return { ok: true, aviso: "En redacción: el agente la escribe en uno o dos minutos." }
    }

    if (destino === "web") return await publicarEnWeb(newsId)

    // Descartar una que ya esta en el portal la retira de alli tambien.
    const { data: previa } = await supabaseAdmin().from("news_redacciones").select("web_version").eq("raw_news_id", newsId).maybeSingle()
    const enPortal = ((previa as { web_version: number } | null)?.web_version ?? 0) > 0
    await supabaseAdmin()
      .from("news_redacciones")
      .upsert(
        {
          account_id: cuenta.id,
          raw_news_id: newsId,
          status: "descartada",
          error: "Descartada a mano.",
          updated_at: new Date().toISOString(),
          ...(enPortal ? { web_status: "pendiente", web_intentos: 0, web_error: null } : {}),
        },
        { onConflict: "raw_news_id" }
      )
    if (enPortal) await despertarRedaccion(cuenta.slug)
    refrescar()
    return { ok: true, aviso: enPortal ? "Descartada; se retira también del portal." : undefined }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export type FuenteVista = {
  id: string
  medio: string | null
  titulo: string | null
  url: string
  fecha: string | null
  tipo: string
  origen: string
  leida: boolean
}

export type RedaccionCompleta = {
  status: string
  redaccion: Redaccion | null
  /** Las fuentes tal como las vio el agente: f1, f2... con su url. */
  citadas: { id: string; medio: string; titulo: string; url: string; fecha: string; tipo: string }[]
  /** Todas las fuentes investigadas de la noticia. */
  investigadas: FuenteVista[]
  imagen: string | null
  imagenAncho: number | null
  imagenAlto: number | null
  /** De donde salio la foto: se publica como "Foto: <medio>". */
  imagenCredito: { medio: string | null; autor: string | null; url_origen: string | null } | null
  /** Item/elemento de portada cargado manualmente (nunca buscado en internet). */
  insertoUrl: string | null
  /** Recursos propios adicionales (imagenes/videos) para slides 2..N en Instagram. */
  recursosRedes: RecursoRed[]
  nichoSlug: string | null
  nichoNombre: string | null
  etiquetas: string[]
  webVersion: number
  esManual: boolean
  error: string | null
  model: string | null
  redactadaAt: string | null
}

/** La redaccion entera, para la ficha: no viaja con el tablero porque pesa. */
export async function redaccionCompleta(newsId: string): Promise<{ ok: true; datos: RedaccionCompleta } | { ok: false; error: string }> {
  try {
    const { cuenta, noticia } = await noticiaDeLaCuenta(newsId)
    if (!noticia) return { ok: false, error: "Esa noticia no es de esta empresa." }
    const supabase = supabaseAdmin()
    const [{ data: r }, { data: f }, { data: raw }] = await Promise.all([
      supabase
        .from("news_redacciones")
        .select("status, payload, fuentes, imagen_url, imagen_ancho, imagen_alto, imagen_credito, inserto_url, recursos_redes, nicho_slug, nicho_nombre, web_version, error, model, redactada_at")
        .eq("raw_news_id", newsId)
        .eq("account_id", cuenta.id)
        .maybeSingle(),
      supabase.from("news_sources").select("id, medio, titulo, url, fecha, tipo, origen, contenido").eq("raw_news_id", newsId).order("created_at"),
      supabase.from("raw_news").select("keywords_matched").eq("id", newsId).maybeSingle(),
    ])
    const fila = r as {
      status: string
      payload: Redaccion | null
      fuentes: RedaccionCompleta["citadas"] | null
      imagen_url: string | null
      imagen_ancho: number | null
      imagen_alto: number | null
      imagen_credito: RedaccionCompleta["imagenCredito"]
      inserto_url: string | null
      recursos_redes: RecursoRed[] | null
      nicho_slug: string | null
      nicho_nombre: string | null
      web_version: number
      error: string | null
      model: string | null
      redactada_at: string | null
    } | null
    const keywords = ((raw as { keywords_matched: string[] | null } | null)?.keywords_matched ?? []).filter(Boolean)
    return {
      ok: true,
      datos: {
        status: fila?.status ?? "sin_redaccion",
        redaccion: fila?.payload ?? null,
        citadas: fila?.fuentes ?? [],
        investigadas: ((f ?? []) as (FuenteVista & { contenido: string | null })[]).map(({ contenido, ...resto }) => ({ ...resto, leida: Boolean(contenido) })),
        imagen: fila?.imagen_url ?? null,
        imagenAncho: fila?.imagen_ancho ?? null,
        imagenAlto: fila?.imagen_alto ?? null,
        imagenCredito: fila?.imagen_credito ?? null,
        insertoUrl: fila?.inserto_url ?? null,
        recursosRedes: Array.isArray(fila?.recursos_redes) ? fila.recursos_redes : [],
        nichoSlug: fila?.nicho_slug ?? null,
        nichoNombre: fila?.nicho_nombre ?? null,
        etiquetas: keywords,
        webVersion: fila?.web_version ?? 0,
        esManual: noticia.status === "manual",
        error: fila?.error ?? null,
        model: fila?.model ?? null,
        redactadaAt: fila?.redactada_at ?? null,
      },
    }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

// --------------------------------------------------------------- el portal

/** Envia (o reenvia) una redactada al portal de noticias. */
export async function publicarEnWeb(newsId: string): Promise<Resultado> {
  try {
    const { cuenta, noticia } = await noticiaDeLaCuenta(newsId)
    if (!noticia) return { ok: false, error: "Esa noticia no es de esta empresa." }
    const { conexionWeb, marcarParaWeb } = await import("@/engine/web/webhook")
    if (!(await conexionWeb(cuenta.id))) return { ok: false, error: "Conecta primero el portal de noticias en Configuración → Conexiones." }
    const { data } = await supabaseAdmin().from("news_redacciones").select("id, status").eq("raw_news_id", newsId).maybeSingle()
    const fila = data as { id: string; status: string } | null
    if (fila?.status !== "redactada") return { ok: false, error: "Solo se envía una noticia ya redactada." }
    await marcarParaWeb(fila.id)
    await despertarRedaccion(cuenta.slug)
    refrescar()
    return { ok: true, aviso: "Enviándola al portal: en unos segundos aparece en En la web." }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** La retira del portal sin descartar la redaccion. */
export async function retirarDeWeb(newsId: string): Promise<Resultado> {
  return moverEnRedaccion(newsId, "descartado")
}

/** El switch de la columna En la web: automatico (por defecto) o a mano. */
export async function guardarEnvioWebAuto(auto: boolean): Promise<Resultado> {
  try {
    const cuenta = await cuentaActual()
    await supabaseAdmin()
      .from("generation_config")
      // Encenderlo rige desde ahora: no vacia de golpe lo ya redactado.
      .update({ web_envio_auto: auto, ...(auto ? { web_auto_desde: new Date().toISOString() } : {}) })
      .eq("account_id", cuenta.id)
    refrescar()
    return { ok: true, aviso: auto ? "Automático: cada noticia redactada sale al portal." : "Manual: arrastra a En la web lo que quieras publicar." }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}


// ------------------------------------------------------- redaccion manual

/** Extrae texto (PDF, DOCX, TXT/MD) o imagen optimizada de un archivo de apoyo. */
export async function extraerArchivoInsumo(
  form: FormData
): Promise<{ ok: true; insumo: ArchivoExtraido } | { ok: false; error: string }> {
  try {
    await cuentaActual()
    const archivo = form.get("archivo")
    if (!(archivo instanceof File) || archivo.size === 0) {
      return { ok: false, error: "Selecciona un archivo." }
    }
    const buffer = Buffer.from(await archivo.arrayBuffer())
    const insumo = await extraerArchivo(archivo.name, archivo.type, buffer)
    return { ok: true, insumo }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Construye el prompt listo para copiar y pegar en otro chat de IA. */
export async function generarPromptExterno(entrada: {
  fuentes: FuenteManual[]
  insumos: InsumoTexto[]
  indicaciones?: string | null
  tieneImagenes?: boolean
}): Promise<{ ok: true; prompt: string } | { ok: false; error: string }> {
  try {
    const cuenta = await cuentaActual()
    const [system, nichos] = await Promise.all([promptDe(cuenta.id, "redaccion"), nichosDeCuenta(cuenta.id)])
    const prompt = armarPromptExterno({
      system,
      nichos,
      fuentes: entrada.fuentes,
      insumos: entrada.insumos,
      indicaciones: entrada.indicaciones,
      tieneImagenes: entrada.tieneImagenes,
    })
    return { ok: true, prompt }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Redacta un borrador con la IA interna a partir de los insumos y fuentes cargadas. */
export async function redactarManualConIA(entrada: {
  indicaciones?: string | null
  insumos: InsumoTexto[]
  imagenes?: string[]
  fuentes: FuenteManual[]
}): Promise<
  | { ok: true; redaccion: Redaccion; nichoSlug: string | null; etiquetas: string[]; model: string }
  | { ok: false; error: string }
> {
  try {
    const cuenta = await cuentaActual()
    const tieneInsumos =
      entrada.insumos.some((i) => i.texto.trim().length > 0) ||
      (entrada.imagenes?.length ?? 0) > 0 ||
      Boolean(entrada.indicaciones?.trim())
    if (!tieneInsumos) {
      return { ok: false, error: "Agrega al menos un texto, archivo o indicación antes de redactar con IA." }
    }
    const [model, system, nichos] = await Promise.all([
      modeloDe(cuenta.id, "redaccion"),
      promptDe(cuenta.id, "redaccion"),
      nichosDeCuenta(cuenta.id),
    ])
    const { redaccion, nichoSlug, etiquetas } = await redactarDesdeInsumos(
      cuenta.id,
      {
        indicaciones: entrada.indicaciones,
        insumos: entrada.insumos,
        imagenes: entrada.imagenes,
        fuentes: entrada.fuentes,
        nichos,
      },
      model,
      system
    )
    let nichoFinal = nichos.find((n) => n.slug === nichoSlug)?.slug ?? null
    if (!nichoFinal && redaccion.status === "ok" && redaccion.titular) {
      const clasificado = await nichoDeNoticia(cuenta.id, {
        titular: redaccion.titular,
        entrada: redaccion.entrada.parrafos.join(" "),
        nichoBusqueda: null,
      })
      nichoFinal = clasificado?.slug ?? null
    }
    return { ok: true, redaccion, nichoSlug: nichoFinal, etiquetas, model }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Valida y normaliza el JSON pegado desde un chat externo de IA. */
export async function importarJsonExterno(
  texto: string
): Promise<{ ok: true; datos: ResultadoImportacion } | { ok: false; error: string }> {
  try {
    const cuenta = await cuentaActual()
    const datos = parsearRespuestaExterna(texto)
    const nichos = await nichosDeCuenta(cuenta.id)
    if (datos.nichoSlug) {
      const buscado = datos.nichoSlug.toLowerCase()
      const match = nichos.find((n) => n.slug.toLowerCase() === buscado || n.nombre.toLowerCase() === buscado)
      datos.nichoSlug = match?.slug ?? null
    }
    return { ok: true, datos }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Sube la imagen destacada (archivo del equipo o URL) a R2 con nombre SEO y devuelve sus metadatos. */
export async function subirImagenRedaccion(
  form: FormData
): Promise<{ ok: true; imagen: ImagenNoticia } | { ok: false; error: string }> {
  try {
    const cuenta = await cuentaActual()
    const titular = String(form.get("titular") ?? "").trim()
    const nicho = String(form.get("nicho") ?? "").trim()
    const clave = slugSeoImagen({ titular, nicho })
    const credito: CreditoImagen = {
      medio: String(form.get("creditoMedio") ?? "").trim() || null,
      autor: String(form.get("creditoAutor") ?? "").trim() || null,
      url_origen: String(form.get("creditoUrlOrigen") ?? "").trim() || null,
    }

    const archivo = form.get("archivo")
    if (archivo instanceof File && archivo.size > 0) {
      if (archivo.size > 10 * 1024 * 1024) return { ok: false, error: "La imagen no puede superar 10 MB." }
      const buffer = Buffer.from(await archivo.arrayBuffer())
      const imagen = await subirImagenManual(cuenta.id, clave, buffer, credito)
      return { ok: true, imagen }
    }

    const url = String(form.get("url") ?? "").trim()
    if (!url || !/^https?:\/\//i.test(url)) {
      return { ok: false, error: "Sube una imagen o pega una URL válida (http:// o https://)." }
    }
    const imagen = await imagenDeNoticia(cuenta.id, clave, [{ url, ...credito }])
    if (!imagen) {
      return { ok: false, error: "No se pudo descargar o procesar la imagen desde esa URL (mínimo 400 px de ancho)." }
    }
    return { ok: true, imagen }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

export type EntradaGuardarManual = {
  newsId?: string | null
  modo: "borrador" | "redactada"
  titular: string
  resumen: string | null
  entradaParrafos: string[]
  entradaFuentes: string[]
  secciones: { subtitulo: string; parrafos: string[]; fuentes: string[] }[]
  fuentes: FuenteManual[]
  fuentePrincipal: string | null
  nichoSlug: string | null
  etiquetas: string[]
  imagen: { url: string; ancho: number | null; alto: number | null; credito: CreditoImagen | null } | null
  insertoUrl?: string | null
  recursosRedes?: RecursoRed[]
  origen?: "manual" | "manual+ia" | "manual+externa"
}

/**
 * Crea o actualiza una noticia en Borrador o Redactada.
 * - En borrador: solo vive en el tablero, no sale al portal ni a redes.
 * - Al pasar a redactada: entra al flujo normal (portal web y luego redes).
 * - Si se edita una noticia ya publicada en la web: sube version + 1 y envia actualizacion.
 */
export async function guardarRedaccionManual(
  entrada: EntradaGuardarManual
): Promise<{ ok: true; newsId: string; aviso: string } | { ok: false; error: string }> {
  try {
    const cuenta = await cuentaActual()
    const supabase = supabaseAdmin()

    const titular = limpiarMarcasCita(entrada.titular)
    const resumen = entrada.resumen ? limpiarMarcasCita(entrada.resumen) || null : null
    const entradaParrafos = entrada.entradaParrafos.map((p) => limpiarMarcasCita(p)).filter(Boolean)
    const secciones = entrada.secciones
      .map((s) => ({
        subtitulo: limpiarMarcasCita(s.subtitulo),
        parrafos: s.parrafos.map((p) => limpiarMarcasCita(p)).filter(Boolean),
        fuentes: s.fuentes.map((f) => f.trim()).filter(Boolean),
      }))
      .filter((s) => s.subtitulo || s.parrafos.length > 0)

    if (entrada.modo === "redactada") {
      if (!titular) return { ok: false, error: "Escribe un titular antes de terminar la noticia." }
      if (entradaParrafos.length === 0 && secciones.every((s) => s.parrafos.length === 0)) {
        return { ok: false, error: "Agrega al menos un párrafo en la entrada o en una sección." }
      }
      if (secciones.some((s) => s.parrafos.length > 0 && !s.subtitulo)) {
        return { ok: false, error: "Cada sección con contenido debe llevar un subtítulo." }
      }
    }

    const fuentesLimpias: FuenteManual[] = entrada.fuentes
      .map((f, idx) => ({
        id: f.id.trim() || `f${idx + 1}`,
        medio: f.medio.trim(),
        titulo: f.titulo.trim(),
        url: f.url.trim(),
        fecha: f.fecha.trim(),
        tipo: f.tipo,
      }))
      .filter((f) => f.medio || f.titulo || f.url)

    const idsValidos = new Set(fuentesLimpias.map((f) => f.id))
    const entradaFuentes = entrada.entradaFuentes.filter((id) => idsValidos.has(id))
    const seccionesLimpias = secciones
      .filter((s) => s.parrafos.length > 0)
      .map((s) => ({
        subtitulo: s.subtitulo,
        parrafos: s.parrafos,
        fuentes: s.fuentes.filter((id) => idsValidos.has(id)),
      }))
    const fuentePrincipal = entrada.fuentePrincipal && idsValidos.has(entrada.fuentePrincipal) ? entrada.fuentePrincipal : fuentesLimpias[0]?.id ?? null
    const fuentesUsadas = [
      ...new Set([
        ...entradaFuentes,
        ...seccionesLimpias.flatMap((s) => s.fuentes),
        ...(fuentePrincipal ? [fuentePrincipal] : []),
      ]),
    ]

    const redaccion: Redaccion = {
      status: "ok",
      titular: titular || "Borrador sin título",
      resumen,
      entrada: { parrafos: entradaParrafos, fuentes: entradaFuentes },
      secciones: seccionesLimpias,
      fuente_principal: fuentePrincipal,
      fuentes_usadas: fuentesUsadas,
      word_count: 0,
      faltantes: [],
    }
    redaccion.word_count = contarPalabras(redaccion)

    const nichos = await nichosDeCuenta(cuenta.id)
    const nicho = nichos.find((n) => n.slug === entrada.nichoSlug) ?? null
    const etiquetas = [...new Set(entrada.etiquetas.map((e) => e.trim()).filter(Boolean))]
    const fuenteObj = fuentesLimpias.find((f) => f.id === fuentePrincipal) ?? fuentesLimpias[0] ?? null
    const ahora = new Date().toISOString()

    // Si la imagen se subio antes de escribir el titular (sin-titulo-... / manual-...),
    // la renombramos en R2 con el slug SEO del titular definitivo.
    const imagenFinal = entrada.imagen
      ? {
          ...entrada.imagen,
          url: await renombrarImagenSeo(cuenta.id, entrada.imagen.url, redaccion.titular, nicho?.nombre ?? null),
        }
      : null

    const insertoUrl = entrada.insertoUrl?.trim() || null
    const recursosRedes: RecursoRed[] = (entrada.recursosRedes ?? [])
      .filter((r) => r && typeof r.url === "string" && r.url.trim().length > 0)
      .slice(0, 9)
      .map((r, i) => ({
        id: r.id?.trim() || `r${i + 1}`,
        tipo: r.tipo === "video" ? "video" : "imagen",
        url: r.url.trim(),
        nombre: r.nombre?.trim() || undefined,
        credito: r.credito?.trim() || null,
        ancho: typeof r.ancho === "number" ? r.ancho : null,
        alto: typeof r.alto === "number" ? r.alto : null,
      }))

    let newsId = entrada.newsId?.trim() || null
    let yaEnWeb = false
    let aviso = ""

    if (!newsId) {
      const { data: nueva, error: errRaw } = await supabase
        .from("raw_news")
        .insert({
          account_id: cuenta.id,
          niche: nicho?.slug ?? "manual",
          tema: nicho?.nombre ?? "Redacción manual",
          title: redaccion.titular,
          link: `manual://${crypto.randomUUID()}`,
          snippet: resumen,
          source: fuenteObj?.medio || "Redacción manual",
          image_url: imagenFinal?.url ?? null,
          status: "manual",
          keywords_matched: etiquetas.length ? etiquetas : null,
          promoted_by_hand: true,
        })
        .select("id")
        .single()
      if (errRaw || !nueva) throw new Error(`No se pudo crear la noticia: ${errRaw?.message ?? "error desconocido"}`)
      newsId = (nueva as { id: string }).id

      const { error: errRed } = await supabase.from("news_redacciones").insert({
        account_id: cuenta.id,
        raw_news_id: newsId,
        status: entrada.modo,
        titular: redaccion.titular,
        payload: redaccion,
        fuentes: fuentesLimpias,
        imagen_url: imagenFinal?.url ?? null,
        imagen_credito: imagenFinal?.credito ?? null,
        imagen_ancho: imagenFinal?.ancho ?? null,
        imagen_alto: imagenFinal?.alto ?? null,
        inserto_url: insertoUrl,
        recursos_redes: recursosRedes.length > 0 ? recursosRedes : null,
        word_count: redaccion.word_count,
        model: entrada.origen ?? "manual",
        error: null,
        promovida_a_mano: true,
        redactada_at: entrada.modo === "redactada" ? ahora : null,
        nicho_slug: nicho?.slug ?? null,
        nicho_nombre: nicho?.nombre ?? null,
        updated_at: ahora,
      })
      if (errRed) {
        await supabase.from("raw_news").delete().eq("id", newsId)
        throw new Error(`No se pudo guardar la redacción: ${errRed.message}`)
      }
      aviso =
        entrada.modo === "borrador"
          ? "Borrador guardado. No se enviará al portal hasta que lo termines."
          : "Noticia terminada y pasada a Redactadas."
    } else {
      const { noticia } = await noticiaDeLaCuenta(newsId)
      if (!noticia) return { ok: false, error: "Esa noticia no es de esta empresa." }

      const { data: previaData } = await supabase
        .from("news_redacciones")
        .select("id, status, version, web_version, model, redactada_at")
        .eq("raw_news_id", newsId)
        .eq("account_id", cuenta.id)
        .maybeSingle()
      const previa = previaData as {
        id: string
        status: string
        version: number
        web_version: number
        model: string | null
        redactada_at: string | null
      } | null

      // Una noticia ya redactada o publicada en el portal no vuelve a borrador.
      const estadoFinal = previa?.status === "redactada" ? "redactada" : entrada.modo
      yaEnWeb = Boolean(previa && previa.web_version > 0)

      if (noticia.status === "manual") {
        await supabase
          .from("raw_news")
          .update({
            niche: nicho?.slug ?? "manual",
            tema: nicho?.nombre ?? "Redacción manual",
            title: redaccion.titular,
            snippet: resumen,
            source: fuenteObj?.medio || "Redacción manual",
            image_url: imagenFinal?.url ?? null,
            keywords_matched: etiquetas.length ? etiquetas : null,
          })
          .eq("id", newsId)
      } else {
        await supabase
          .from("raw_news")
          .update({ keywords_matched: etiquetas.length ? etiquetas : null })
          .eq("id", newsId)
      }

      const modeloEditado =
        previa?.model && noticia.status !== "manual"
          ? previa.model.endsWith("(editada)")
            ? previa.model
            : `${previa.model} (editada)`
          : (entrada.origen ?? previa?.model ?? "manual")

      const camposRedaccion = {
        status: estadoFinal,
        titular: redaccion.titular,
        payload: redaccion,
        fuentes: fuentesLimpias,
        imagen_url: imagenFinal?.url ?? null,
        imagen_credito: imagenFinal?.credito ?? null,
        imagen_ancho: imagenFinal?.ancho ?? null,
        imagen_alto: imagenFinal?.alto ?? null,
        inserto_url: insertoUrl,
        recursos_redes: recursosRedes.length > 0 ? recursosRedes : null,
        word_count: redaccion.word_count,
        model: modeloEditado,
        error: null,
        redactada_at: estadoFinal === "redactada" ? (previa?.redactada_at ?? ahora) : null,
        nicho_slug: nicho?.slug ?? null,
        nicho_nombre: nicho?.nombre ?? null,
        updated_at: ahora,
        ...(estadoFinal === "redactada" && previa && previa.web_version > 0
          ? { version: previa.version + 1, web_status: "pendiente", web_intentos: 0, web_error: null }
          : {}),
      }

      const { error: errUpd } = previa
        ? await supabase.from("news_redacciones").update(camposRedaccion).eq("id", previa.id)
        : await supabase.from("news_redacciones").insert({
            account_id: cuenta.id,
            raw_news_id: newsId,
            promovida_a_mano: true,
            ...camposRedaccion,
          })
      if (errUpd) throw new Error(`No se pudieron guardar los cambios: ${errUpd.message}`)

      aviso =
        estadoFinal === "borrador"
          ? "Borrador actualizado."
          : yaEnWeb
            ? "Cambios guardados. Se enviará la actualización al portal."
            : previa?.status === "borrador"
              ? "Noticia terminada y pasada a Redactadas."
              : "Cambios guardados."
    }

    if (entrada.modo === "redactada" || yaEnWeb) {
      await despertarRedaccion(cuenta.slug)
    }
    refrescar()
    return { ok: true, newsId, aviso }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Elimina definitivamente un borrador manual que nunca salio al portal. */
export async function eliminarBorrador(newsId: string): Promise<Resultado> {
  try {
    const { cuenta, noticia } = await noticiaDeLaCuenta(newsId)
    if (!noticia) return { ok: false, error: "Esa noticia no es de esta empresa." }
    if (noticia.status !== "manual") return { ok: false, error: "Solo se pueden eliminar borradores manuales." }
    const supabase = supabaseAdmin()
    const { data } = await supabase
      .from("news_redacciones")
      .select("status, web_version, inserto_url, recursos_redes")
      .eq("raw_news_id", newsId)
      .eq("account_id", cuenta.id)
      .maybeSingle()
    const fila = data as {
      status: string
      web_version: number
      inserto_url: string | null
      recursos_redes: { url?: string }[] | null
    } | null
    if (fila && (fila.status !== "borrador" || fila.web_version > 0)) {
      return { ok: false, error: "Esta noticia ya salió de borrador y no se puede eliminar." }
    }
    if (fila) {
      const prefijo = `redaccion-recursos/${cuenta.id}/`
      const urls = [fila.inserto_url, ...(fila.recursos_redes ?? []).map((r) => r?.url)].filter(
        (u): u is string => typeof u === "string" && u.includes(prefijo)
      )
      const rutas = [...new Set(urls.map((u) => decodeURIComponent(u.split("?")[0].slice(u.split("?")[0].indexOf(prefijo)))))]
      if (rutas.length) {
        await supabase.storage.from("carousels").remove(rutas).catch(() => undefined)
      }
    }
    const { error } = await supabase.from("raw_news").delete().eq("id", newsId).eq("account_id", cuenta.id)
    if (error) throw new Error(error.message)
    refrescar()
    return { ok: true, aviso: "Borrador eliminado." }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}
