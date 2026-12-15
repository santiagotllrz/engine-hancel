import crypto from "node:crypto"

import { supabaseAdmin } from "../supabase-admin"

const BUCKET = "carousels"

/** Palabras vacias en espanol que no aportan valor SEO en el nombre del archivo. */
const STOPWORDS_ES = new Set([
  "a", "al", "ante", "bajo", "como", "con", "contra", "de", "del", "desde", "e", "el", "ella", "ellas", "ellos",
  "en", "entre", "era", "es", "esa", "esas", "ese", "esos", "esta", "estas", "este", "estos", "fue", "fueron",
  "ha", "hacia", "han", "hasta", "la", "las", "le", "les", "lo", "los", "mas", "o", "para", "pero", "por",
  "que", "se", "segun", "sin", "sobre", "son", "su", "sus", "tambien", "tras", "u", "un", "una", "unas", "unos", "y",
])

/**
 * Construye un nombre de archivo SEO limpio a partir del titular de la noticia
 * (sin IA): sin tildes, minusculas, palabras clave separadas por guiones y un
 * sufijo corto unico para no pisar otra imagen en R2.
 *
 * Si aun no hay titular, marca el archivo con prefijo `sin-titulo-` para poder
 * renombrarlo automaticamente al guardar la noticia con su titular definitivo.
 */
export function slugSeoImagen(opciones: { titular?: string | null; nicho?: string | null }): string {
  const sufijo = crypto.randomBytes(3).toString("hex")
  const limpiar = (texto: string, filtrarStopwords: boolean): string => {
    const tokens = texto
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim()
      .split(/\s+/)
      .filter(Boolean)

    const filtrados = filtrarStopwords ? tokens.filter((t) => t.length > 1 && !STOPWORDS_ES.has(t)) : tokens
    const lista = filtrados.length > 0 ? filtrados : tokens

    let salida = ""
    for (const palabra of lista) {
      const siguiente = salida ? `${salida}-${palabra}` : palabra
      if (siguiente.length > 64) break
      salida = siguiente
    }
    return salida
  }

  const titular = (opciones.titular ?? "").trim()
  const esGenerico = !titular || /^borrador sin t[ií]tulo$/i.test(titular)
  if (!esGenerico) {
    const base = limpiar(titular, true)
    if (base) return `${base}-${sufijo}`
  }

  const nicho = (opciones.nicho ?? "").trim()
  const baseNicho = nicho ? limpiar(nicho, false) : ""
  return baseNicho ? `sin-titulo-${baseNicho}-${sufijo}` : `sin-titulo-${sufijo}`
}

/** De donde salio la foto: se publica como "Foto: <medio>". */
export type CreditoImagen = { medio: string | null; autor: string | null; url_origen: string | null }

export type CandidataImagen = { url: string | null | undefined } & CreditoImagen

export type ImagenNoticia = { url: string; ancho: number | null; alto: number | null; credito: CreditoImagen }

/**
 * La imagen de la noticia redactada. Es proceso, no IA: la imagen principal del
 * articulo original (og:image), y si no se deja bajar, la miniatura que trajo
 * la extraccion o la de alguna de las fuentes. Cada candidata trae su credito:
 * la foto se publica con el medio del que salio.
 *
 * Se copia a nuestro storage en JPEG: el enlace del medio puede caducar o
 * bloquear que se muestre desde otro sitio, y la noticia redactada no puede
 * quedarse sin foto por eso.
 */
