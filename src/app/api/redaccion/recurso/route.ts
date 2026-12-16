import crypto from "node:crypto"
import { NextResponse } from "next/server"

import { firmarSubidaR2, supabaseAdmin } from "@/engine/supabase-admin"
import { cuentaActual } from "@/lib/accounts"

export const runtime = "nodejs"

const BUCKET = "carousels"
const MAX_IMAGEN_BYTES = 12 * 1024 * 1024
const MAX_VIDEO_PROXY_BYTES = 50 * 1024 * 1024

function limpiarClave(v: string): string {
  return v.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 64) || crypto.randomUUID()
}

/**
 * Gestiona la subida y borrado de recursos temporales para redes sociales de
 * noticias manuales (item de portada + fotos/videos adicionales).
 *
 * Todo vive bajo `redaccion-recursos/<accountId>/<clave>/` para que `limpieza.ts`
 * pueda borrarlos automaticamente en cuanto las piezas de redes se publiquen o
 * descarten.
 */
export async function POST(request: Request) {
  try {
    const cuenta = await cuentaActual()
    const ct = request.headers.get("content-type") ?? ""

    // Modo 1: firmar subida directa del navegador a R2 (para videos pesados > 4 MB).
    if (ct.includes("application/json")) {
      const body = (await request.json()) as {
        accion?: string
        clave?: string
        rol?: "inserto" | "recurso"
        tipo?: "imagen" | "video"
        contentType?: string
      }
      if (body.accion !== "firmar") {
        return NextResponse.json({ error: "Acción no válida." }, { status: 400 })
      }
      const clave = limpiarClave(body.clave ?? "")
      const tipo = body.tipo === "video" ? "video" : "imagen"
      const mime = (body.contentType || (tipo === "video" ? "video/mp4" : "image/jpeg")).split(";")[0].trim()
      const ext =
        tipo === "video"
          ? mime.includes("quicktime")
            ? "mov"
            : mime.includes("webm")
              ? "webm"
              : "mp4"
          : mime.includes("png")
            ? "png"
            : mime.includes("webp")
              ? "webp"
              : "jpg"
      const prefijo = body.rol === "inserto" ? "inserto" : tipo === "video" ? "vid" : "img"
      const id = crypto.randomBytes(4).toString("hex")
      const ruta = `redaccion-recursos/${cuenta.id}/${clave}/${prefijo}-${id}.${ext}`
      const firmada = await firmarSubidaR2(ruta, mime)
      return NextResponse.json({ ok: true, clave, ...firmada })
    }

    // Modo 2: subida por formulario (imagenes, inserto o respaldo para videos).
    const form = await request.formData()
    const clave = limpiarClave(String(form.get("clave") ?? ""))
    const rol = String(form.get("rol") ?? "recurso") === "inserto" ? "inserto" : "recurso"
    const archivo = form.get("archivo")
    const urlExterna = String(form.get("url") ?? "").trim()

    if (!(archivo instanceof File) || archivo.size === 0) {
      if (rol === "inserto" && /^https?:\/\//i.test(urlExterna)) {
        const res = await fetch(urlExterna, {
          headers: { "User-Agent": "Mozilla/5.0 Chrome/130.0 Safari/537.36", Accept: "image/*" },
          signal: AbortSignal.timeout(15_000),
        })
        if (!res.ok) return NextResponse.json({ error: "No se pudo descargar el ítem desde esa URL." }, { status: 400 })
        const buf = Buffer.from(await res.arrayBuffer())
        return await subirImagenRecurso(cuenta.id, clave, "inserto", buf, res.headers.get("content-type") ?? "")
      }
      return NextResponse.json({ error: "Selecciona un archivo." }, { status: 400 })
    }

    const mime = (archivo.type || "").toLowerCase()
    const nombre = archivo.name.toLowerCase()
    const esVideo = mime.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(nombre)

    if (esVideo) {
      if (rol === "inserto") {
        return NextResponse.json({ error: "El ítem de portada debe ser una imagen (PNG, JPG o WEBP)." }, { status: 400 })
      }
      if (archivo.size > MAX_VIDEO_PROXY_BYTES) {
        return NextResponse.json({ error: "El video supera el límite de 50 MB." }, { status: 400 })
      }
      const ext = nombre.endsWith(".mov") ? "mov" : nombre.endsWith(".webm") ? "webm" : "mp4"
      const contentType = mime || (ext === "mov" ? "video/quicktime" : ext === "webm" ? "video/webm" : "video/mp4")
      const id = crypto.randomBytes(4).toString("hex")
      const ruta = `redaccion-recursos/${cuenta.id}/${clave}/vid-${id}.${ext}`
      const bytes = Buffer.from(await archivo.arrayBuffer())
      const supabase = supabaseAdmin()
      const { error } = await supabase.storage.from(BUCKET).upload(ruta, bytes, { contentType, upsert: true })
      if (error) return NextResponse.json({ error: `No se pudo subir el video: ${error.message}` }, { status: 500 })
      const publicUrl = `${supabase.storage.from(BUCKET).getPublicUrl(ruta).data.publicUrl}?v=${Date.now().toString(36)}`
      return NextResponse.json({ ok: true, clave, tipo: "video", url: publicUrl, ruta, nombre: archivo.name })
    }

    if (archivo.size > MAX_IMAGEN_BYTES) {
      return NextResponse.json({ error: "La imagen supera el límite de 12 MB." }, { status: 400 })
    }
    const buf = Buffer.from(await archivo.arrayBuffer())
    return await subirImagenRecurso(cuenta.id, clave, rol, buf, mime, archivo.name)
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "No se pudo subir el recurso." }, { status: 500 })
  }
}

