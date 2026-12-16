import { ImageResponse } from "next/og"

import { cargarFuente } from "./fonts"
import { ALTO, ANCHO, type Estilo } from "./theme"

/**
 * Laminas para recursos propios de noticias creadas manualmente.
 *
 * - Imagenes: formato inspirado en Ultima Hora Colombia sobre fondo blanco
 *   (1080x1350), barra superior de marca, logo arriba a la derecha, imagen
 *   centrada respetando su proporcion original sin recortar (sirve igual para
 *   fotos horizontales, verticales o capturas de comunicados/X) y la bajada de
 *   marca abajo: "Actualidad, datos y tendencias del agro."
 * - Videos: overlay transparente (1080x1350) que ffmpeg superpone sobre el
 *   video encuadrado en 4:5 con fondo difuminado (horizontal o vertical), con
 *   el logo de la marca a un lado y credito opcional arriba a la derecha.
 */

export type RecursoRed = {
  id: string
  tipo: "imagen" | "video"
  url: string
  nombre?: string
  credito?: string | null
  ancho?: number | null
  alto?: number | null
}

export const LEMA_MARCA = "Actualidad, datos y tendencias del agro."

const VERDE = "#2BB673"

function acentoDe(estilo: Estilo): string {
  const hex = estilo.paleta.acento.replace("#", "")
  if (hex.length !== 6) return VERDE
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return Math.max(r, g, b) - Math.min(r, g, b) < 40 ? VERDE : estilo.paleta.acento
}

const pagina = (n: number, total: number) =>
  `${String(n).padStart(2, "0")} / ${String(total).padStart(2, "0")}`

/**
 * Dibuja un slide de imagen propia en 1080x1350: fondo blanco, barra de acento,
 * logo arriba, imagen ajustada a su proporcion sin recorte y lema abajo.
 */
export async function renderRecursoImagen(opciones: {
  /** Data URI de la imagen ya descargada y orientada. */
  imagen: string
  anchoImg: number
  altoImg: number
  credito?: string | null
  logoOscuro: string | null
  logoClaro?: string | null
  n: number
  total: number
  estilo: Estilo
  lema?: string
}): Promise<Buffer> {
  const { imagen, anchoImg, altoImg, credito, logoOscuro, logoClaro, n, total, estilo } = opciones
  const acento = acentoDe(estilo)
  const logo = logoOscuro ?? logoClaro ?? null
  const lema = (opciones.lema ?? LEMA_MARCA).trim()
  const fuentes = await cargarFuente(estilo.fuente)

  // Area maxima disponible para la imagen dentro del lienzo 1080x1350:
  // margen lateral 64px -> ancho max 952px; entre cabecera (~165px) y pie (~145px) -> alto max 960px.
  const MAX_W = 952
  const MAX_H = credito?.trim() ? 920 : 960
  const proporcion = Math.max(0.2, Math.min(5, anchoImg / Math.max(1, altoImg)))

  let w = MAX_W
  let h = Math.round(w / proporcion)
  if (h > MAX_H) {
    h = MAX_H
    w = Math.round(h * proporcion)
  }

  const res = new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          width: ANCHO,
          height: ALTO,
          background: "#FFFFFF",
          color: "#0F172A",
          fontFamily: estilo.fuente,
          padding: "40px 64px 48px",
        }}
      >
        {/* Barra superior de acento */}
        <div
          style={{
            display: "flex",
            width: "100%",
            height: 7,
            borderRadius: 999,
            background: acento,
          }}
        />

        {/* Cabecera: numeracion discreta a la izquierda y logo a la derecha */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginTop: 26,
            height: 62,
          }}
        >
          <div style={{ display: "flex", fontSize: 24, fontWeight: 600, color: "#94A3B8", letterSpacing: 1.5 }}>
            {estilo.mostrarPaginacion && total > 1 ? pagina(n, total) : ""}
          </div>
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text
            <img src={logo} style={{ height: 54, width: 280, objectFit: "contain", objectPosition: "right" }} />
          ) : (
            <div style={{ display: "flex" }} />
          )}
        </div>

        {/* Zona central: imagen respetando proporcion original */}
        <div
          style={{
            display: "flex",
            flex: 1,
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <div
            style={{
              display: "flex",
              width: w,
              height: h,
              borderRadius: 14,
              overflow: "hidden",
              border: "1px solid #EAEAEA",
              boxShadow: "0 12px 36px rgba(15, 23, 42, 0.08)",
              background: "#FFFFFF",
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
            <img src={imagen} style={{ width: w, height: h, objectFit: "cover" }} />
          </div>

          {credito?.trim() ? (
            <div
              style={{
                display: "flex",
                width: w,
                justifyContent: "flex-end",
                marginTop: 12,
                fontSize: 18,
                color: "#737373",
              }}
            >
              {`Foto: ${credito.trim().slice(0, 60)}`}
            </div>
          ) : null}
        </div>

        {/* Pie: descripcion de la marca centrada */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            paddingTop: 18,
          }}
        >
          <div
            style={{
              display: "flex",
              fontSize: 27,
              fontWeight: 600,
              color: acento,
              letterSpacing: -0.2,
              textAlign: "center",
            }}
          >
            {lema}
          </div>
        </div>
      </div>
    ),
    { width: ANCHO, height: ALTO, fonts: fuentes }
  )

  return Buffer.from(await res.arrayBuffer())
}

