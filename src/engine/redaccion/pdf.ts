import fs from "node:fs"
import path from "node:path"
import PDFDocument from "pdfkit"

import { limpiarMarcasCita } from "./agente"

/**
 * Genera el PDF limpio de la vista previa de una noticia, tal como se lee
 * publicada: sin etiquetas tecnicas (`f1`, `[cite: ...]`), con pastillas de
 * fuente tipo portal (`Medio +1`), foto destacada y bloque de fuentes al pie.
 */

export type FuentePdf = {
  id: string
  medio: string
  titulo: string
  url: string
}

export type DatosPdfNoticia = {
  titular: string
  resumen: string | null
  nicho: string | null
  entrada: { parrafos: string[]; fuentes: string[] }
  secciones: { subtitulo: string; parrafos: string[]; fuentes: string[] }[]
  fuentes: FuentePdf[]
  fuentePrincipal: string | null
  imagenUrl: string | null
  imagenCredito: { medio: string | null; autor: string | null } | null
}

function nombreMedio(f: FuentePdf): string {
  const m = f.medio.trim()
  if (m && !/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(m)) return m
  if (f.url) {
    try {
      return new URL(f.url).hostname.replace(/^www\./, "")
    } catch {
      // sigue al respaldo
    }
  }
  return m || f.titulo.trim() || f.url.trim()
}

export function etiquetaPastillaFuentes(
  ids: string[],
  fuentes: FuentePdf[]
): { texto: string; url: string | null } | null {
  const encontradas = ids
    .map((id) => fuentes.find((f) => f.id === id))
    .filter((f): f is FuentePdf => Boolean(f))
  if (encontradas.length === 0) return null
  const primera = encontradas[0]
  const nombre = nombreMedio(primera)
  if (!nombre) return null
  const extra = encontradas.length > 1 ? ` +${encontradas.length - 1}` : ""
  return {
    texto: `${nombre}${extra}`,
    url: primera.url && /^https?:\/\//i.test(primera.url) ? primera.url : null,
  }
}

