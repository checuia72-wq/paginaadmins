-- Actualización de confirmaciones de reservas aprobadas (2026-12-04)
-- Al cambiar personas, pagos o extras el PDF original deja de ser vigente.
-- Encolar un reenvío DESPUÉS de guardar todas las entidades relacionadas.
-- La huella evita envíos dobles de la misma versión, pero permite corregir
-- inmediatamente una reserva aunque ya se haya solicitado un PDF hace 2 min.

ALTER TABLE public.reserva_pdf_reenvio
  ADD COLUMN IF NOT EXISTS huella_contenido text;

CREATE OR REPLACE FUNCTION public.rehacer_y_reenviar_pdf_reserva(p_id_reserva integer)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'net', 'pg_temp'
AS $function$
DECLARE
  v public.reserva%ROWTYPE;
  v_role text;
  v_previous timestamptz;
  v_previous_hash text;
  v_previous_request bigint;
  v_request bigint;
  v_count integer;
  v_participants jsonb;
  v_extras jsonb;
  v_plans_extra jsonb;
  v_payments jsonb;
  v_hash text;
  v_remaining numeric;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión';
  END IF;
  SELECT rr.nombre INTO v_role
  FROM public.usuario_roles u
  JOIN public.roles rr ON rr.id_rol=u.role_id
  WHERE u.user_id=auth.uid();
  IF v_role NOT IN ('administrador','atencion','coordinador') OR v_role IS NULL THEN
    RAISE EXCEPTION 'No autorizado para reenviar confirmaciones' USING ERRCODE='42501';
  END IF;

  SELECT * INTO v FROM public.reserva WHERE id_reserva=p_id_reserva FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Reserva no encontrada'; END IF;
  IF v.aprobado IS DISTINCT FROM TRUE THEN
    RAISE EXCEPTION 'La reserva no está aprobada';
  END IF;
  IF coalesce(trim(v.telefono_cliente),'')='' THEN
    RAISE EXCEPTION 'La reserva no tiene teléfono de contacto';
  END IF;

  SELECT count(*),
         coalesce(jsonb_agg(to_jsonb(p) ORDER BY p.id_participante),'[]'::jsonb)
    INTO v_count,v_participants
  FROM public.participante p WHERE p.id_reserva=p_id_reserva;
  -- Los grupos grandes pueden conservar un único participante responsable.
  IF v.cantidad_personas <= 30 AND v_count <> v.cantidad_personas THEN
    RAISE EXCEPTION
      'No se puede enviar un PDF desactualizado: la reserva registra % personas, pero se guardaron % participantes',
      v.cantidad_personas, v_count;
  END IF;

  SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY to_jsonb(a)::text),'[]'::jsonb)
    INTO v_extras FROM public.reserva_adicional a WHERE a.id_reserva=p_id_reserva;
  SELECT coalesce(jsonb_agg(to_jsonb(a) ORDER BY to_jsonb(a)::text),'[]'::jsonb)
    INTO v_plans_extra FROM public.reserva_plan_adicional a WHERE a.id_reserva=p_id_reserva;
  SELECT coalesce(jsonb_agg(to_jsonb(p) ORDER BY to_jsonb(p)::text),'[]'::jsonb)
    INTO v_payments FROM public.reserva_pago p WHERE p.id_reserva=p_id_reserva;

  v_remaining := greatest(0,coalesce(v.valor_total,0)
    -coalesce(v.valor_abonado,0)-coalesce(v.valor_saldo_pagado,0));

  v_hash := md5(jsonb_build_object(
    'id_plan',v.id_plan,'fecha_reserva',v.fecha_reserva,
    'id_hora',v.id_hora,'telefono_cliente',v.telefono_cliente,
    'guia_username',v.guia_username,'guia_telefono',v.guia_telefono,
    'cantidad_personas',v.cantidad_personas,
    'precio_unitario',v.precio_unitario,'valor_total',v.valor_total,
    'valor_abonado',v.valor_abonado,
    'valor_saldo_pagado',v.valor_saldo_pagado,
    'recargo_mina_extranjeros',v.recargo_mina_extranjeros,
    'refrigerio',v.refrigerio,'incluye_almuerzo',v.incluye_almuerzo,
    'seleccion_almuerzos',v.seleccion_almuerzos,
    'observacion',v.observacion,'participantes',v_participants,
    'adicionales',v_extras,'planes_adicionales',v_plans_extra,
    'pagos',v_payments
  )::text);

  SELECT solicitado_en,huella_contenido,request_id INTO v_previous,v_previous_hash,v_previous_request
  FROM public.reserva_pdf_reenvio WHERE id_reserva=p_id_reserva FOR UPDATE;
  -- No bloquear una corrección real hecha en los próximos dos minutos.
  IF v_previous > now()-interval '2 minutes' AND
     v_previous_hash IS NOT DISTINCT FROM v_hash THEN
    RETURN v_previous_request;
  END IF;

  SELECT net.http_post(
    url:='https://n8n-test.checua.shop/webhook/reserva-aprobada',
    headers:=jsonb_build_object('Content-Type','application/json'),
    body:=jsonb_build_object(
      'id_reserva',v.id_reserva,
      'telefono_cliente',v.telefono_cliente,
      'id_plan',v.id_plan,
      'cantidad_personas',v.cantidad_personas,
      'cantidad_participantes_registrados',v_count,
      'precio_unitario',v.precio_unitario,
      'valor_total',v.valor_total,
      'valor_abonado',v.valor_abonado,
      'valor_saldo_pagado',v.valor_saldo_pagado,
      'saldo_pendiente',v_remaining,
      'fecha_reserva',v.fecha_reserva,
      'aprobado',v.aprobado,
      'fecha_solicitud',v.fecha_solicitud,
      'fecha_aprobacion',v.fecha_aprobacion,
      'solicitud_reenvio',true,
      'huella_contenido',v_hash
    ),
    timeout_milliseconds:=30000
  ) INTO v_request;
  INSERT INTO public.reserva_pdf_reenvio
    (id_reserva,solicitado_por,solicitado_en,request_id,huella_contenido)
  VALUES(p_id_reserva,auth.uid(),now(),v_request,v_hash)
  ON CONFLICT(id_reserva) DO UPDATE
  SET solicitado_por=EXCLUDED.solicitado_por,
      solicitado_en=EXCLUDED.solicitado_en,
      request_id=EXCLUDED.request_id,
      huella_contenido=EXCLUDED.huella_contenido;

  RETURN v_request;
