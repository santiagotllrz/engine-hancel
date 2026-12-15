import { NextResponse } from "next/server"

import { generarPdfNoticia, slugArchivoPdf, type DatosPdfNoticia } from "@/engine/redaccion/pdf"
import { cuentaActual } from "@/lib/accounts"

export const runtime = "nodejs"

export async function POST(request: Request) {
  try {
    await cuentaActual()
    const body = (await request.json()) as Partial<DatosPdfNoticia>
    const datos: DatosPdfNoticia = {
      titular: typeof body.titular === "string" ? body.titular : "",
      resumen: typeof body.resumen === "string" ? body.resumen : null,
      nicho: typeof body.nicho === "string" ? body.nicho : null,
      entrada: {
        parrafos: Array.isArray(body.entrada?.parrafos) ? body.entrada.parrafos.map(String) : [],
        fuentes: Array.isArray(body.entrada?.fuentes) ? body.entrada.fuentes.map(String) : [],
      },
      secciones: Array.isArray(body.secciones)
        ? body.secciones.map((s) => ({
            subtitulo: typeof s?.subtitulo === "string" ? s.subtitulo : "",
            parrafos: Array.isArray(s?.parrafos) ? s.parrafos.map(String) : [],
            fuentes: Array.isArray(s?.fuentes) ? s.fuentes.map(String) : [],
          }))
        : [],
      fuentes: Array.isArray(body.fuentes)
        ? body.fuentes.map((f) => ({
            id: typeof f?.id === "string" ? f.id : "",
            medio: typeof f?.medio === "string" ? f.medio : "",
            titulo: typeof f?.titulo === "string" ? f.titulo : "",
            url: typeof f?.url === "string" ? f.url : "",
          }))
        : [],
      fuentePrincipal: typeof body.fuentePrincipal === "string" ? body.fuentePrincipal : null,
      imagenUrl: typeof body.imagenUrl === "string" ? body.imagenUrl : null,
      imagenCredito: body.imagenCredito
        ? {
            medio: typeof body.imagenCredito.medio === "string" ? body.imagenCredito.medio : null,
            autor: typeof body.imagenCredito.autor === "string" ? body.imagenCredito.autor : null,
          }
        : null,
    }

    const pdf = await generarPdfNoticia(datos)
    const archivo = slugArchivoPdf(datos.titular)

    return new NextResponse(new Uint8Array(pdf), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${archivo}"`,
        "Cache-Control": "no-store",
      },
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : "No se pudo generar el PDF."
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
