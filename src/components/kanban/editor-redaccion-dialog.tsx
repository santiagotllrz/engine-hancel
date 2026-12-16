"use client"

import * as React from "react"
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ClipboardPasteIcon,
  CopyIcon,
  DownloadIcon,
  FileTextIcon,
  ImageIcon,
  Loader2Icon,
  PlusIcon,
  SaveIcon,
  SendIcon,
  SparklesIcon,
  StarIcon,
  Trash2Icon,
  UploadIcon,
  VideoIcon,
  XIcon,
} from "lucide-react"

import {
  eliminarBorrador,
  extraerArchivoInsumo,
  generarPromptExterno,
  guardarRedaccionManual,
  importarJsonExterno,
  redactarManualConIA,
  subirImagenRedaccion,
} from "@/app/estudio/redaccion-actions"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import type { CreditoImagen } from "@/engine/redaccion/imagen"
import type { FuenteManual, InsumoTexto, TipoFuenteManual } from "@/engine/redaccion/insumos"
import type { Nicho } from "@/engine/redaccion/nicho"
import type { RecursoRed } from "@/engine/render/recursos-manuales"

export type DatosInicialesEditor = {
  newsId: string
  status: string
  webVersion: number
  esManual: boolean
  titular: string
  resumen: string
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
}

type SeccionEdit = { subtitulo: string; parrafos: string[]; fuentes: string[] }
type InsumoImagen = { nombre: string; dataUri: string }

const PANEL = "min-h-0 flex-1 overflow-y-auto pr-1"

const SECCION_VACIA = (): SeccionEdit => ({ subtitulo: "", parrafos: [""], fuentes: [] })

function contarPalabrasTexto(entrada: string[], secciones: SeccionEdit[]): number {
  const cuerpo = [...entrada, ...secciones.flatMap((s) => s.parrafos)].join(" ").trim()
  if (!cuerpo) return 0
  return cuerpo.split(/\s+/).filter(Boolean).length
}

function contarPalabrasFrase(s: string): number {
  const t = s.trim()
  return t ? t.split(/\s+/).filter(Boolean).length : 0
}

function limpiarCitasVista(texto: string): string {
  return texto
    .replace(/<\/?cite[^>]*>/gi, "")
    .replace(/\[cite(?:_start|_end)?(?::[^\]]*)?\]/gi, "")
    .replace(/【[^】]*†[^】]*】/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,;:!?»)])/g, "$1")
    .trim()
}

function nombreMedioFuente(f: FuenteManual): string {
  const m = f.medio.trim()
  if (m && !/^(www\.)?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(m)) return m
  if (f.url) {
    try {
      return new URL(f.url).hostname.replace(/^www\./, "")
    } catch {
      // respaldo
    }
  }
  return m || f.titulo.trim() || f.url.trim()
}

function siguienteIdFuente(fuentes: FuenteManual[]): string {
  const usados = new Set(fuentes.map((f) => f.id))
  for (let i = 1; i < 100; i++) {
    const id = `f${i}`
    if (!usados.has(id)) return id
  }
  return `f${fuentes.length + 1}`
}

export function EditorRedaccionDialog({
  abierta,
  onOpenChange,
  nichos,
  inicial,
  onGuardado,
  onEliminado,
}: {
  abierta: boolean
  onOpenChange: (v: boolean) => void
  nichos: Nicho[]
  inicial: DatosInicialesEditor | null
  onGuardado?: (aviso: string) => void
  onEliminado?: (aviso: string) => void
}) {
  return (
    <Dialog open={abierta} onOpenChange={onOpenChange}>
      {abierta ? (
        <EditorFormulario
          key={inicial ? `${inicial.newsId}:${inicial.status}:${inicial.webVersion}` : "nueva"}
          nichos={nichos}
          inicial={inicial}
          onClose={() => onOpenChange(false)}
          onGuardado={onGuardado}
          onEliminado={onEliminado}
        />
      ) : null}
    </Dialog>
  )
}