/** Calcula el ancho real del logo para una altura dada, evitando cajas vacias al lado. */
async function anchoLogo(dataUri: string | null, alto: number, maxAncho: number): Promise<number> {
  if (!dataUri) return maxAncho
  try {
    const sharp = (await import("sharp")).default
    const b64 = dataUri.split(",")[1]
    if (!b64) return maxAncho
    const meta = await sharp(Buffer.from(b64, "base64")).metadata()
    if (!meta.width || !meta.height) return maxAncho
    return Math.max(40, Math.min(maxAncho, Math.round((meta.width / meta.height) * alto)))
  } catch {
    return maxAncho
  }
}

/**
 * Capa PNG transparente (1080x1350) que se estampa sobre el video encuadrado
 * en 4:5: logo de la marca a un lado (arriba a la izquierda) y credito opcional
 * arriba a la derecha, igual que en las referencias de video.
 */
export async function renderOverlayVideo(opciones: {
  logoClaro: string | null
  logoOscuro?: string | null
  credito?: string | null
  estilo: Estilo
  lema?: string
}): Promise<Buffer> {
  const { logoClaro, logoOscuro, credito, estilo } = opciones
  const acento = acentoDe(estilo)
  const logo = logoClaro ?? logoOscuro ?? null
  const lema = (opciones.lema ?? LEMA_MARCA).trim()
  const [fuentes, logoAncho] = await Promise.all([cargarFuente(estilo.fuente), anchoLogo(logo, 48, 220)])

  const res = new ImageResponse(
    (
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          width: ANCHO,
          height: ALTO,
          background: "transparent",
          fontFamily: estilo.fuente,
          padding: "40px 44px 44px",
        }}
      >
        {/* Fila superior: logo en pastilla lateral izquierda + credito opcional a la derecha */}
        <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", width: "100%" }}>
          {logo ? (
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 12,
                background: "rgba(10, 10, 10, 0.62)",
                borderRadius: 16,
                padding: "12px 20px 12px 14px",
                border: "1px solid rgba(255, 255, 255, 0.14)",
              }}
            >
              <div style={{ display: "flex", width: 6, height: 46, borderRadius: 6, background: acento }} />
              {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text */}
              <img src={logo} style={{ height: 48, width: logoAncho, objectFit: "contain", objectPosition: "left" }} />
            </div>
          ) : (
            <div style={{ display: "flex" }} />
          )}

          {credito?.trim() ? (
            <div
              style={{
                display: "flex",
                background: "rgba(10, 10, 10, 0.55)",
                color: "#FFFFFF",
                fontSize: 22,
                fontWeight: 500,
                padding: "10px 18px",
                borderRadius: 10,
                letterSpacing: 0.2,
              }}
            >
              {`Video / ${credito.trim().slice(0, 48)}`}
            </div>
          ) : null}
        </div>

        {/* Pie sutil con el lema sobre velo ligero para legibilidad */}
        <div style={{ display: "flex", justifyContent: "center", width: "100%" }}>
          <div
            style={{
              display: "flex",
              background: "rgba(10, 10, 10, 0.52)",
              color: "#FFFFFF",
              fontSize: 22,
              fontWeight: 500,
              padding: "10px 24px",
              borderRadius: 999,
              border: "1px solid rgba(255, 255, 255, 0.14)",
            }}
          >
            {lema}
          </div>
        </div>
      </div>
    ),
    { width: ANCHO, height: ALTO, fonts: fuentes }
  )

  return Buffer.from(await res.arrayBuffer())
}

/**
 * Compone un frame de video (horizontal o vertical) en 1080x1350 con fondo
 * difuminado + overlay de marca (util para miniaturas y vistas previas rapidas).
 */
export async function renderFrameVideoPreview(opciones: {
  frameBuffer: Buffer
  logoClaro: string | null
  logoOscuro?: string | null
  credito?: string | null
  estilo: Estilo
}): Promise<Buffer> {
  const sharp = (await import("sharp")).default
  const { frameBuffer, logoClaro, logoOscuro, credito, estilo } = opciones

  const fondo = await sharp(frameBuffer)
    .rotate()
    .resize(ANCHO, ALTO, { fit: "cover", position: "centre" })
    .blur(26)
    .modulate({ brightness: 0.85, saturation: 0.92 })
    .png()
    .toBuffer()

  const frente = await sharp(frameBuffer)
    .rotate()
    .resize(ANCHO, ALTO, { fit: "inside" })
    .png()
    .toBuffer()

  const overlay = await renderOverlayVideo({ logoClaro, logoOscuro, credito, estilo })

  return sharp(fondo)
    .composite([
      { input: frente, gravity: "centre" },
      { input: overlay, top: 0, left: 0 },
    ])
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer()
}
