import JSZip from "jszip"

import { parsearJSONDeClaude } from "../claude/messages"
import { normalizarRedaccion, type Redaccion } from "./agente"
import type { Nicho } from "./nicho"

/**
 * Insumos y prompt externo para la redaccion manual de noticias.
 *
 * Separa dos cosas:
 * - Insumos (material de apoyo): textos pegados, PDFs, Word, TXT/MD o imagenes
 *   que sirven de contexto para redactar. No se publican como fuentes.
 * - Fuentes oficiales (f1, f2...): las que el usuario carga manualmente para
 *   atribucion y publicacion en el portal.
 */

export type TipoFuenteManual = "primaria" | "parte_interesada" | "medio"

export type FuenteManual = {
  id: string
  medio: string
  titulo: string
  url: string
  fecha: string
  tipo: TipoFuenteManual
}

export type InsumoTexto = {
  nombre: string
  texto: string
}

export type ArchivoExtraido =
  | { tipo: "texto"; nombre: string; texto: string; paginas?: number }
  | { tipo: "imagen"; nombre: string; dataUri: string }

export type ResultadoImportacion = {
  redaccion: Redaccion
  nichoSlug: string | null
  etiquetas: string[]
  fuentesSugeridas: FuenteManual[]
}

const MAX_TEXTO_ARCHIVO = 45_000
const MAX_BYTES_ARCHIVO = 10 * 1024 * 1024

function decodificarXml(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
}