function EditorFormulario({
  nichos,
  inicial,
  onClose,
  onGuardado,
  onEliminado,
}: {
  nichos: Nicho[]
  inicial: DatosInicialesEditor | null
  onClose: () => void
  onGuardado?: (aviso: string) => void
  onEliminado?: (aviso: string) => void
}) {
  const esEdicion = Boolean(inicial)
  const yaRedactada = inicial?.status === "redactada"
  const yaEnWeb = (inicial?.webVersion ?? 0) > 0
  const puedeEliminar = Boolean(inicial && inicial.esManual && inicial.status === "borrador" && !yaEnWeb)

  const [tab, setTab] = React.useState<"editor" | "asistente" | "vista">("editor")
  const [aviso, setAviso] = React.useState<{ tipo: "ok" | "error"; texto: string } | null>(null)
  const [origen, setOrigen] = React.useState<"manual" | "manual+ia" | "manual+externa">("manual")

  // Campos de la noticia (inicializados directo desde `inicial`, sin useEffect)
  const [newsId] = React.useState<string | null>(inicial?.newsId ?? null)
  const [nichoSlug, setNichoSlug] = React.useState<string>(inicial ? (inicial.nichoSlug ?? "") : (nichos[0]?.slug ?? ""))
  const [etiquetasTexto, setEtiquetasTexto] = React.useState(inicial ? inicial.etiquetas.join(", ") : "")
  const [titular, setTitular] = React.useState(inicial?.titular ?? "")
  const [resumen, setResumen] = React.useState(inicial?.resumen ?? "")
  const [entradaParrafos, setEntradaParrafos] = React.useState<string[]>(
    inicial && inicial.entradaParrafos.length > 0 ? inicial.entradaParrafos : ["", ""]
  )
  const [entradaFuentes, setEntradaFuentes] = React.useState<string[]>(inicial?.entradaFuentes ?? [])
  const [secciones, setSecciones] = React.useState<SeccionEdit[]>(
    inicial
      ? inicial.secciones.length > 0
        ? inicial.secciones
        : [SECCION_VACIA()]
      : [SECCION_VACIA(), SECCION_VACIA()]
  )
  const [fuentes, setFuentes] = React.useState<FuenteManual[]>(inicial?.fuentes ?? [])
  const [fuentePrincipal, setFuentePrincipal] = React.useState<string | null>(inicial?.fuentePrincipal ?? null)

  // Imagen destacada
  const [imagen, setImagen] = React.useState<{ url: string; ancho: number | null; alto: number | null } | null>(
    inicial?.imagen ? { url: inicial.imagen.url, ancho: inicial.imagen.ancho, alto: inicial.imagen.alto } : null
  )
  const [imgCreditoMedio, setImgCreditoMedio] = React.useState(inicial?.imagen?.credito?.medio ?? "")
  const [imgCreditoAutor, setImgCreditoAutor] = React.useState(inicial?.imagen?.credito?.autor ?? "")
  const [imgCreditoUrl, setImgCreditoUrl] = React.useState(inicial?.imagen?.credito?.url_origen ?? "")
  const [imgUrlEntrada, setImgUrlEntrada] = React.useState("")
  const [subiendoImg, setSubiendoImg] = React.useState(false)

  // Recursos propios para redes (item de portada + fotos/videos para slides 2..N en Instagram)
  const [claveRecursos] = React.useState<string>(() => inicial?.newsId ?? `draft-${Math.random().toString(36).slice(2, 10)}`)
  const [insertoUrl, setInsertoUrl] = React.useState<string | null>(inicial?.insertoUrl ?? null)
  const [insertoUrlEntrada, setInsertoUrlEntrada] = React.useState("")
  const [subiendoInserto, setSubiendoInserto] = React.useState(false)
  const [recursosRedes, setRecursosRedes] = React.useState<RecursoRed[]>(inicial?.recursosRedes ?? [])
  const [subiendoRecurso, setSubiendoRecurso] = React.useState(false)

  // Asistente: insumos (separados de las fuentes publicables), IA interna y prompt externo
  const [indicaciones, setIndicaciones] = React.useState("")
  const [textoPegado, setTextoPegado] = React.useState("")
  const [insumosTexto, setInsumosTexto] = React.useState<InsumoTexto[]>([])
  const [insumosImagen, setInsumosImagen] = React.useState<InsumoImagen[]>([])
  const [subiendoInsumo, setSubiendoInsumo] = React.useState(false)
  const [generandoIA, setGenerandoIA] = React.useState(false)
  const [promptGenerado, setPromptGenerado] = React.useState<string | null>(null)
  const [copiadoPrompt, setCopiadoPrompt] = React.useState(false)
  const [jsonExterno, setJsonExterno] = React.useState("")
  const [importandoJson, setImportandoJson] = React.useState(false)

  // Guardado / eliminacion / PDF
  const [guardando, setGuardando] = React.useState<"borrador" | "redactada" | null>(null)
  const [confirmarEliminar, setConfirmarEliminar] = React.useState(false)
  const [eliminando, setEliminando] = React.useState(false)
  const [descargandoPdf, setDescargandoPdf] = React.useState(false)

  const palabrasCuerpo = React.useMemo(() => contarPalabrasTexto(entradaParrafos, secciones), [entradaParrafos, secciones])
  const palabrasTitular = React.useMemo(() => contarPalabrasFrase(titular), [titular])
  const nichoActual = nichos.find((n) => n.slug === nichoSlug) ?? null

  function insumosCombinados(): InsumoTexto[] {
    const lista = [...insumosTexto]
    if (textoPegado.trim()) {
      lista.unshift({ nombre: "Texto pegado", texto: textoPegado.trim() })
    }
    return lista
  }

  function fuentesActivas(): FuenteManual[] {
    return fuentes.filter((f) => f.medio.trim() || f.titulo.trim() || f.url.trim())
  }

  function aplicarRedaccionAlFormulario(datos: {
    titular: string
    resumen: string | null
    entrada: { parrafos: string[]; fuentes: string[] }
    secciones: { subtitulo: string; parrafos: string[]; fuentes: string[] }[]
    fuente_principal: string | null
    nichoSlug?: string | null
    etiquetas?: string[]
    fuentesSugeridas?: FuenteManual[]
  }) {
    if (datos.titular) setTitular(datos.titular)
    if (datos.resumen !== null) setResumen(datos.resumen)
    if (datos.entrada.parrafos.length > 0) setEntradaParrafos(datos.entrada.parrafos)
    setEntradaFuentes(datos.entrada.fuentes)
    if (datos.secciones.length > 0) setSecciones(datos.secciones)
    if (datos.fuente_principal) setFuentePrincipal(datos.fuente_principal)
    if (datos.nichoSlug) setNichoSlug(datos.nichoSlug)
    if (datos.etiquetas && datos.etiquetas.length > 0) setEtiquetasTexto(datos.etiquetas.join(", "))
    if (datos.fuentesSugeridas && datos.fuentesSugeridas.length > 0 && fuentesActivas().length === 0) {
      setFuentes(datos.fuentesSugeridas)
      if (!datos.fuente_principal && datos.fuentesSugeridas[0]) {
        setFuentePrincipal(datos.fuentesSugeridas[0].id)
      }
    }
  }

  // ------------------------------------------------ acciones del asistente

  async function onSubirArchivoInsumo(e: React.ChangeEvent<HTMLInputElement>) {
    const archivos = Array.from(e.target.files ?? [])
    e.target.value = ""
    if (archivos.length === 0) return
    setAviso(null)
    setSubiendoInsumo(true)
    try {
      for (const archivo of archivos) {
        const fd = new FormData()
        fd.append("archivo", archivo)
        const r = await extraerArchivoInsumo(fd)
        if (!r.ok) {
          setAviso({ tipo: "error", texto: `${archivo.name}: ${r.error}` })
          continue
        }
        const ins = r.insumo
        if (ins.tipo === "texto") {
          setInsumosTexto((prev) => [...prev, { nombre: ins.nombre, texto: ins.texto }])
        } else {
          setInsumosImagen((prev) => [...prev, { nombre: ins.nombre, dataUri: ins.dataUri }])
        }
      }
    } finally {
      setSubiendoInsumo(false)
    }
  }

  async function onRedactarConIA() {
    setAviso(null)
    setGenerandoIA(true)
    try {
      const r = await redactarManualConIA({
        indicaciones,
        insumos: insumosCombinados(),
        imagenes: insumosImagen.map((i) => i.dataUri),
        fuentes: fuentesActivas(),
      })
      if (!r.ok) {
        setAviso({ tipo: "error", texto: r.error })
        return
      }
      if (r.redaccion.status === "material_insuficiente") {
        setAviso({
          tipo: "error",
          texto: `Material insuficiente para redactar: ${r.redaccion.faltantes.join("; ") || "agrega más información o cifras en los insumos."}`,
        })
        return
      }
      aplicarRedaccionAlFormulario({
        ...r.redaccion,
        nichoSlug: r.nichoSlug,
        etiquetas: r.etiquetas,
      })
      setOrigen("manual+ia")
      setTab("editor")
      setAviso({ tipo: "ok", texto: `Borrador generado con ${r.model}. Revisa y ajusta lo que necesites antes de guardar.` })
    } catch {
      setAviso({ tipo: "error", texto: "No se pudo completar la redacción con IA." })
    } finally {
      setGenerandoIA(false)
    }
  }

  async function onCopiarPrompt() {
    setAviso(null)
    const r = await generarPromptExterno({
      fuentes: fuentesActivas(),
      insumos: insumosCombinados(),
      indicaciones,
      tieneImagenes: insumosImagen.length > 0,
    })
    if (!r.ok) {
      setAviso({ tipo: "error", texto: r.error })
      return
    }
    setPromptGenerado(r.prompt)
    try {
      await navigator.clipboard.writeText(r.prompt)
      setCopiadoPrompt(true)
      setTimeout(() => setCopiadoPrompt(false), 2000)
      setAviso({ tipo: "ok", texto: "Prompt copiado. Pégalo en tu otro chat de IA y luego pega aquí el JSON que te devuelva." })
    } catch {
      setAviso({ tipo: "ok", texto: "Prompt generado abajo (cópialo desde el recuadro)." })
    }
  }

  async function onImportarJson() {
    setAviso(null)
    setImportandoJson(true)
    try {
      const r = await importarJsonExterno(jsonExterno)
      if (!r.ok) {
        setAviso({ tipo: "error", texto: r.error })
        return
      }
      if (r.datos.redaccion.status === "material_insuficiente") {
        setAviso({
          tipo: "error",
          texto: `La respuesta indicó material insuficiente: ${r.datos.redaccion.faltantes.join("; ") || "sin detalles."}`,
        })
        return
      }
      aplicarRedaccionAlFormulario({
        ...r.datos.redaccion,
        nichoSlug: r.datos.nichoSlug,
        etiquetas: r.datos.etiquetas,
        fuentesSugeridas: r.datos.fuentesSugeridas,
      })
      setOrigen("manual+externa")
      setTab("editor")
      setAviso({ tipo: "ok", texto: "Artículo cargado en el editor. Revisa los apartados, fuentes e imagen antes de guardar." })
    } catch {
      setAviso({ tipo: "error", texto: "No se pudo leer el JSON." })
    } finally {
      setImportandoJson(false)
    }
  }

  // ------------------------------------------------ imagen destacada

  async function onSubirImagenArchivo(e: React.ChangeEvent<HTMLInputElement>) {
    const archivo = e.target.files?.[0]
    e.target.value = ""
    if (!archivo) return
    setAviso(null)
    setSubiendoImg(true)
    try {
      const fd = new FormData()
      fd.append("archivo", archivo)
      if (newsId) fd.append("newsId", newsId)
      fd.append("titular", titular)
      fd.append("nicho", nichoActual?.nombre ?? "")
      fd.append("creditoMedio", imgCreditoMedio)
      fd.append("creditoAutor", imgCreditoAutor)
      fd.append("creditoUrlOrigen", imgCreditoUrl)
      const r = await subirImagenRedaccion(fd)
      if (!r.ok) {
        setAviso({ tipo: "error", texto: r.error })
        return
      }
      setImagen({ url: r.imagen.url, ancho: r.imagen.ancho, alto: r.imagen.alto })
      setAviso({ tipo: "ok", texto: "Imagen subida con nombre SEO." })
    } finally {
      setSubiendoImg(false)
    }
  }

  async function onCargarImagenUrl() {
    if (!imgUrlEntrada.trim()) return
    setAviso(null)
    setSubiendoImg(true)
    try {
      const fd = new FormData()
      fd.append("url", imgUrlEntrada.trim())
      if (newsId) fd.append("newsId", newsId)
      fd.append("titular", titular)
      fd.append("nicho", nichoActual?.nombre ?? "")
      fd.append("creditoMedio", imgCreditoMedio)
      fd.append("creditoAutor", imgCreditoAutor)
      fd.append("creditoUrlOrigen", imgCreditoUrl)
      const r = await subirImagenRedaccion(fd)
      if (!r.ok) {
        setAviso({ tipo: "error", texto: r.error })
        return
      }
      setImagen({ url: r.imagen.url, ancho: r.imagen.ancho, alto: r.imagen.alto })
      setImgUrlEntrada("")
      setAviso({ tipo: "ok", texto: "Imagen descargada y guardada." })
    } finally {
      setSubiendoImg(false)
    }
  }

  // -------------------------------------- item de portada y recursos de redes

  async function borrarRecursoR2(url: string) {
    await fetch("/api/redaccion/recurso", {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    }).catch(() => undefined)
  }

  async function onSubirInsertoArchivo(e: React.ChangeEvent<HTMLInputElement>) {
    const archivo = e.target.files?.[0]
    e.target.value = ""
    if (!archivo) return
    setAviso(null)
    setSubiendoInserto(true)
    try {
      const fd = new FormData()
      fd.append("archivo", archivo)
      fd.append("clave", claveRecursos)
      fd.append("rol", "inserto")
      const res = await fetch("/api/redaccion/recurso", { method: "POST", body: fd })
      const data = (await res.json()) as { ok?: boolean; url?: string; error?: string }
      if (!res.ok || !data.url) {
        setAviso({ tipo: "error", texto: data.error ?? "No se pudo subir el ítem." })
        return
      }
      if (insertoUrl) void borrarRecursoR2(insertoUrl)
      setInsertoUrl(data.url)
      setAviso({ tipo: "ok", texto: "Ítem de portada cargado." })
    } catch {
      setAviso({ tipo: "error", texto: "No se pudo subir el ítem." })
    } finally {
      setSubiendoInserto(false)
    }
  }

  async function onCargarInsertoUrl() {
    if (!insertoUrlEntrada.trim()) return
    setAviso(null)
    setSubiendoInserto(true)
    try {
      const fd = new FormData()
      fd.append("url", insertoUrlEntrada.trim())
      fd.append("clave", claveRecursos)
      fd.append("rol", "inserto")
      const res = await fetch("/api/redaccion/recurso", { method: "POST", body: fd })
      const data = (await res.json()) as { ok?: boolean; url?: string; error?: string }
      if (!res.ok || !data.url) {
        setAviso({ tipo: "error", texto: data.error ?? "No se pudo descargar el ítem." })
        return
      }
      if (insertoUrl) void borrarRecursoR2(insertoUrl)
      setInsertoUrl(data.url)
      setInsertoUrlEntrada("")
      setAviso({ tipo: "ok", texto: "Ítem de portada cargado." })
    } catch {
      setAviso({ tipo: "error", texto: "No se pudo descargar el ítem." })
    } finally {
      setSubiendoInserto(false)
    }
  }

  async function onSubirRecursosRedes(e: React.ChangeEvent<HTMLInputElement>) {
    const archivos = Array.from(e.target.files ?? [])
    e.target.value = ""
    if (archivos.length === 0) return
    const disponibles = Math.max(0, 9 - recursosRedes.length)
    if (disponibles === 0) {
      setAviso({ tipo: "error", texto: "Máximo 9 recursos adicionales (10 slides en total con la portada)." })
      return
    }
    setAviso(null)
    setSubiendoRecurso(true)
    try {
      for (const archivo of archivos.slice(0, disponibles)) {
        const esVideo = archivo.type.startsWith("video/") || /\.(mp4|mov|m4v|webm)$/i.test(archivo.name)
        if (esVideo) {
          // Intentar subida directa firmada a R2 para no chocar con el tope de 4,5 MB de Vercel.
          let urlPublica: string | null = null
          try {
            const ct = archivo.type || "video/mp4"
            const sigRes = await fetch("/api/redaccion/recurso", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ accion: "firmar", clave: claveRecursos, rol: "recurso", tipo: "video", contentType: ct }),
            })
            const sig = (await sigRes.json()) as { ok?: boolean; uploadUrl?: string; publicUrl?: string; error?: string }
            if (sigRes.ok && sig.uploadUrl && sig.publicUrl) {
              const putRes = await fetch(sig.uploadUrl, { method: "PUT", headers: { "Content-Type": ct }, body: archivo })
              if (putRes.ok) urlPublica = `${sig.publicUrl}?v=${Date.now().toString(36)}`
            }
          } catch {
            // Respaldo por servidor si CORS de R2 bloquea el PUT directo.
          }

          if (!urlPublica) {
            const fd = new FormData()
            fd.append("archivo", archivo)
            fd.append("clave", claveRecursos)
            fd.append("rol", "recurso")
            const res = await fetch("/api/redaccion/recurso", { method: "POST", body: fd })
            const data = (await res.json().catch(() => null)) as { ok?: boolean; url?: string; error?: string } | null
            if (!res.ok || !data?.url) {
              setAviso({ tipo: "error", texto: `${archivo.name}: ${data?.error ?? "No se pudo subir el video."}` })
              continue
            }
            urlPublica = data.url
          }

          setRecursosRedes((prev) => [
            ...prev,
            { id: `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, tipo: "video", url: urlPublica, nombre: archivo.name, credito: null },
          ])
        } else {
          const fd = new FormData()
          fd.append("archivo", archivo)
          fd.append("clave", claveRecursos)
          fd.append("rol", "recurso")
          const res = await fetch("/api/redaccion/recurso", { method: "POST", body: fd })
          const data = (await res.json().catch(() => null)) as { ok?: boolean; url?: string; ancho?: number; alto?: number; error?: string } | null
          if (!res.ok || !data?.url) {
            setAviso({ tipo: "error", texto: `${archivo.name}: ${data?.error ?? "No se pudo subir la imagen."}` })
            continue
          }
          setRecursosRedes((prev) => [
            ...prev,
            {
              id: `r-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              tipo: "imagen",
              url: data.url as string,
              nombre: archivo.name,
              credito: null,
              ancho: data.ancho ?? null,
              alto: data.alto ?? null,
            },
          ])
        }
      }
    } finally {
      setSubiendoRecurso(false)
    }
  }

  function moverRecursoRed(idx: number, delta: -1 | 1) {
    const dest = idx + delta
    if (dest < 0 || dest >= recursosRedes.length) return
    setRecursosRedes((prev) => {
      const copia = [...prev]
      const [item] = copia.splice(idx, 1)
      copia.splice(dest, 0, item)
      return copia
    })
  }

  function eliminarRecursoRed(idx: number) {
    const borrado = recursosRedes[idx]
    setRecursosRedes((prev) => prev.filter((_, i) => i !== idx))
    if (borrado?.url) void borrarRecursoR2(borrado.url)
  }

  // ------------------------------------------------ helpers de fuentes y bloques

  function toggleFuenteEnLista(lista: string[], id: string): string[] {
    return lista.includes(id) ? lista.filter((x) => x !== id) : [...lista, id]
  }

  function agregarFuente() {
    const id = siguienteIdFuente(fuentes)
    setFuentes((prev) => [...prev, { id, medio: "", titulo: "", url: "", fecha: "", tipo: "medio" }])
    if (!fuentePrincipal) setFuentePrincipal(id)
  }

  function actualizarFuente(idx: number, campo: keyof FuenteManual, valor: string) {
    setFuentes((prev) => prev.map((f, i) => (i === idx ? { ...f, [campo]: valor } : f)))
  }

  function eliminarFuente(idx: number) {
    const idBorrado = fuentes[idx]?.id
    setFuentes((prev) => prev.filter((_, i) => i !== idx))
    if (idBorrado) {
      setEntradaFuentes((prev) => prev.filter((id) => id !== idBorrado))
      setSecciones((prev) => prev.map((s) => ({ ...s, fuentes: s.fuentes.filter((id) => id !== idBorrado) })))
      if (fuentePrincipal === idBorrado) setFuentePrincipal(null)
    }
  }

  function moverSeccion(idx: number, delta: -1 | 1) {
    const destino = idx + delta
    if (destino < 0 || destino >= secciones.length) return
    setSecciones((prev) => {
      const copia = [...prev]
      const [item] = copia.splice(idx, 1)
      copia.splice(destino, 0, item)
      return copia
    })
  }

  // ------------------------------------------------ guardar y eliminar

  async function onGuardar(modo: "borrador" | "redactada") {
    setAviso(null)
    setGuardando(modo)
    try {
      const credito: CreditoImagen | null =
        imgCreditoMedio.trim() || imgCreditoAutor.trim() || imgCreditoUrl.trim()
          ? {
              medio: imgCreditoMedio.trim() || null,
              autor: imgCreditoAutor.trim() || null,
              url_origen: imgCreditoUrl.trim() || null,
            }
          : null

      const etiquetas = etiquetasTexto
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean)

      const r = await guardarRedaccionManual({
        newsId,
        modo,
        titular,
        resumen: resumen.trim() || null,
        entradaParrafos,
        entradaFuentes,
        secciones,
        fuentes: fuentesActivas(),
        fuentePrincipal,
        nichoSlug: nichoSlug || null,
        etiquetas,
        imagen: imagen ? { ...imagen, credito } : null,
        insertoUrl,
        recursosRedes,
        origen,
      })
      if (!r.ok) {
        setAviso({ tipo: "error", texto: r.error })
        return
      }
      onGuardado?.(r.aviso)
      onClose()
    } catch (e) {
      const msg = e instanceof Error ? e.message : ""
      setAviso({
        tipo: "error",
        texto: /server action|failed to find/i.test(msg)
          ? "Hubo una actualización de la app. Recarga la página (F5) y vuelve a guardar."
          : msg || "No se pudo guardar la noticia.",
      })
    } finally {
      setGuardando(null)
    }
  }

  async function onDescargarPdf() {
    setAviso(null)
    setDescargandoPdf(true)
    try {
      const res = await fetch("/api/redaccion/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          titular,
          resumen: resumen.trim() || null,
          nicho: nichoActual?.nombre ?? null,
          entrada: { parrafos: entradaParrafos, fuentes: entradaFuentes },
          secciones,
          fuentes: fuentesActivas().map((f) => ({ id: f.id, medio: f.medio, titulo: f.titulo, url: f.url })),
          fuentePrincipal,
          imagenUrl: imagen?.url ?? null,
          imagenCredito:
            imgCreditoMedio.trim() || imgCreditoAutor.trim()
              ? { medio: imgCreditoMedio.trim() || null, autor: imgCreditoAutor.trim() || null }
              : null,
        }),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { error?: string } | null
        setAviso({ tipo: "error", texto: err?.error ?? "No se pudo generar el PDF." })
        return
      }
      const blob = await res.blob()
      const cd = res.headers.get("content-disposition") ?? ""
      const match = cd.match(/filename="([^"]+)"/i)
      const nombre = match?.[1] || "noticia.pdf"
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = nombre
      document.body.appendChild(a)
      a.click()
      a.remove()
      URL.revokeObjectURL(url)
    } catch {
      setAviso({ tipo: "error", texto: "No se pudo descargar el PDF." })
    } finally {
      setDescargandoPdf(false)
    }
  }

  async function onEliminar() {
    if (!newsId) return
    if (!confirmarEliminar) {
      setConfirmarEliminar(true)
      return
    }
    setAviso(null)
    setEliminando(true)
    try {
      const r = await eliminarBorrador(newsId)
      if (!r.ok) {
        setAviso({ tipo: "error", texto: r.error })
        return
      }
      onEliminado?.(r.aviso ?? "Borrador eliminado.")
      onClose()
    } finally {
      setEliminando(false)
    }
  }

  const fuentesListas = fuentesActivas()

  return (
    <DialogContent className="flex max-h-[92vh] flex-col overflow-hidden sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle className="text-base leading-snug">
            {esEdicion ? (yaRedactada ? "Editar noticia" : "Editar borrador") : "Nueva noticia manual"}
          </DialogTitle>
          <DialogDescription>
            {yaEnWeb
              ? "Esta noticia ya está publicada en el portal: al guardar cambios se enviará una actualización (v+1)."
              : yaRedactada
                ? "Edita cualquier apartado, fuente o imagen antes de publicarla en el portal."
                : "Redacta a mano, genera un borrador con IA desde insumos o copia el prompt para usar otro chat."}
          </DialogDescription>
        </DialogHeader>

        {aviso ? (
          <p
            className={`shrink-0 rounded-md border px-3 py-2 text-xs ${
              aviso.tipo === "error"
                ? "border-destructive/40 bg-destructive/5 text-destructive"
                : "border-emerald-500/30 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300"
            }`}
          >
            {aviso.texto}
          </p>
        ) : null}

        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as "editor" | "asistente" | "vista")}
          className="flex min-h-0 flex-1 flex-col gap-3"
        >
          <TabsList className="h-auto shrink-0 flex-wrap">
            <TabsTrigger value="editor">Editor</TabsTrigger>
            <TabsTrigger value="asistente" className="gap-1.5">
              <SparklesIcon className="size-3.5" />
              Asistente IA / Prompt externo
            </TabsTrigger>
            <TabsTrigger value="vista">Vista previa</TabsTrigger>
          </TabsList>

          {/* ------------------------------------------------- PESTAÑA EDITOR */}
          <TabsContent value="editor" className={PANEL}>
            <div className="flex flex-col gap-5 pb-2">
              {!esEdicion && !titular && entradaParrafos.every((p) => !p.trim()) ? (
                <div className="bg-muted/50 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                  <span className="text-muted-foreground">
                    ¿Tienes comunicados, PDFs o notas? Puedes generar el borrador con IA o copiar el prompt para otro chat.
                  </span>
                  <Button type="button" size="sm" variant="outline" onClick={() => setTab("asistente")}>
                    <SparklesIcon className="size-3.5" />
                    Abrir Asistente
                  </Button>
                </div>
              ) : null}

              {/* Metadatos */}
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ed-nicho" className="text-xs">
                    Nicho (categoría en el portal)
                  </Label>
                  <select
                    id="ed-nicho"
                    value={nichoSlug}
                    onChange={(e) => setNichoSlug(e.target.value)}
                    className="border-input bg-background focus-visible:border-ring focus-visible:ring-ring/50 h-8 w-full rounded-lg border px-2.5 text-sm outline-none focus-visible:ring-3"
                  >
                    <option value="">Sin nicho</option>
                    {nichos.map((n) => (
                      <option key={n.slug} value={n.slug}>
                        {n.nombre}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="ed-etiquetas" className="text-xs">
                    Etiquetas (opcional, separadas por coma)
                  </Label>
                  <Input
                    id="ed-etiquetas"
                    value={etiquetasTexto}
                    onChange={(e) => setEtiquetasTexto(e.target.value)}
                    placeholder="arroz, exportaciones, DANE"
                  />
                </div>
              </div>

              {/* Titular y Resumen */}
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="ed-titular" className="text-xs">
                      Titular
                    </Label>
                    <span className={`text-[11px] ${palabrasTitular > 20 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
                      {palabrasTitular} palabras (guía: máx. 20)
                    </span>
                  </div>
                  <Input
                    id="ed-titular"
                    value={titular}
                    onChange={(e) => setTitular(e.target.value)}
                    placeholder="Oración completa con actor, hecho y cifra si la hay"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <Label htmlFor="ed-resumen" className="text-xs">
                      Resumen
                    </Label>
                    <span className={`text-[11px] ${resumen.length > 200 ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
                      {resumen.length} / 200 caracteres
                    </span>
                  </div>
                  <Textarea
                    id="ed-resumen"
                    rows={2}
                    value={resumen}
                    onChange={(e) => setResumen(e.target.value)}
                    placeholder="Una o dos oraciones completas: qué pasó, quién y por qué importa (sin puntos suspensivos)"
                  />
                </div>
              </div>

              {/* Entrada */}
              <section className="flex flex-col gap-2.5 rounded-lg border p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">Entrada</h3>
                    <p className="text-muted-foreground text-[11px]">
                      Párrafo 1: qué pasó, quién, cuándo, dónde y según quién. Párrafo 2: por qué importa con el dato clave.
                    </p>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setEntradaParrafos((prev) => [...prev, ""])}
                  >
                    <PlusIcon className="size-3.5" />
                    Párrafo
                  </Button>
                </div>

                {entradaParrafos.map((p, idx) => (
                  <div key={idx} className="flex items-start gap-2">
                    <Textarea
                      rows={3}
                      value={p}
                      onChange={(e) =>
                        setEntradaParrafos((prev) => prev.map((x, i) => (i === idx ? e.target.value : x)))
                      }
                      placeholder={idx === 0 ? "Párrafo 1 de la entrada…" : `Párrafo ${idx + 1} de la entrada…`}
                    />
                    {entradaParrafos.length > 1 ? (
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        className="shrink-0"
                        onClick={() => setEntradaParrafos((prev) => prev.filter((_, i) => i !== idx))}
                        title="Quitar párrafo"
                      >
                        <XIcon className="size-4" />
                      </Button>
                    ) : null}
                  </div>
                ))}

                {fuentesListas.length > 0 ? (
                  <SelectorFuentesBloque
                    fuentes={fuentesListas}
                    seleccionadas={entradaFuentes}
                    onToggle={(id) => setEntradaFuentes((prev) => toggleFuenteEnLista(prev, id))}
                  />
                ) : null}
              </section>

              {/* Secciones */}
              <section className="flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">Secciones ({secciones.length})</h3>
                    <p className="text-muted-foreground text-[11px]">
                      Guía editorial: 2 o 3 secciones con subtítulos concretos y 1–2 párrafos cada una.
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={() => setSecciones((prev) => [...prev, SECCION_VACIA()])}>
                    <PlusIcon className="size-3.5" />
                    Agregar sección
                  </Button>
                </div>

                {secciones.map((sec, sIdx) => (
                  <div key={sIdx} className="flex flex-col gap-2.5 rounded-lg border p-3.5">
                    <div className="flex items-center gap-2">
                      <Input
                        value={sec.subtitulo}
                        onChange={(e) =>
                          setSecciones((prev) =>
                            prev.map((s, i) => (i === sIdx ? { ...s, subtitulo: e.target.value } : s))
                          )
                        }
                        placeholder={`Subtítulo de la sección ${sIdx + 1} (concreto, sin etiquetas genéricas)`}
                        className="font-medium"
                      />
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={sIdx === 0}
                        onClick={() => moverSeccion(sIdx, -1)}
                        title="Subir sección"
                      >
                        <ArrowUpIcon className="size-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        disabled={sIdx === secciones.length - 1}
                        onClick={() => moverSeccion(sIdx, 1)}
                        title="Bajar sección"
                      >
                        <ArrowDownIcon className="size-4" />
                      </Button>
                      <Button
                        type="button"
                        size="icon"
                        variant="ghost"
                        onClick={() => setSecciones((prev) => prev.filter((_, i) => i !== sIdx))}
                        title="Eliminar sección"
                      >
                        <Trash2Icon className="size-4" />
                      </Button>
                    </div>

                    {sec.parrafos.map((p, pIdx) => (
                      <div key={pIdx} className="flex items-start gap-2">
                        <Textarea
                          rows={3}
                          value={p}
                          onChange={(e) =>
                            setSecciones((prev) =>
                              prev.map((s, i) =>
                                i === sIdx
                                  ? { ...s, parrafos: s.parrafos.map((x, j) => (j === pIdx ? e.target.value : x)) }
                                  : s
                              )
                            )
                          }
                          placeholder={`Párrafo ${pIdx + 1}…`}
                        />
                        {sec.parrafos.length > 1 ? (
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            className="shrink-0"
                            onClick={() =>
                              setSecciones((prev) =>
                                prev.map((s, i) =>
                                  i === sIdx ? { ...s, parrafos: s.parrafos.filter((_, j) => j !== pIdx) } : s
                                )
                              )
                            }
                            title="Quitar párrafo"
                          >
                            <XIcon className="size-4" />
                          </Button>
                        ) : null}
                      </div>
                    ))}

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {fuentesListas.length > 0 ? (
                        <SelectorFuentesBloque
                          fuentes={fuentesListas}
                          seleccionadas={sec.fuentes}
                          onToggle={(id) =>
                            setSecciones((prev) =>
                              prev.map((s, i) => (i === sIdx ? { ...s, fuentes: toggleFuenteEnLista(s.fuentes, id) } : s))
                            )
                          }
                        />
                      ) : (
                        <span />
                      )}
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setSecciones((prev) =>
                            prev.map((s, i) => (i === sIdx ? { ...s, parrafos: [...s.parrafos, ""] } : s))
                          )
                        }
                      >
                        <PlusIcon className="size-3.5" />
                        Párrafo
                      </Button>
                    </div>
                  </div>
                ))}
              </section>

              {/* Fuentes manuales */}
              <section className="flex flex-col gap-3 rounded-lg border p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold">Fuentes de la noticia ({fuentes.length})</h3>
                    <p className="text-muted-foreground text-[11px]">
                      Son las fuentes que se publicarán y citarán en la nota (independientes del material de apoyo).
                    </p>
                  </div>
                  <Button type="button" size="sm" variant="outline" onClick={agregarFuente}>
                    <PlusIcon className="size-3.5" />
                    Agregar fuente
                  </Button>
                </div>

                {fuentes.length === 0 ? (
                  <p className="text-muted-foreground text-xs">
                    Sin fuentes registradas todavía. Agrégalas aquí para citarlas en la entrada y las secciones.
                  </p>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {fuentes.map((f, idx) => {
                      const esPrincipal = fuentePrincipal === f.id
                      return (
                        <div key={f.id} className="bg-muted/30 flex flex-col gap-2 rounded-md border p-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <Badge>{f.id}</Badge>
                              <button
                                type="button"
                                onClick={() => setFuentePrincipal(f.id)}
                                className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] transition-colors ${
                                  esPrincipal
                                    ? "bg-primary text-primary-foreground"
                                    : "text-muted-foreground hover:bg-accent border"
                                }`}
                              >
                                <StarIcon className="size-3" />
                                {esPrincipal ? "Fuente principal" : "Marcar como principal"}
                              </button>
                            </div>
                            <Button
                              type="button"
                              size="icon"
                              variant="ghost"
                              className="size-7"
                              onClick={() => eliminarFuente(idx)}
                              title="Eliminar fuente"
                            >
                              <Trash2Icon className="size-3.5" />
                            </Button>
                          </div>

                          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                            <Input
                              value={f.medio}
                              onChange={(e) => actualizarFuente(idx, "medio", e.target.value)}
                              placeholder="Medio o entidad (ej. DANE)"
                            />
                            <Input
                              value={f.titulo}
                              onChange={(e) => actualizarFuente(idx, "titulo", e.target.value)}
                              placeholder="Título del artículo o informe"
                            />
                            <Input
                              value={f.url}
                              onChange={(e) => actualizarFuente(idx, "url", e.target.value)}
                              placeholder="https://…"
                            />
                            <div className="flex gap-1.5">
                              <Input
                                value={f.fecha}
                                onChange={(e) => actualizarFuente(idx, "fecha", e.target.value)}
                                placeholder="YYYY-MM-DD"
                                className="w-28 shrink-0"
                              />
                              <select
                                value={f.tipo}
                                onChange={(e) => actualizarFuente(idx, "tipo", e.target.value as TipoFuenteManual)}
                                className="border-input bg-background h-8 min-w-0 flex-1 rounded-lg border px-2 text-xs outline-none"
                              >
                                <option value="primaria">Primaria</option>
                                <option value="parte_interesada">Parte interesada</option>
                                <option value="medio">Medio</option>
                              </select>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>

              {/* Imagen destacada */}
              <section className="flex flex-col gap-3 rounded-lg border p-3.5">
                <div>
                  <h3 className="text-sm font-semibold">Imagen destacada</h3>
                  <p className="text-muted-foreground text-[11px]">
                    Sube una imagen desde tu equipo o pega una URL; se optimiza automáticamente en JPEG en R2.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="border-input hover:bg-accent inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors">
                    {subiendoImg ? <Loader2Icon className="size-3.5 animate-spin" /> : <UploadIcon className="size-3.5" />}
                    Subir archivo
                    <input
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={subiendoImg}
                      onChange={onSubirImagenArchivo}
                    />
                  </label>

                  <div className="flex min-w-60 flex-1 items-center gap-1.5">
                    <Input
                      value={imgUrlEntrada}
                      onChange={(e) => setImgUrlEntrada(e.target.value)}
                      placeholder="O pega la URL de una imagen (https://…)"
                      disabled={subiendoImg}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={subiendoImg || !imgUrlEntrada.trim()}
                      onClick={onCargarImagenUrl}
                    >
                      Cargar URL
                    </Button>
                  </div>
                </div>

                {imagen ? (
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                    <div className="flex w-full shrink-0 flex-col gap-1 sm:w-52">
                      <div className="relative">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={imagen.url} alt="" className="aspect-[16/9] w-full rounded border object-cover" />
                        <Button
                          type="button"
                          size="icon"
                          variant="destructive"
                          className="absolute top-1.5 right-1.5 size-6"
                          onClick={() => setImagen(null)}
                          title="Quitar imagen"
                        >
                          <XIcon className="size-3.5" />
                        </Button>
                      </div>
                      <span className="text-muted-foreground truncate font-mono text-[10px]" title={imagen.url.split("?")[0]}>
                        {decodeURIComponent(imagen.url.split("?")[0].split("/").pop() ?? "")}
                      </span>
                    </div>
                    <div className="grid flex-1 gap-2 sm:grid-cols-3">
                      <Input
                        value={imgCreditoMedio}
                        onChange={(e) => setImgCreditoMedio(e.target.value)}
                        placeholder="Crédito: Medio (ej. MinAgricultura)"
                      />
                      <Input
                        value={imgCreditoAutor}
                        onChange={(e) => setImgCreditoAutor(e.target.value)}
                        placeholder="Autor (opcional)"
                      />
                      <Input
                        value={imgCreditoUrl}
                        onChange={(e) => setImgCreditoUrl(e.target.value)}
                        placeholder="URL de origen (opcional)"
                      />
                    </div>
                  </div>
                ) : null}
              </section>

              {/* Recursos propios para redes sociales (solo noticias manuales o nuevas) */}
              {!esEdicion || inicial?.esManual ? (
                <section className="flex flex-col gap-4 rounded-lg border p-3.5">
                  <div>
                    <h3 className="text-sm font-semibold">Recursos propios para redes sociales (opcional)</h3>
                    <p className="text-muted-foreground text-[11px]">
                      Slide 1 usa la imagen destacada de arriba con el estilo actual. Aquí puedes subir el ítem/logo de portada
                      (no se buscará en internet) y fotos o videos extra para slides 2..10 en Instagram. En Facebook saldrá solo
                      la portada (slide 1). Todos estos archivos temporales se borran automáticamente al publicarse.
                    </p>
                  </div>

                  {/* Item / elemento de portada */}
                  <div className="bg-muted/30 flex flex-col gap-2.5 rounded-md border p-3">
                    <div>
                      <h4 className="text-xs font-semibold">Ítem de portada (slide 1)</h4>
                      <p className="text-muted-foreground text-[11px]">
                        Logo o foto recortada opcional para la esquina superior de la portada. Si lo dejas vacío, sale sin ítem.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="border-input bg-background hover:bg-accent inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors">
                        {subiendoInserto ? <Loader2Icon className="size-3.5 animate-spin" /> : <UploadIcon className="size-3.5" />}
                        Subir ítem
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp"
                          className="hidden"
                          disabled={subiendoInserto}
                          onChange={onSubirInsertoArchivo}
                        />
                      </label>
                      <div className="flex min-w-52 flex-1 items-center gap-1.5">
                        <Input
                          value={insertoUrlEntrada}
                          onChange={(e) => setInsertoUrlEntrada(e.target.value)}
                          placeholder="O pega URL del logo/ítem (https://…)"
                          disabled={subiendoInserto}
                        />
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={subiendoInserto || !insertoUrlEntrada.trim()}
                          onClick={onCargarInsertoUrl}
                        >
                          Cargar
                        </Button>
                      </div>
                    </div>
                    {insertoUrl ? (
                      <div className="flex items-center gap-3">
                        <div className="bg-background relative size-16 shrink-0 overflow-hidden rounded-lg border p-1">
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={insertoUrl} alt="Ítem de portada" className="size-full object-contain" />
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            const vieja = insertoUrl
                            setInsertoUrl(null)
                            void borrarRecursoR2(vieja)
                          }}
                        >
                          <Trash2Icon className="size-3.5" />
                          Quitar ítem
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {/* Fotos y videos adicionales (slides 2..10 en Instagram) */}
                  <div className="flex flex-col gap-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h4 className="text-xs font-semibold">
                          Fotos, capturas y videos adicionales ({recursosRedes.length} / 9)
                        </h4>
                        <p className="text-muted-foreground text-[11px]">
                          Cada imagen sale en slide 4:5 fondo blanco con logo y lema; cada video en 4:5 con bordes difuminados y logo.
                        </p>
                      </div>
                      <label className="border-input hover:bg-accent inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors">
                        {subiendoRecurso ? <Loader2Icon className="size-3.5 animate-spin" /> : <UploadIcon className="size-3.5" />}
                        {subiendoRecurso ? "Subiendo…" : "Subir imágenes o videos"}
                        <input
                          type="file"
                          multiple
                          accept="image/png,image/jpeg,image/webp,video/mp4,video/quicktime,video/webm"
                          className="hidden"
                          disabled={subiendoRecurso || recursosRedes.length >= 9}
                          onChange={onSubirRecursosRedes}
                        />
                      </label>
                    </div>

                    {recursosRedes.length > 0 ? (
                      <div className="flex flex-col gap-2">
                        {recursosRedes.map((rec, idx) => (
                          <div key={rec.id} className="bg-muted/30 flex flex-wrap items-center gap-3 rounded-md border p-2">
                            <div className="bg-background relative flex h-16 w-14 shrink-0 items-center justify-center overflow-hidden rounded border">
                              {rec.tipo === "video" ? (
                                <video src={rec.url} muted playsInline className="size-full object-cover" />
                              ) : (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={rec.url} alt="" className="size-full object-cover" />
                              )}
                            </div>
                            <div className="flex min-w-44 flex-1 flex-col gap-1.5">
                              <div className="flex items-center gap-1.5 text-xs">
                                <Badge variant="secondary" className="gap-1 font-normal">
                                  {rec.tipo === "video" ? <VideoIcon className="size-3" /> : <ImageIcon className="size-3" />}
                                  Slide {idx + 2} · {rec.tipo === "video" ? "Video" : "Imagen"}
                                </Badge>
                                {rec.nombre ? (
                                  <span className="text-muted-foreground max-w-48 truncate text-[11px]">{rec.nombre}</span>
                                ) : null}
                              </div>
                              <Input
                                value={rec.credito ?? ""}
                                onChange={(e) =>
                                  setRecursosRedes((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, credito: e.target.value } : x))
                                  )
                                }
                                placeholder={rec.tipo === "video" ? "Crédito opcional (ej. Agencia EFE)" : "Crédito opcional (ej. MinAgricultura)"}
                                className="h-7 text-xs"
                              />
                            </div>
                            <div className="flex items-center gap-1">
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="size-7"
                                disabled={idx === 0}
                                onClick={() => moverRecursoRed(idx, -1)}
                                title="Subir orden"
                              >
                                <ArrowUpIcon className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="size-7"
                                disabled={idx === recursosRedes.length - 1}
                                onClick={() => moverRecursoRed(idx, 1)}
                                title="Bajar orden"
                              >
                                <ArrowDownIcon className="size-3.5" />
                              </Button>
                              <Button
                                type="button"
                                size="icon"
                                variant="ghost"
                                className="size-7"
                                onClick={() => eliminarRecursoRed(idx)}
                                title="Quitar recurso"
                              >
                                <Trash2Icon className="size-3.5" />
                              </Button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                </section>
              ) : null}
            </div>
          </TabsContent>

          {/* ---------------------------------------------- PESTAÑA ASISTENTE */}
          <TabsContent value="asistente" className={PANEL}>
            <div className="flex flex-col gap-4 pb-2">
              <div className="flex flex-col gap-3 rounded-lg border p-3.5">
                <div>
                  <h3 className="text-sm font-semibold">1. Material de apoyo (insumos)</h3>
                  <p className="text-muted-foreground text-xs">
                    Agrega textos, comunicados o archivos (PDF, Word .docx, TXT/MD o imágenes) para dar contexto. Esto no se
                    publica como fuente: las fuentes oficiales se cargan en la pestaña Editor.
                  </p>
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="asist-indicaciones" className="text-xs">
                    Indicaciones opcionales (enfoque, dato a destacar, contexto extra)
                  </Label>
                  <Input
                    id="asist-indicaciones"
                    value={indicaciones}
                    onChange={(e) => setIndicaciones(e.target.value)}
                    placeholder="Ej. Enfocar en el impacto para productores del Tolima y mencionar la fecha de vigencia"
                  />
                </div>

                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="asist-texto" className="text-xs">
                    Pegar texto, comunicado o transcripción
                  </Label>
                  <Textarea
                    id="asist-texto"
                    rows={5}
                    value={textoPegado}
                    onChange={(e) => setTextoPegado(e.target.value)}
                    placeholder="Pega aquí el texto o notas base para redactar el artículo…"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="border-input hover:bg-accent inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors">
                    {subiendoInsumo ? <Loader2Icon className="size-3.5 animate-spin" /> : <UploadIcon className="size-3.5" />}
                    Subir archivos (PDF, DOCX, TXT, MD, imagen)
                    <input
                      type="file"
                      multiple
                      accept=".pdf,.docx,.txt,.md,.csv,image/png,image/jpeg,image/webp"
                      className="hidden"
                      disabled={subiendoInsumo}
                      onChange={onSubirArchivoInsumo}
                    />
                  </label>
                  <span className="text-muted-foreground text-[11px]">Máximo 10 MB por archivo.</span>
                </div>

                {insumosTexto.length > 0 || insumosImagen.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {insumosTexto.map((ins, i) => (
                      <span key={`${ins.nombre}-${i}`} className="bg-muted inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
                        <FileTextIcon className="text-muted-foreground size-3.5" />
                        <span className="max-w-48 truncate">{ins.nombre}</span>
                        <span className="text-muted-foreground text-[10px]">({ins.texto.length.toLocaleString()} car.)</span>
                        <button
                          type="button"
                          onClick={() => setInsumosTexto((prev) => prev.filter((_, idx) => idx !== i))}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <XIcon className="size-3" />
                        </button>
                      </span>
                    ))}
                    {insumosImagen.map((img, i) => (
                      <span key={`${img.nombre}-${i}`} className="bg-muted inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs">
                        <ImageIcon className="text-muted-foreground size-3.5" />
                        <span className="max-w-48 truncate">{img.nombre}</span>
                        <button
                          type="button"
                          onClick={() => setInsumosImagen((prev) => prev.filter((_, idx) => idx !== i))}
                          className="text-muted-foreground hover:text-foreground"
                        >
                          <XIcon className="size-3" />
                        </button>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                {/* Opcion A: IA interna */}
                <div className="flex flex-col justify-between gap-3 rounded-lg border p-3.5">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-sm font-semibold">Opción A: Redactar aquí con IA</h3>
                    <p className="text-muted-foreground text-xs">
                      Usa el agente de redacción de tu cuenta (con tus reglas editoriales) para generar el artículo completo y
                      cargarlo en el editor para que lo ajustes a mano.
                    </p>
                  </div>
                  <Button type="button" disabled={generandoIA} onClick={onRedactarConIA} className="w-fit">
                    {generandoIA ? <Loader2Icon className="size-4 animate-spin" /> : <SparklesIcon className="size-4" />}
                    {generandoIA ? "Redactando con IA…" : "Redactar con IA"}
                  </Button>
                </div>

                {/* Opcion B: Prompt externo */}
                <div className="flex flex-col gap-3 rounded-lg border p-3.5">
                  <div className="flex flex-col gap-1">
                    <h3 className="text-sm font-semibold">Opción B: Usar otro chat de IA</h3>
                    <p className="text-muted-foreground text-xs">
                      Copia el prompt con tus reglas, nichos, fuentes e insumos para pegarlo en ChatGPT, Claude web o Gemini.
                      Luego pega abajo la respuesta JSON para rellenar el editor automáticamente.
                    </p>
                  </div>
                  <Button type="button" variant="outline" onClick={onCopiarPrompt} className="w-fit">
                    {copiadoPrompt ? <CheckIcon className="size-4" /> : <CopyIcon className="size-4" />}
                    {copiadoPrompt ? "Prompt copiado" : "Copiar prompt para otro chat"}
                  </Button>
                </div>
              </div>

              {promptGenerado ? (
                <div className="flex flex-col gap-1.5 rounded-lg border p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium">Prompt generado (listo para pegar)</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await navigator.clipboard.writeText(promptGenerado)
                        setCopiadoPrompt(true)
                        setTimeout(() => setCopiadoPrompt(false), 1500)
                      }}
                    >
                      <CopyIcon className="size-3.5" />
                      Copiar de nuevo
                    </Button>
                  </div>
                  <Textarea readOnly rows={6} value={promptGenerado} className="font-mono text-xs" />
                </div>
              ) : null}

              {/* Pegar respuesta JSON del otro chat */}
              <div className="flex flex-col gap-2.5 rounded-lg border p-3.5">
                <div>
                  <h3 className="text-sm font-semibold">2. Pegar respuesta de otro chat de IA</h3>
                  <p className="text-muted-foreground text-xs">
                    Pega aquí el bloque JSON que generó el otro chat. Cargaremos titular, resumen, entrada, secciones, nicho y
                    fuentes directamente en el editor.
                  </p>
                </div>
                <Textarea
                  rows={5}
                  value={jsonExterno}
                  onChange={(e) => setJsonExterno(e.target.value)}
                  placeholder='Pega aquí la respuesta (por ejemplo: ```json { "titular": "...", "entrada": { ... } } ```)'
                  className="font-mono text-xs"
                />
                <Button
                  type="button"
                  variant="secondary"
                  className="w-fit"
                  disabled={importandoJson || !jsonExterno.trim()}
                  onClick={onImportarJson}
                >
                  {importandoJson ? <Loader2Icon className="size-4 animate-spin" /> : <ClipboardPasteIcon className="size-4" />}
                  Cargar en el editor
                </Button>
              </div>
            </div>
          </TabsContent>

          {/* -------------------------------------------- PESTAÑA VISTA PREVIA */}
          <TabsContent value="vista" className={PANEL}>
            <div className="flex flex-col gap-3 pb-2">
              <div className="mx-auto flex w-full max-w-2xl flex-wrap items-center justify-between gap-2">
                <span className="text-muted-foreground text-xs">
                  Así se verá publicada (sin marcas técnicas ni etiquetas internas).
                </span>
                <Button type="button" size="sm" variant="outline" disabled={descargandoPdf} onClick={onDescargarPdf}>
                  {descargandoPdf ? <Loader2Icon className="size-3.5 animate-spin" /> : <DownloadIcon className="size-3.5" />}
                  {descargandoPdf ? "Generando PDF…" : "Descargar PDF"}
                </Button>
              </div>

              {limpiarCitasVista(resumen) ? (
                <div className="bg-muted/40 mx-auto w-full max-w-2xl rounded-lg border px-4 py-2.5 text-xs">
                  <span className="text-muted-foreground font-medium">Resumen: </span>
                  {limpiarCitasVista(resumen)}
                </div>
              ) : null}

              <article className="bg-background mx-auto w-full max-w-2xl rounded-lg border p-5 font-serif sm:p-8">
                {imagen ? (
                  <figure className="mb-5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={imagen.url} alt="" className="aspect-[16/9] w-full rounded object-cover" />
                    {imgCreditoMedio.trim() ? (
                      <figcaption className="text-muted-foreground mt-1 font-sans text-[11px]">
                        Foto: {imgCreditoMedio.trim()}
                        {imgCreditoAutor.trim() ? ` / ${imgCreditoAutor.trim()}` : ""}
                      </figcaption>
                    ) : null}
                  </figure>
                ) : null}
                <p className="text-muted-foreground mb-2 font-sans text-xs tracking-wide uppercase">
                  {nichoActual?.nombre ?? "Sin nicho"}
                </p>
                <h1 className="mb-4 text-2xl leading-tight font-bold sm:text-3xl">
                  {limpiarCitasVista(titular) || "(Sin titular todavía)"}
                </h1>
                <div className="space-y-4 text-[15px] leading-relaxed sm:text-base">
                  {entradaParrafos
                    .map(limpiarCitasVista)
                    .filter(Boolean)
                    .map((p, i) => (
                      <p key={i} className={i === 0 ? "text-lg leading-relaxed" : ""}>
                        {p}
                      </p>
                    ))}
                  <PreviewRefs ids={entradaFuentes} fuentes={fuentesListas} />
                  {secciones
                    .filter((s) => limpiarCitasVista(s.subtitulo) || s.parrafos.some((p) => limpiarCitasVista(p)))
                    .map((s, i) => (
                      <section key={i} className="space-y-3 pt-2">
                        {limpiarCitasVista(s.subtitulo) ? (
                          <h2 className="text-xl leading-snug font-semibold">{limpiarCitasVista(s.subtitulo)}</h2>
                        ) : null}
                        {s.parrafos
                          .map(limpiarCitasVista)
                          .filter(Boolean)
                          .map((p, j) => (
                            <p key={j}>{p}</p>
                          ))}
                        <PreviewRefs ids={s.fuentes} fuentes={fuentesListas} />
                      </section>
                    ))}
                </div>
                {fuentesListas.length > 0 ? (
                  <footer className="mt-8 border-t pt-4 font-sans">
                    <p className="mb-2 text-xs font-semibold">Fuentes</p>
                    <ol className="text-muted-foreground list-decimal space-y-1 pl-4 text-xs">
                      {fuentesListas.map((c) => {
                        const medio = nombreMedioFuente(c)
                        return (
                          <li key={c.id}>
                            {c.url ? (
                              <a href={c.url} target="_blank" rel="noreferrer" className="hover:text-foreground underline underline-offset-2">
                                {medio}
                              </a>
                            ) : (
                              <span>{medio}</span>
                            )}
                            {c.titulo && medio && c.titulo !== medio ? `: ${c.titulo}` : ""}
                            {c.id === fuentePrincipal ? " (origen de la noticia)" : ""}
                          </li>
                        )
                      })}
                    </ol>
                  </footer>
                ) : null}
              </article>
            </div>
          </TabsContent>
        </Tabs>

        {/* --------------------------------------------------- BARRA INFERIOR */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge variant="secondary">{palabrasCuerpo} palabras</Badge>
            {palabrasCuerpo > 0 && (palabrasCuerpo < 250 || palabrasCuerpo > 400) ? (
              <Badge variant="outline" className="border-amber-400 text-amber-700 dark:text-amber-400">
                Guía IA: 250–400 palabras
              </Badge>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {puedeEliminar ? (
              <Button
                type="button"
                size="sm"
                variant={confirmarEliminar ? "destructive" : "ghost"}
                disabled={eliminando || guardando !== null}
                onClick={onEliminar}
              >
                {eliminando ? <Loader2Icon className="size-3.5 animate-spin" /> : <Trash2Icon className="size-3.5" />}
                {confirmarEliminar ? "Confirmar eliminación" : "Eliminar borrador"}
              </Button>
            ) : null}

            {!yaRedactada ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={guardando !== null || eliminando}
                  onClick={() => onGuardar("borrador")}
                >
                  {guardando === "borrador" ? <Loader2Icon className="size-3.5 animate-spin" /> : <SaveIcon className="size-3.5" />}
                  Guardar borrador
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={guardando !== null || eliminando}
                  onClick={() => onGuardar("redactada")}
                >
                  {guardando === "redactada" ? <Loader2Icon className="size-3.5 animate-spin" /> : <SendIcon className="size-3.5" />}
                  Terminar y pasar a Redactadas
                </Button>
              </>
            ) : (
              <Button
                type="button"
                size="sm"
                disabled={guardando !== null}
                onClick={() => onGuardar("redactada")}
              >
                {guardando === "redactada" ? <Loader2Icon className="size-3.5 animate-spin" /> : <SaveIcon className="size-3.5" />}
                {yaEnWeb ? "Guardar y actualizar en la web" : "Guardar cambios"}
              </Button>
            )}
          </div>
        </div>
      </DialogContent>
  )
}

function SelectorFuentesBloque({
  fuentes,
  seleccionadas,
  onToggle,
}: {
  fuentes: FuenteManual[]
  seleccionadas: string[]
  onToggle: (id: string) => void
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5 pt-1">
      <span className="text-muted-foreground text-[11px]">Fuentes del bloque:</span>
      {fuentes.map((f) => {
        const activa = seleccionadas.includes(f.id)
        return (
          <button
            key={f.id}
            type="button"
            onClick={() => onToggle(f.id)}
            className={`rounded border px-2 py-0.5 text-[11px] transition-colors ${
              activa
                ? "border-primary bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent"
            }`}
          >
            {f.id}
            {f.medio ? ` · ${f.medio}` : ""}
          </button>
        )
      })}
    </div>
  )
}

function PreviewRefs({ ids, fuentes }: { ids: string[]; fuentes: FuenteManual[] }) {
  const encontradas = ids
    .map((id) => fuentes.find((x) => x.id === id))
    .filter((f): f is FuenteManual => Boolean(f))
  if (encontradas.length === 0) return null
  const primera = encontradas[0]
  const nombre = nombreMedioFuente(primera)
  if (!nombre) return null
  const texto = encontradas.length > 1 ? `${nombre} +${encontradas.length - 1}` : nombre
  return (
    <p className="mt-1 flex flex-wrap gap-1 font-sans">
      {primera.url ? (
        <a
          href={primera.url}
          target="_blank"
          rel="noreferrer"
          className="bg-muted text-muted-foreground hover:text-foreground inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px] transition-colors"
        >
          {texto}
        </a>
      ) : (
        <span className="bg-muted text-muted-foreground inline-flex items-center rounded-full px-2.5 py-0.5 text-[11px]">
          {texto}
        </span>
      )}
    </p>
  )
}
