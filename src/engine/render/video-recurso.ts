import { execFile } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { promisify } from "node:util"

import { renderOverlayVideo } from "./recursos-manuales"
import { ALTO, ANCHO, type Estilo } from "./theme"

const execFileAsync = promisify(execFile)

/**
 * Convierte un video subido (horizontal 16:9, vertical 9:16 o cuadrado) a un
 * slide MP4 de 1080x1350 (4:5) listo para carrusel de Instagram:
 * - Fondo: el mismo video escalado a cubrir 1080x1350 y difuminado (bordes
 *   laterales en video vertical, bordes superior/inferior en video horizontal).
 * - Centro: el video nitido completo sin recortar.
 * - Encima: overlay PNG con el logo de la marca a un lado y credito opcional.
 *
 * Los archivos temporales se escriben en os.tmpdir() y siempre se borran en
 * `finally` para no dejar basura en disco.
 */
export async function renderRecursoVideo(opciones: {
  videoUrl: string
  logoClaro: string | null
  logoOscuro?: string | null
  credito?: string | null
  estilo: Estilo
  maxSegundos?: number
}): Promise<Buffer> {
  const ffmpegMod = await import("ffmpeg-static")
  const ffmpegPath = ffmpegMod.default
  if (!ffmpegPath) throw new Error("No se encontró el binario de ffmpeg en el servidor.")

  const res = await fetch(opciones.videoUrl, { signal: AbortSignal.timeout(90_000) })
  if (!res.ok) throw new Error(`No se pudo descargar el video del recurso (${res.status}).`)
  const bruto = Buffer.from(await res.arrayBuffer())
  if (bruto.length === 0) throw new Error("El archivo de video está vacío.")

  const overlayPng = await renderOverlayVideo({
    logoClaro: opciones.logoClaro,
    logoOscuro: opciones.logoOscuro,
    credito: opciones.credito,
    estilo: opciones.estilo,
  })

  const dir = await mkdtemp(path.join(os.tmpdir(), "hancel-vid-"))
  try {
    const entradaPath = path.join(dir, "in.mp4")
    const overlayPath = path.join(dir, "overlay.png")
    const salidaPath = path.join(dir, "out.mp4")
    await Promise.all([writeFile(entradaPath, bruto), writeFile(overlayPath, overlayPng)])

    const filterComplex = [
      `[0:v]split=2[bg][fg]`,
      `[bg]scale=${ANCHO}:${ALTO}:force_original_aspect_ratio=increase,crop=${ANCHO}:${ALTO},boxblur=28:5,eq=brightness=-0.07:saturation=0.92[bgblur]`,
      `[fg]scale=${ANCHO}:${ALTO}:force_original_aspect_ratio=decrease[fgfit]`,
      `[bgblur][fgfit]overlay=(W-w)/2:(H-h)/2[base]`,
      `[base][1:v]overlay=0:0,format=yuv420p[out]`,
    ].join(";")

    const duracion = Math.min(60, Math.max(5, opciones.maxSegundos ?? 60))

    await execFileAsync(
      ffmpegPath,
      [
        "-y",
        "-i",
        entradaPath,
        "-i",
        overlayPath,
        "-filter_complex",
        filterComplex,
        "-map",
        "[out]",
        "-map",
        "0:a?",
        "-t",
        String(duracion),
        "-r",
        "30",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "24",
        "-c:a",
        "aac",
        "-b:a",
        "128k",
        "-ar",
        "44100",
        "-movflags",
        "+faststart",
        salidaPath,
      ],
      { timeout: 180_000, maxBuffer: 10 * 1024 * 1024 }
    )

    return await readFile(salidaPath)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined)
  }
}
