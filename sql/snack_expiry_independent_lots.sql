-- Allow independent physical lots with the same expiration date.
CREATE INDEX IF NOT EXISTS idx_snack_lote_vencimiento_activo_busqueda ON public.snack_lote_vencimiento (id_producto,codigo_ubicacion,fecha_vencimiento) WHERE cantidad_actual > 0;
DROP INDEX IF EXISTS public.idx_snack_lote_vencimiento_activo_unico;

CREATE OR REPLACE FUNCTION public.admin_guardar_lote_vencimiento_snack(p_id_lote_vencimiento bigint, p_id_producto bigint, p_ubicacion text, p_fecha_vencimiento date, p_cantidad_actual integer, p_observacion text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_role TEXT := '';
  v_email TEXT := '';
  v_stock INTEGER := 0;
  v_otros_lotes INTEGER := 0;
  v_id BIGINT;
  v_cantidad_anterior integer := 0;
BEGIN

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.';
  END IF;

  SELECT COALESCE(MAX(r.nombre), '')
  INTO v_role
  FROM public.usuario_roles ur
  INNER JOIN public.roles r
    ON r.id_rol = ur.role_id
  WHERE ur.user_id = v_user_id;

  IF v_role <> 'administrador' THEN
    RAISE EXCEPTION
      'Solo un administrador puede registrar fechas de vencimiento.';
  END IF;

  IF p_id_producto IS NULL OR p_id_producto <= 0 THEN
    RAISE EXCEPTION 'Selecciona un producto válido.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.snack_producto p
    WHERE p.id_producto = p_id_producto
      AND p.activo = TRUE
  ) THEN
    RAISE EXCEPTION 'El producto seleccionado no existe o está inactivo.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.snack_ubicacion u
    WHERE u.codigo = p_ubicacion
      AND u.activo = TRUE
  ) THEN
    RAISE EXCEPTION 'El punto de inventario no es válido.';
  END IF;

  IF p_fecha_vencimiento IS NULL THEN
    RAISE EXCEPTION 'La fecha de vencimiento es obligatoria.';
  END IF;

  IF p_cantidad_actual IS NULL
     OR p_cantidad_actual <= 0 THEN
    RAISE EXCEPTION
      'La cantidad del lote debe ser mayor a cero.';
  END IF;

  -- Serialize changes to expiry lots for the same product/location.
  SELECT i.cantidad INTO v_stock
  FROM public.snack_inventario_ubicacion i
  WHERE i.id_producto = p_id_producto AND i.codigo_ubicacion = p_ubicacion
  FOR UPDATE;
  v_stock := COALESCE(v_stock, 0);

  SELECT COALESCE(SUM(l.cantidad_actual),0)::integer INTO v_otros_lotes
  FROM public.snack_lote_vencimiento l
  WHERE l.id_producto=p_id_producto AND l.codigo_ubicacion=p_ubicacion
    AND l.cantidad_actual>0 AND l.id_lote_vencimiento IS DISTINCT FROM p_id_lote_vencimiento;

  -- Allow correcting existing overallocated lots downward without increasing the discrepancy.
  SELECT COALESCE(MAX(l.cantidad_actual),0) INTO v_cantidad_anterior
  FROM public.snack_lote_vencimiento l
  WHERE l.id_lote_vencimiento=p_id_lote_vencimiento
    AND l.id_producto=p_id_producto AND l.codigo_ubicacion=p_ubicacion;

  IF v_otros_lotes + p_cantidad_actual > v_stock
     AND NOT (v_cantidad_anterior > 0 AND p_cantidad_actual < v_cantidad_anterior) THEN
    RAISE EXCEPTION 'Los lotes suman % unidades y el stock del punto es %. Ajusta primero las cantidades de los lotes existentes según el conteo físico.', v_otros_lotes+p_cantidad_actual, v_stock;
  END IF;

  SELECT COALESCE(MAX(u.email), '')
  INTO v_email
  FROM auth.users u
  WHERE u.id = v_user_id;

  IF p_id_lote_vencimiento IS NULL THEN

    INSERT INTO public.snack_lote_vencimiento (
      id_producto,
      codigo_ubicacion,
      fecha_vencimiento,
      cantidad_inicial,
      cantidad_actual,
      observacion,
      registrado_por,
      registrado_email
    )
    VALUES (
      p_id_producto,
      p_ubicacion,
      p_fecha_vencimiento,
      p_cantidad_actual,
      p_cantidad_actual,
      TRIM(COALESCE(p_observacion, '')),
      v_user_id,
      v_email
    )
    RETURNING id_lote_vencimiento
    INTO v_id;

  ELSE

    UPDATE public.snack_lote_vencimiento
    SET
      id_producto = p_id_producto,
      codigo_ubicacion = p_ubicacion,
      fecha_vencimiento = p_fecha_vencimiento,
      cantidad_inicial =
        GREATEST(cantidad_inicial, p_cantidad_actual),
      cantidad_actual = p_cantidad_actual,
      observacion = TRIM(COALESCE(p_observacion, '')),
      updated_at = NOW(),
      cerrado_at = NULL,
      cerrado_por = NULL
    WHERE id_lote_vencimiento = p_id_lote_vencimiento;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'El lote indicado no existe.';
    END IF;

    v_id := p_id_lote_vencimiento;

  END IF;

  RETURN jsonb_build_object(
    'id_lote_vencimiento', v_id,
    'id_producto', p_id_producto,
    'ubicacion', p_ubicacion,
    'fecha_vencimiento', p_fecha_vencimiento,
    'cantidad_actual', p_cantidad_actual
  );