async function extraerDocx(buffer: Buffer): Promise<string> {
  const zip = await JSZip.loadAsync(buffer)
  const doc = zip.file("word/document.xml")
  if (!doc) throw new Error("El archivo .docx no contiene un documento válido.")
  const xml = await doc.async("string")
  return decodificarXml(
    xml
      .replace(/<w:tab\b[^>]*\/>/g, " ")
      .replace(/<w:br\b[^>]*\/>/g, "\n")
      .replace(/<\/w:p>/g, "\n")
      .replace(/<\/w:tr>/g, "\n")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

async function extraerPdf(buffer: Buffer): Promise<{ texto: string; paginas: number }> {
  const { extractText } = await import("unpdf")
  const { text, totalPages } = await extractText(new Uint8Array(buffer), { mergePages: true })
  const limpio = (Array.isArray(text) ? text.join("\n\n") : text).replace(/\n{3,}/g, "\n\n").trim()
  return { texto: limpio, paginas: totalPages }
}

/**
 * Extrae el contenido util de un archivo de apoyo subido por el usuario.
 * Soporta .pdf, .docx, .txt, .md, .csv e imagenes (.png, .jpg, .webp).
 */
export async function extraerArchivo(nombre: string, mimeType: string, buffer: Buffer): Promise<ArchivoExtraido> {
  if (buffer.length === 0) throw new Error("El archivo está vacío.")
  if (buffer.length > MAX_BYTES_ARCHIVO) throw new Error("El archivo supera el límite de 10 MB.")

  const lower = nombre.toLowerCase()
  const mime = (mimeType || "").toLowerCase()

  if (mime.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(lower)) {
    const sharp = (await import("sharp")).default
    const jpg = await sharp(buffer)
      .rotate()
      .resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#ffffff" })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer()
    return {
      tipo: "imagen",
      nombre,
      dataUri: `data:image/jpeg;base64,${jpg.toString("base64")}`,
    }
  }

  if (lower.endsWith(".pdf") || mime === "application/pdf") {
    const { texto, paginas } = await extraerPdf(buffer)
    if (!texto) throw new Error("No se pudo leer texto del PDF (puede ser un documento escaneado como imagen).")
    return { tipo: "texto", nombre, texto: texto.slice(0, MAX_TEXTO_ARCHIVO), paginas }
  }

  if (
    lower.endsWith(".docx") ||
    mime === "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  ) {
    const texto = await extraerDocx(buffer)
    if (!texto) throw new Error("El documento Word no tiene texto legible.")
    return { tipo: "texto", nombre, texto: texto.slice(0, MAX_TEXTO_ARCHIVO) }
  }

  if (
    mime.startsWith("text/") ||
    /\.(txt|md|markdown|csv|json)$/i.test(lower)
  ) {
    const texto = buffer.toString("utf-8").trim()
    if (!texto) throw new Error("El archivo de texto está vacío.")
    return { tipo: "texto", nombre, texto: texto.slice(0, MAX_TEXTO_ARCHIVO) }
  }

  throw new Error("Formato no soportado. Usa PDF, Word (.docx), texto (.txt, .md) o imágenes (PNG, JPG, WEBP).")
}

/**
 * Construye un prompt autocontenido para pegar en cualquier chat externo de IA
 * (ChatGPT, Claude web, Gemini, etc.) cuando se redacta fuera del motor o sin
 * creditos de API. Respeta las reglas editoriales configuradas en la cuenta.
 */
export function armarPromptExterno(opciones: {
  system: string
  nichos: (Nicho & { descripcion?: string | null })[]
  fuentes: FuenteManual[]
  insumos: InsumoTexto[]
  indicaciones?: string | null
  tieneImagenes?: boolean
}): string {
  const partes: string[] = []

  partes.push(opciones.system.trim())

  partes.push(`---
MODO REDACCIÓN MANUAL (CHAT EXTERNO)
Vas a redactar la noticia a partir del material de apoyo y las fuentes que te entrego abajo (y/o los archivos o enlaces que adjunte en este mismo mensaje).
- Usa únicamente datos, cifras, fechas y citas verificables del material entregado. No inventes información.
- Ten en cuenta las fuentes: atribuye cada dato, cifra y cita dentro del texto y señala qué fuentes respaldan la entrada y cada sección.
- NUNCA insertes marcas de cita automáticas ni corchetes como [cite: 1], [cite: 1, 3], [1] o similares dentro de los párrafos, titular, resumen o subtítulos. Las referencias van únicamente en los arreglos "fuentes" de cada bloque.
- Si ya te entrego fuentes numeradas (f1, f2…), usa esos mismos IDs. Si no te entrego lista de fuentes o identificas otras fuentes en los archivos/enlaces que te comparto, devuélvelas también en el campo "fuentes" del JSON con IDs f1, f2… (con medio, título, url si existe, fecha y tipo: "primaria" | "parte_interesada" | "medio").
- Responde EXCLUSIVAMENTE con un bloque de código JSON válido (\`\`\`json ... \`\`\`), sin texto antes ni después, usando exactamente esta estructura:

\`\`\`json
{
  "status": "ok",
  "nicho_slug": "<uno de los slugs válidos de la lista de nichos, o null>",
  "etiquetas": ["<etiqueta 1>", "<etiqueta 2>"],
  "titular": "<oración completa, máximo 20 palabras>",
  "resumen": "<una o dos oraciones completas, máximo 200 caracteres, sin puntos suspensivos>",
  "entrada": {
    "parrafos": ["<párrafo 1>", "<párrafo 2>"],
    "fuentes": ["f1"]
  },
  "secciones": [
    {
      "subtitulo": "<subtítulo concreto y propio de esta noticia>",
      "parrafos": ["<párrafo 1>"],
      "fuentes": ["f1"]
    }
  ],
  "fuentes": [
    {
      "id": "f1",
      "medio": "<nombre del medio o entidad>",
      "titulo": "<título del documento o artículo>",
      "url": "<url si existe, o cadena vacía>",
      "fecha": "<YYYY-MM-DD si se conoce, o cadena vacía>",
      "tipo": "primaria | parte_interesada | medio"
    }
  ],
  "fuente_principal": "f1",
  "fuentes_usadas": ["f1"],
  "word_count": 300,
  "faltantes": []
}
\`\`\``)

  if (opciones.nichos.length > 0) {
    partes.push(
      `NICHOS DISPONIBLES (elige el "nicho_slug" exacto que mejor corresponda):\n` +
        opciones.nichos
          .map((n) => `- ${n.slug}: ${n.nombre}${n.descripcion ? ` (${n.descripcion})` : ""}`)
          .join("\n")
    )
  }

  if (opciones.indicaciones?.trim()) {
    partes.push(`INDICACIONES ADICIONALES DEL EDITOR:\n${opciones.indicaciones.trim()}`)
  }

  if (opciones.fuentes.length > 0) {
    partes.push(
      `FUENTES REGISTRADAS (usa estos IDs para atribuir cada bloque):\n` +
        JSON.stringify(opciones.fuentes, null, 2)
    )
  } else {
    partes.push(
      `FUENTES REGISTRADAS:\n(Ninguna precargada todavía. Si en el material o archivos aparecen fuentes/medios/documentos con nombre o URL, inclúyelos en el arreglo "fuentes" del JSON con ids f1, f2…)`
    )
  }

  if (opciones.insumos.length > 0) {
    const bloqueInsumos = opciones.insumos
      .map((ins, idx) => `### Insumo ${idx + 1}: ${ins.nombre}\n${ins.texto.trim()}`)
      .join("\n\n")
    partes.push(`MATERIAL DE APOYO:\n${bloqueInsumos}`)
    if (opciones.tieneImagenes) {
      partes.push(
        `[NOTA: Recuerda adjuntar también en el chat externo las imágenes que cargaste como apoyo, ya que el portapapeles solo copia texto.]`
      )
    }
  } else {
    partes.push(`MATERIAL DE APOYO:\nMaterial adjunto.`)
  }

  partes.push(`TEXTOS ADICIONALES (opcional):\n`)

  return partes.join("\n\n")
}

function normalizarTipoFuente(v: unknown): TipoFuenteManual {
  if (v === "primaria" || v === "parte_interesada" || v === "medio") return v
  return "medio"
}

/**
 * Parsea el JSON devuelto por un chat externo (o por IA interna) y devuelve la
 * redaccion normalizada junto con el nicho, etiquetas y fuentes sugeridas.
 */
export function parsearRespuestaExterna(texto: string): ResultadoImportacion {
  if (!texto.trim()) {
    throw new Error("Pega la respuesta JSON generada por el otro chat de IA.")
  }
  const bruto = parsearJSONDeClaude(texto)
  if (!bruto || typeof bruto !== "object" || Array.isArray(bruto)) {
    throw new Error("El JSON debe ser un objeto con titular, entrada y secciones.")
  }
  const o = bruto as Record<string, unknown>
  const redaccion = normalizarRedaccion(o)

  if (redaccion.status === "ok" && !redaccion.titular && redaccion.entrada.parrafos.length === 0 && redaccion.secciones.length === 0) {
    throw new Error("No se encontraron titular, entrada ni secciones en el JSON pegado.")
  }

  const nichoSlug =
    typeof o.nicho_slug === "string" && o.nicho_slug.trim()
      ? o.nicho_slug.trim()
      : typeof o.nicho === "string" && o.nicho.trim()
        ? o.nicho.trim()
        : null

  const etiquetas = Array.isArray(o.etiquetas)
    ? o.etiquetas.filter((x): x is string => typeof x === "string" && x.trim().length > 0).map((x) => x.trim())
    : []

  const fuentesSugeridas: FuenteManual[] = Array.isArray(o.fuentes)
    ? (o.fuentes as Record<string, unknown>[])
        .filter((f) => f && typeof f === "object")
        .map((f, idx) => ({
          id: typeof f.id === "string" && f.id.trim() ? f.id.trim() : `f${idx + 1}`,
          medio: typeof f.medio === "string" ? f.medio.trim() : "",
          titulo: typeof f.titulo === "string" ? f.titulo.trim() : "",
          url: typeof f.url === "string" ? f.url.trim() : "",
          fecha: typeof f.fecha === "string" ? f.fecha.trim() : "",
          tipo: normalizarTipoFuente(f.tipo),
        }))
        .filter((f) => f.medio || f.titulo || f.url)
    : []

  return { redaccion, nichoSlug, etiquetas, fuentesSugeridas }
}