export async function imagenDeNoticia(accountId: string, newsId: string, candidatas: CandidataImagen[]): Promise<ImagenNoticia | null> {
  const sharp = (await import("sharp")).default
  const supabase = supabaseAdmin()
  const vistas = new Set<string>()
  for (const c of candidatas) {
    const url = c.url
    if (!url || vistas.has(url) || !/^https?:\/\//.test(url)) continue
    vistas.add(url)
    const credito: CreditoImagen = { medio: c.medio, autor: c.autor, url_origen: c.url_origen }
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/130.0 Safari/537.36", Accept: "image/*" },
        signal: AbortSignal.timeout(20_000),
      })
      if (!res.ok) continue
      const bruto = Buffer.from(await res.arrayBuffer())
      if (bruto.length < 8_000) continue
      const img = sharp(bruto)
      const info = await img.metadata()
      // Una miniatura o un icono no sirven de foto de la noticia.
      if (!info.width || info.width < 400) continue
      const { data: jpg, info: salida } = await img
        .rotate()
        .resize({ width: 1600, withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        // mozjpeg a 82: un 24% menos de peso que el JPEG normal a 86, sin perdida visible
        // y sigue siendo JPEG (lo lee cualquier navegador, vista previa o herramienta).
        .jpeg({ quality: 82, mozjpeg: true })
        .toBuffer({ resolveWithObject: true })
      const ruta = `redaccion/${accountId}/${newsId}.jpg`
      const { error } = await supabase.storage.from(BUCKET).upload(ruta, jpg, { contentType: "image/jpeg", upsert: true })
      if (error) return { url, ancho: info.width ?? null, alto: info.height ?? null, credito }
      return {
        url: `${supabase.storage.from(BUCKET).getPublicUrl(ruta).data.publicUrl}?v=${Date.now().toString(36)}`,
        ancho: salida.width,
        alto: salida.height,
        credito,
      }
    } catch {
      continue
    }
  }
  return null
}

/**
 * Procesa una imagen subida a mano (archivo del equipo) con las mismas reglas
 * que `imagenDeNoticia` (JPEG mozjpeg 82, maximo 1600 px) y la guarda en R2.
 */
export async function subirImagenManual(
  accountId: string,
  newsId: string,
  bruto: Buffer,
  credito: CreditoImagen
): Promise<ImagenNoticia> {
  const sharp = (await import("sharp")).default
  const img = sharp(bruto)
  const info = await img.metadata()
  if (!info.width || !info.height) {
    throw new Error("El archivo no es una imagen válida.")
  }
  if (info.width < 300) {
    throw new Error("La imagen es demasiado pequeña (mínimo 300 px de ancho).")
  }
  const { data: jpg, info: salida } = await img
    .rotate()
    .resize({ width: 1600, withoutEnlargement: true })
    .flatten({ background: "#ffffff" })
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer({ resolveWithObject: true })

  const supabase = supabaseAdmin()
  const ruta = `redaccion/${accountId}/${newsId}.jpg`
  const { error } = await supabase.storage.from(BUCKET).upload(ruta, jpg, { contentType: "image/jpeg", upsert: true })
  if (error) throw new Error(`No se pudo subir la imagen: ${error.message}`)
  return {
    url: `${supabase.storage.from(BUCKET).getPublicUrl(ruta).data.publicUrl}?v=${Date.now().toString(36)}`,
    ancho: salida.width,
    alto: salida.height,
    credito,
  }
}

/**
 * Si una imagen manual se subio antes de escribir el titular (con nombre
 * temporal `sin-titulo-...` o `manual-...`), la copia en R2 bajo el slug SEO
 * del titular definitivo y elimina el objeto temporal.
 */
export async function renombrarImagenSeo(
  accountId: string,
  imagenUrl: string,
  titular: string,
  nicho?: string | null
): Promise<string> {
  const titularLimpio = titular.trim()
  if (!titularLimpio || /^borrador sin t[ií]tulo$/i.test(titularLimpio)) return imagenUrl

  const prefijo = `redaccion/${accountId}/`
  const sinQuery = imagenUrl.split("?")[0]
  const idx = sinQuery.indexOf(prefijo)
  if (idx < 0) return imagenUrl

  const rutaVieja = decodeURIComponent(sinQuery.slice(idx))
  const nombreViejo = rutaVieja.slice(prefijo.length)
  if (!/^(sin-titulo-|manual-)/i.test(nombreViejo)) return imagenUrl

  try {
    const res = await fetch(imagenUrl, { signal: AbortSignal.timeout(15_000) })
    if (!res.ok) return imagenUrl
    const bytes = Buffer.from(await res.arrayBuffer())
    if (bytes.length === 0) return imagenUrl

    const nuevaClave = slugSeoImagen({ titular: titularLimpio, nicho })
    const rutaNueva = `${prefijo}${nuevaClave}.jpg`
    const supabase = supabaseAdmin()
    const { error } = await supabase.storage.from(BUCKET).upload(rutaNueva, bytes, { contentType: "image/jpeg", upsert: true })
    if (error) return imagenUrl

    await supabase.storage.from(BUCKET).remove([rutaVieja]).catch(() => undefined)
    return `${supabase.storage.from(BUCKET).getPublicUrl(rutaNueva).data.publicUrl}?v=${Date.now().toString(36)}`
  } catch {
    return imagenUrl
  }
}
