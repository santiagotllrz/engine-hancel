-- Recursos propios para redes sociales en noticias creadas manualmente.
--
-- `inserto_url`: imagen opcional para el item/elemento de la portada (slide 1).
--   En noticias manuales el motor nunca busca el item en internet; usa este o
--   deja la portada sin item.
-- `recursos_redes`: lista ordenada de imagenes/videos propios (slides 2..N para
--   Instagram). Facebook sigue publicando solo la portada (slide 1).
--
-- Tanto `inserto_url` como los archivos de `recursos_redes` viven en una carpeta
-- temporal de R2 (`redaccion-recursos/<accountId>/<newsId>/`) y `limpieza.ts` los
-- elimina automaticamente en cuanto las piezas de redes se publican o descartan.
--
-- Es idempotente: se puede ejecutar mas de una vez sin efecto secundario.

alter table public.news_redacciones
  add column if not exists inserto_url text,
  add column if not exists recursos_redes jsonb;