END;
$function$;

CREATE OR REPLACE FUNCTION public.coordinador_guardar_lote_vencimiento_snack(p_id_lote_vencimiento bigint, p_id_producto bigint, p_ubicacion text, p_fecha_vencimiento date, p_cantidad_actual integer, p_observacion text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_user_id UUID := auth.uid();
  v_id_lote BIGINT;
  v_stock integer := 0;
  v_otros_lotes integer := 0;
  v_cantidad_anterior integer := 0;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Debes iniciar sesión.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.usuario_roles ur
    INNER JOIN public.roles r
      ON r.id_rol = ur.role_id
    WHERE ur.user_id = v_user_id
      AND r.nombre = 'coordinador'
  ) THEN
    RAISE EXCEPTION 'Solo Coordinación puede usar esta función.';
  END IF;

  IF p_id_producto IS NULL THEN
    RAISE EXCEPTION 'Selecciona un producto.';
  END IF;

  IF p_fecha_vencimiento IS NULL THEN
    RAISE EXCEPTION 'Selecciona la fecha de vencimiento.';
  END IF;

  IF COALESCE(p_cantidad_actual, 0) <= 0 THEN
    RAISE EXCEPTION 'La cantidad debe ser mayor a cero.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.snack_producto
    WHERE id_producto = p_id_producto
  ) THEN
    RAISE EXCEPTION 'El producto seleccionado no existe.';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.snack_ubicacion
    WHERE codigo = p_ubicacion
  ) THEN
    RAISE EXCEPTION 'El punto de inventario seleccionado no existe.';
  END IF;

  -- Serialize changes to expiry lots for the same product/location.
  SELECT i.cantidad INTO v_stock
  FROM public.snack_inventario_ubicacion i
  WHERE i.id_producto = p_id_producto AND i.codigo_ubicacion = p_ubicacion
  FOR UPDATE;
  v_stock := COALESCE(v_stock, 0);

  SELECT COALESCE(SUM(l.cantidad_actual),0)::integer INTO v_otros_lotes
  FROM public.snack_lote_vencimiento l
  WHERE l.id_producto=p_id_producto AND l.codigo_ubicacion=p_ubicacion
    AND l.cantidad_actual>0 AND l.id_lote_vencimiento IS DISTINCT FROM p_id_lote_vencimiento;

  -- Allow correcting existing overallocated lots downward without increasing the discrepancy.
  SELECT COALESCE(MAX(l.cantidad_actual),0) INTO v_cantidad_anterior
  FROM public.snack_lote_vencimiento l
  WHERE l.id_lote_vencimiento=p_id_lote_vencimiento
    AND l.id_producto=p_id_producto AND l.codigo_ubicacion=p_ubicacion;

  IF v_otros_lotes + p_cantidad_actual > v_stock
     AND NOT (v_cantidad_anterior > 0 AND p_cantidad_actual < v_cantidad_anterior) THEN
    RAISE EXCEPTION 'Los lotes suman % unidades y el stock del punto es %. Ajusta primero las cantidades de los lotes existentes según el conteo físico.', v_otros_lotes+p_cantidad_actual, v_stock;
  END IF;

  IF p_id_lote_vencimiento IS NULL THEN

    INSERT INTO public.snack_lote_vencimiento (
      id_producto,
      codigo_ubicacion,
      fecha_vencimiento,
      cantidad_inicial,
      cantidad_actual,
      observacion
    )
    VALUES (
      p_id_producto,
      p_ubicacion,
      p_fecha_vencimiento,
      p_cantidad_actual,
      p_cantidad_actual,
      COALESCE(TRIM(p_observacion), '')
    )
    RETURNING id_lote_vencimiento
    INTO v_id_lote;

  ELSE

    UPDATE public.snack_lote_vencimiento
    SET
      id_producto = p_id_producto,
      codigo_ubicacion = p_ubicacion,
      fecha_vencimiento = p_fecha_vencimiento,
      cantidad_inicial = GREATEST(cantidad_inicial, p_cantidad_actual),
      cantidad_actual = p_cantidad_actual,
      observacion = COALESCE(TRIM(p_observacion), ''),
      updated_at = NOW()
    WHERE id_lote_vencimiento = p_id_lote_vencimiento
    RETURNING id_lote_vencimiento
    INTO v_id_lote;

    IF v_id_lote IS NULL THEN
      RAISE EXCEPTION 'El lote seleccionado no existe.';
    END IF;

  END IF;

  RETURN jsonb_build_object(
    'ok', TRUE,
    'id_lote_vencimiento', v_id_lote
  );
END;
$function$;