END;
$function$;

REVOKE ALL ON FUNCTION public.rehacer_y_reenviar_pdf_reserva(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rehacer_y_reenviar_pdf_reserva(integer)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.estado_pdf_reserva(p_id_reserva integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'storage', 'pg_temp'
AS $function$
DECLARE
  v_role text;
  v_change_time timestamptz;
  v_file_time timestamptz;
  v_request_time timestamptz;
  v_request_id bigint;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Debes iniciar sesión' USING ERRCODE='42501'; END IF;
  SELECT rr.nombre INTO v_role
  FROM public.usuario_roles u JOIN public.roles rr ON rr.id_rol=u.role_id
  WHERE u.user_id=auth.uid();
  IF v_role NOT IN ('administrador','atencion','coordinador') OR v_role IS NULL THEN
    RAISE EXCEPTION 'No autorizado para consultar PDFs' USING ERRCODE='42501';
  END IF;
  IF NOT EXISTS(SELECT 1 FROM public.reserva WHERE id_reserva=p_id_reserva) THEN
    RAISE EXCEPTION 'Reserva no encontrada';
  END IF;
  SELECT updated_at INTO v_file_time
  FROM storage.objects
  WHERE bucket_id='reservas-pdf' AND name='Reserva_'||p_id_reserva||'.pdf'
  ORDER BY updated_at DESC LIMIT 1;
  SELECT solicitado_en,request_id INTO v_request_time,v_request_id
  FROM public.reserva_pdf_reenvio WHERE id_reserva=p_id_reserva;
  SELECT max(fecha) INTO v_change_time
  FROM public.actividad_sistema
  WHERE registro_id=p_id_reserva::text
    AND tabla IN ('reserva','participante','reserva_pago','reserva_adicional','reserva_plan_adicional')
    AND cambios <> '{}'::jsonb;
  RETURN jsonb_build_object(
    'disponible', v_file_time IS NOT NULL
      AND (v_request_time IS NULL OR v_file_time >= v_request_time)
      AND (v_change_time IS NULL OR v_file_time >= v_change_time),
    'cambios_sin_pdf', v_change_time > v_file_time,
    'tiene_archivo',v_file_time IS NOT NULL,
    'pendiente_generacion', v_request_time IS NOT NULL
      AND (v_file_time IS NULL OR v_file_time < v_request_time),
    'generado_en', v_file_time,
    'solicitado_en',v_request_time,
    'request_id',v_request_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.estado_pdf_reserva(integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.estado_pdf_reserva(integer)
  TO authenticated;