async function subirImagenRecurso(
  accountId: string,
  clave: string,
  rol: "inserto" | "recurso",
  bruto: Buffer,
  mime: string,
  nombreOriginal?: string
) {
  const sharp = (await import("sharp")).default
  const img = sharp(bruto)
  const meta = await img.metadata()
  if (!meta.width || !meta.height) {
    return NextResponse.json({ error: "El archivo no es una imagen válida." }, { status: 400 })
  }

  const supabase = supabaseAdmin()
  const id = crypto.randomBytes(4).toString("hex")

  // Para el inserto conservamos PNG si tiene transparencia (logos recortados).
  const conservarPng = rol === "inserto" && Boolean(meta.hasAlpha) && (mime.includes("png") || mime.includes("webp") || meta.format === "png")
  const { data: salida, info } = conservarPng
    ? await img.rotate().resize({ width: 900, height: 900, fit: "inside", withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true })
    : await img
        .rotate()
        .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
        .flatten({ background: "#ffffff" })
        .jpeg({ quality: 88, mozjpeg: true })
        .toBuffer({ resolveWithObject: true })

  const ext = conservarPng ? "png" : "jpg"
  const contentType = conservarPng ? "image/png" : "image/jpeg"
  const ruta = `redaccion-recursos/${accountId}/${clave}/${rol === "inserto" ? `inserto-${id}` : `img-${id}`}.${ext}`
  const { error } = await supabase.storage.from(BUCKET).upload(ruta, salida, { contentType, upsert: true })
  if (error) return NextResponse.json({ error: `No se pudo subir la imagen: ${error.message}` }, { status: 500 })
  const publicUrl = `${supabase.storage.from(BUCKET).getPublicUrl(ruta).data.publicUrl}?v=${Date.now().toString(36)}`
  return NextResponse.json({
    ok: true,
    clave,
    tipo: "imagen",
    url: publicUrl,
    ruta,
    ancho: info.width,
    alto: info.height,
    nombre: nombreOriginal ?? `${rol}.${ext}`,
  })
}

/** Borra un recurso temporal de R2 cuando el usuario lo quita en el editor. */
export async function DELETE(request: Request) {
  try {
    const cuenta = await cuentaActual()
    const body = (await request.json()) as { url?: string }
    const url = (body.url ?? "").split("?")[0]
    const prefijo = `redaccion-recursos/${cuenta.id}/`
    const idx = url.indexOf(prefijo)
    if (idx < 0) return NextResponse.json({ ok: true })
    const ruta = decodeURIComponent(url.slice(idx))
    await supabaseAdmin().storage.from(BUCKET).remove([ruta])
    return NextResponse.json({ ok: true })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : "No se pudo borrar." }, { status: 500 })
  }
}