async function descargarImagenJpeg(url: string): Promise<{ buffer: Buffer; ancho: number; alto: number } | null> {
  if (!/^https?:\/\//i.test(url)) return null
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 Chrome/130.0 Safari/537.36", Accept: "image/*" },
      signal: AbortSignal.timeout(12_000),
    })
    if (!res.ok) return null
    const bruto = Buffer.from(await res.arrayBuffer())
    const sharp = (await import("sharp")).default
    const { data, info } = await sharp(bruto)
      .rotate()
      // Mismo recorte 16:9 centrado (`aspect-[16/9] object-cover`) que la vista
      // previa en pantalla y el portal: evita franjas blancas en fotos verticales.
      .resize(1280, 720, { fit: "cover", position: "centre" })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 86, mozjpeg: true })
      .toBuffer({ resolveWithObject: true })
    return { buffer: data, ancho: info.width, alto: info.height }
  } catch {
    return null
  }
}

export function slugArchivoPdf(titular: string): string {
  const base = limpiarMarcasCita(titular)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 70)
  return `${base || "noticia"}.pdf`
}

export async function generarPdfNoticia(datos: DatosPdfNoticia): Promise<Buffer> {
  const fontsDir = path.join(process.cwd(), "src", "engine", "render", "fonts")
  const serifRegPath = path.join(fontsDir, "SourceSerif4-400.ttf")
  const serifSemiPath = path.join(fontsDir, "SourceSerif4-600.ttf")
  const serifBoldPath = path.join(fontsDir, "SourceSerif4-700.ttf")
  const sansRegPath = path.join(fontsDir, "SpaceGrotesk-400.ttf")
  const sansSemiPath = path.join(fontsDir, "SpaceGrotesk-600.ttf")

  const imagen = datos.imagenUrl ? await descargarImagenJpeg(datos.imagenUrl) : null

  return await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "LETTER",
      margins: { top: 54, bottom: 54, left: 56, right: 56 },
      info: {
        Title: limpiarMarcasCita(datos.titular || "Vista previa de noticia"),
      },
    })

    const chunks: Buffer[] = []
    doc.on("data", (c: Buffer) => chunks.push(c))
    doc.on("end", () => resolve(Buffer.concat(chunks)))
    doc.on("error", reject)

    // Registrar fuentes locales del proyecto (fallback a estandar si faltara alguna)
    const fSerifReg = fs.existsSync(serifRegPath) ? "SerifReg" : "Times-Roman"
    const fSerifSemi = fs.existsSync(serifSemiPath) ? "SerifSemi" : "Times-Bold"
    const fSerifBold = fs.existsSync(serifBoldPath) ? "SerifBold" : "Times-Bold"
    const fSansReg = fs.existsSync(sansRegPath) ? "SansReg" : "Helvetica"
    const fSansSemi = fs.existsSync(sansSemiPath) ? "SansSemi" : "Helvetica-Bold"

    if (fSerifReg === "SerifReg") doc.registerFont("SerifReg", serifRegPath)
    if (fSerifSemi === "SerifSemi") doc.registerFont("SerifSemi", serifSemiPath)
    if (fSerifBold === "SerifBold") doc.registerFont("SerifBold", serifBoldPath)
    if (fSansReg === "SansReg") doc.registerFont("SansReg", sansRegPath)
    if (fSansSemi === "SansSemi") doc.registerFont("SansSemi", sansSemiPath)

    const margenIzq = doc.page.margins.left
    const anchoUtil = doc.page.width - doc.page.margins.left - doc.page.margins.right
    const limiteInferior = () => doc.page.height - doc.page.margins.bottom

    const asegurarEspacio = (necesario: number) => {
      if (doc.y + necesario > limiteInferior()) doc.addPage()
    }

    const dibujarPastilla = (ids: string[]) => {
      const pastilla = etiquetaPastillaFuentes(ids, datos.fuentes)
      if (!pastilla) return
      asegurarEspacio(26)
      doc.font(fSansReg).fontSize(8.5)
      const textoAncho = doc.widthOfString(pastilla.texto)
      const padX = 8
      const alto = 16
      const ancho = Math.min(anchoUtil, textoAncho + padX * 2)
      const y = doc.y + 1
      doc.save()
      doc.roundedRect(margenIzq, y, ancho, alto, 8).fill("#f1f5f9")
      doc.fillColor("#475569").text(pastilla.texto, margenIzq + padX, y + 3.5, {
        width: ancho - padX * 2,
        lineBreak: false,
        link: pastilla.url ?? undefined,
      })
      doc.restore()
      doc.y = y + alto + 10
    }

    // Nicho / categoria
    if (datos.nicho?.trim()) {
      doc
        .font(fSansSemi)
        .fontSize(8.5)
        .fillColor("#64748b")
        .text(datos.nicho.trim().toUpperCase(), { characterSpacing: 1 })
      doc.moveDown(0.45)
    }

    // Titular
    const titularLimpio = limpiarMarcasCita(datos.titular) || "(Sin titular)"
    doc
      .font(fSerifBold)
      .fontSize(21)
      .fillColor("#0f172a")
      .text(titularLimpio, { lineGap: 3 })
    doc.moveDown(0.6)

    // Resumen (bajada editorial opcional)
    const resumenLimpio = datos.resumen ? limpiarMarcasCita(datos.resumen) : ""
    if (resumenLimpio) {
      doc.font(fSansReg).fontSize(10).fillColor("#475569")
      const altoResumen = doc.heightOfString(resumenLimpio, { width: anchoUtil - 16, lineGap: 3 })
      asegurarEspacio(altoResumen + 16)
      const y0 = doc.y
      doc.save()
      doc.rect(margenIzq, y0 + 2, 2.5, altoResumen + 2).fill("#94a3b8")
      doc.restore()
      doc.text(resumenLimpio, margenIzq + 12, y0, { width: anchoUtil - 16, lineGap: 3 })
      doc.x = margenIzq
      doc.moveDown(0.85)
    }

    // Imagen destacada (16:9 a todo el ancho util, igual que la vista previa)
    if (imagen) {
      const altoImg = Math.round((anchoUtil * 9) / 16)
      asegurarEspacio(altoImg + 28)
      const yImg = doc.y
      doc.save()
      doc.roundedRect(margenIzq, yImg, anchoUtil, altoImg, 6).clip()
      doc.image(imagen.buffer, margenIzq, yImg, { width: anchoUtil, height: altoImg })
      doc.restore()
      doc.y = yImg + altoImg + 5
      if (datos.imagenCredito?.medio?.trim()) {
        const credito = `Foto: ${datos.imagenCredito.medio.trim()}${
          datos.imagenCredito.autor?.trim() ? ` / ${datos.imagenCredito.autor.trim()}` : ""
        }`
        doc.font(fSansReg).fontSize(8.5).fillColor("#64748b").text(credito)
      }
      doc.moveDown(0.9)
    }

    // Entrada
    const parrafosEntrada = datos.entrada.parrafos.map(limpiarMarcasCita).filter(Boolean)
    parrafosEntrada.forEach((p, idx) => {
      doc
        .font(fSerifReg)
        .fontSize(idx === 0 ? 12 : 11)
        .fillColor("#1e293b")
        .text(p, { lineGap: 4.5, align: "left" })
      doc.moveDown(0.55)
    })
    dibujarPastilla(datos.entrada.fuentes)

    // Secciones
    for (const sec of datos.secciones) {
      const sub = limpiarMarcasCita(sec.subtitulo)
      const pars = sec.parrafos.map(limpiarMarcasCita).filter(Boolean)
      if (!sub && pars.length === 0) continue

      asegurarEspacio(75)
      doc.moveDown(0.35)
      if (sub) {
        doc.font(fSerifSemi).fontSize(14.5).fillColor("#0f172a").text(sub, { lineGap: 2.5 })
        doc.moveDown(0.4)
      }
      for (const p of pars) {
        doc.font(fSerifReg).fontSize(11).fillColor("#1e293b").text(p, { lineGap: 4.5, align: "left" })
        doc.moveDown(0.55)
      }
      dibujarPastilla(sec.fuentes)
    }

    // Bloque de fuentes al pie (sin IDs tecnicos f1, f2...)
    const fuentesValidas = datos.fuentes.filter((f) => f.medio.trim() || f.titulo.trim() || f.url.trim())
    if (fuentesValidas.length > 0) {
      asegurarEspacio(64)
      doc.moveDown(0.6)
      const yLinea = doc.y
      doc.save()
      doc.moveTo(margenIzq, yLinea).lineTo(margenIzq + anchoUtil, yLinea).lineWidth(0.75).strokeColor("#e2e8f0").stroke()
      doc.restore()
      doc.y = yLinea + 12

      doc.font(fSansSemi).fontSize(9.5).fillColor("#0f172a").text("Fuentes")
      doc.moveDown(0.35)

      fuentesValidas.forEach((f, idx) => {
        const medio = nombreMedio(f)
        const titulo = f.titulo.trim()
        const urlValida = f.url && /^https?:\/\//i.test(f.url) ? f.url : null
        const etiqueta = titulo && medio && titulo !== medio ? `${medio}: ${titulo}` : medio || titulo || f.url
        const sufijo = f.id === datos.fuentePrincipal ? " (origen de la noticia)" : ""
        asegurarEspacio(18)
        doc
          .font(fSansReg)
          .fontSize(9)
          .fillColor(urlValida ? "#334155" : "#475569")
          .text(`${idx + 1}. ${etiqueta}${sufijo}`, {
            lineGap: 2.5,
            link: urlValida ?? undefined,
            underline: Boolean(urlValida),
          })
      })
    }

    doc.end()
  })
}
