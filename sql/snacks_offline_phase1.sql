-- Fase 1 PWA Checua: idempotencia de ventas y consumos de snacks
-- Id de operacion generado localmente en iPhone/Android. Una unica aplicacion
-- remota por id, incluso si el navegador pierde la confirmacion y reintenta.
CREATE TABLE IF NOT EXISTS public.snack_offline_operacion (
  id_operacion uuid PRIMARY KEY,
  user_id uuid NOT NULL,
  tipo text NOT NULL CHECK(tipo IN ('venta','consumo')),
  ubicacion text NOT NULL CHECK(ubicacion IN ('taquilla_1','enclave')),
  items jsonb NOT NULL,
  pagos jsonb,
  total_esperado numeric(12,2),
  resultado jsonb NOT NULL,
  aplicado_en timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS snack_offline_operacion_user_idx ON public.snack_offline_operacion(user_id,aplicado_en DESC);
ALTER TABLE public.snack_offline_operacion ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.snack_offline_operacion FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.registrar_operacion_snack_offline(
 p_operacion_id uuid, p_tipo text, p_items jsonb,
 p_pagos jsonb, p_ubicacion text, p_total_esperado numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public,pg_temp
AS $function$
DECLARE
 v_user uuid:=(select auth.uid());
 v_rol text;
 v_exists public.snack_offline_operacion%ROWTYPE;
 v_result jsonb;
 v_pagos jsonb;
 v_total numeric(12,2);
BEGIN
 IF v_user IS NULL THEN RAISE EXCEPTION 'Inicia sesión antes de sincronizar'; END IF;
 SELECT r.nombre INTO v_rol FROM public.usuario_roles ur
 JOIN public.roles r ON r.id_rol=ur.role_id WHERE ur.user_id=v_user LIMIT 1;
 IF v_rol NOT IN ('guia','administrador','coordinador','atencion') OR v_rol IS NULL
 THEN RAISE EXCEPTION 'Sin permisos para registrar movimientos'; END IF;
 IF p_operacion_id IS NULL OR p_tipo NOT IN ('venta','consumo') OR p_ubicacion NOT IN ('taquilla_1','enclave')
 THEN RAISE EXCEPTION 'Datos inválidos de la operación'; END IF;
 IF p_items IS NULL OR jsonb_typeof(p_items)<>'array' OR jsonb_array_length(p_items)=0
   OR jsonb_array_length(p_items)>60 THEN RAISE EXCEPTION 'Listado de productos inválido'; END IF;
 IF p_tipo='venta' AND (p_pagos IS NULL OR jsonb_typeof(p_pagos)<>'array' OR jsonb_array_length(p_pagos)=0)
 THEN RAISE EXCEPTION 'La venta necesita medios de pago'; END IF;
 v_pagos:=CASE WHEN p_tipo='venta' THEN p_pagos ELSE NULL END;
 -- El bloqueo de la clave primaria serializa solicitudes simultaneas del mismo UUID.
 -- La transaccion exterior revierte tanto el registro como cualquier venta/consumo fallido.
 INSERT INTO public.snack_offline_operacion(id_operacion,user_id,tipo,ubicacion,items,pagos,total_esperado,resultado)
 VALUES(p_operacion_id,v_user,p_tipo,p_ubicacion,p_items,v_pagos,p_total_esperado,'{}'::jsonb)
 ON CONFLICT(id_operacion) DO NOTHING;
 IF NOT FOUND THEN
  SELECT * INTO v_exists FROM public.snack_offline_operacion WHERE id_operacion=p_operacion_id FOR UPDATE;
  IF NOT FOUND OR v_exists.user_id IS DISTINCT FROM v_user OR v_exists.tipo IS DISTINCT FROM p_tipo
    OR v_exists.ubicacion IS DISTINCT FROM p_ubicacion OR v_exists.items IS DISTINCT FROM p_items
    OR v_exists.pagos IS DISTINCT FROM v_pagos OR v_exists.total_esperado IS DISTINCT FROM p_total_esperado
  THEN RAISE EXCEPTION 'Conflicto: identificador de movimiento reutilizado'; END IF;
  RETURN v_exists.resultado || jsonb_build_object('duplicado',true,'id_operacion',p_operacion_id);
 END IF;

 IF p_tipo='venta' THEN
  IF NOT public.snack_puede_vender_en(p_ubicacion) THEN
    RAISE EXCEPTION 'No tienes permiso vigente para vender en este punto'; END IF;
  -- La RPC previa confirma stock, medios de pago, precios reales y deja
  -- la venta completa en una sola transaccion.
  v_result:=public.registrar_venta_snack_multi_pago(p_items,p_pagos,p_ubicacion);
  v_total:=nullif(v_result->>'total','')::numeric;
  IF p_total_esperado IS NULL OR round(p_total_esperado,2) IS DISTINCT FROM round(v_total,2)
  THEN RAISE EXCEPTION 'El precio cambió: venta pendiente de revisión. Esperado %, actual %',
    p_total_esperado,v_total; END IF;
 ELSE
  v_result:=public.registrar_consumo_operativo_snack(p_items,p_ubicacion);
 END IF;
 v_result:=coalesce(v_result,'{}'::jsonb)||jsonb_build_object(
   'id_operacion',p_operacion_id,'duplicado',false,'tipo',p_tipo);
 UPDATE public.snack_offline_operacion SET resultado=v_result WHERE id_operacion=p_operacion_id;
 RETURN v_result;
END
$function$;
REVOKE ALL ON FUNCTION public.registrar_operacion_snack_offline(uuid,text,jsonb,jsonb,text,numeric) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.registrar_operacion_snack_offline(uuid,text,jsonb,jsonb,text,numeric) TO authenticated;
COMMENT ON FUNCTION public.registrar_operacion_snack_offline(uuid,text,jsonb,jsonb,text,numeric)
 IS 'Registro transaccional idempotente de ventas y consumos en cola offline. Validación al sincronizar del permiso, precio, medios de pago y stock.';
