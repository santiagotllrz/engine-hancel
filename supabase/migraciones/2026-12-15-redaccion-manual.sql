-- Redaccion manual de noticias: agrega el estado 'borrador' a `news_redacciones`.
--
-- Un borrador vive solo en el tablero de Redaccion (se puede editar o eliminar
-- sin disparar el envio automatico al portal ni entrar al flujo de redes). Al
-- terminarlo pasa a 'redactada' y sigue el mismo recorrido que las redactadas
-- por IA.
--
-- Es idempotente: se puede ejecutar mas de una vez sin efecto secundario.

alter table public.news_redacciones
  drop constraint if exists news_redacciones_status_check;

alter table public.news_redacciones
  add constraint news_redacciones_status_check
  check (status in ('borrador', 'pendiente', 'redactando', 'redactada', 'material_insuficiente', 'error', 'descartada'));
