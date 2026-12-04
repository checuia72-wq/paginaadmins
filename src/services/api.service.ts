import { supabase } from "../lib/supabase";

function getClient() {
  if (!supabase) throw new Error("Supabase no está configurado");
  return supabase;
}

/* ─── PLANES ─────────────────────────────────────────────── */

export async function getPlanes() {
  const { data, error } = await getClient()
    .from("plan")
    .select(`*, plan_fechas (*), plan_horas (*)`)
    .order("id_plan", { ascending: true });
  if (error) throw error;
  return data ?? [];
}

export async function createPlan(payload: any) {
  const { plan_fechas, plan_horas, ...rawPlanData } = payload;
  const planData = sanitizePlanData(rawPlanData);
  const { data: plan, error: planError } = await getClient().from("plan").insert(planData).select().single();
  if (planError) throw planError;

  if (plan_fechas?.length) {
    const { error } = await getClient()
      .from("plan_fechas")
      .insert(plan_fechas.map((f: any) => ({ fecha: f.fecha, id_plan: plan.id_plan })));
    if (error) throw error;
  }

  if (plan_horas?.length) {
    const { error } = await getClient()
      .from("plan_horas")
      .insert(plan_horas.map((h: any) => ({ hora: h.hora, id_plan: plan.id_plan })));
    if (error) throw error;
  }

  return plan;
}

type PlanFechaInput = { id_fecha?: number; fecha: string };
type PlanHoraInput = { id_hora?: number; hora: string };

function sanitizePlanData(raw: Record<string, any>) {
  const allowed = [
    "nombre_plan",
    "codigo_plan",
    "precio_plan",
    "descripcion_basica",
    "descripcion_detallada",
    "imagen_url",
    "numero_plan",
    "tipo_fecha",
    "tipo_hora",
    "id_plan_padre",
    "es_grupo",
    "activo",
  ] as const;

  const clean: Record<string, any> = {};
  for (const key of allowed) {
    if (Object.prototype.hasOwnProperty.call(raw, key) && raw[key] !== undefined) {
      clean[key] = raw[key];
    }
  }
  return clean;
}

async function syncPlanFechas(idPlan: number, incoming: PlanFechaInput[] = [], preserveWhenEmpty = false) {
  const db = getClient();
  const { data: existing, error } = await db
    .from("plan_fechas")
    .select("id_fecha,id_plan,fecha")
    .eq("id_plan", idPlan)
    .order("id_fecha", { ascending: true });
  if (error) throw error;

  const current = existing ?? [];
  const validIncoming = incoming.filter((f) => String(f?.fecha ?? "").trim());
  if (preserveWhenEmpty && validIncoming.length === 0) return;

  const currentById = new Map(current.map((row: any) => [Number(row.id_fecha), row]));
  const currentByFecha = new Map(current.map((row: any) => [String(row.fecha), row]));
  const resolved = validIncoming.map((f) => {
    const byId = f.id_fecha != null ? currentById.get(Number(f.id_fecha)) : null;
    const byFecha = currentByFecha.get(String(f.fecha));
    return { ...f, existing: byId ?? byFecha ?? null };
  });

  const idsToKeep = new Set<number>();
  const idsChanging = new Set<number>();
  for (const item of resolved) {
    if (item.existing) {
      const id = Number(item.existing.id_fecha);
      idsToKeep.add(id);
      if (String(item.existing.fecha) !== String(item.fecha)) idsChanging.add(id);
    }
  }

  const idsToDelete = current.map((row: any) => Number(row.id_fecha)).filter((id: number) => !idsToKeep.has(id));
  const protectedIds = [...new Set([...idsChanging, ...idsToDelete])];
  if (protectedIds.length) {
    const { data: refs, error: refsError } = await db.from("reserva").select("id_reserva,id_fecha,codigo_reserva").in("id_fecha", protectedIds).limit(1);
    if (refsError) throw refsError;
    if (refs?.length) throw new Error(`No se puede cambiar o eliminar una fecha que ya está usada por la reserva ${refs[0].codigo_reserva || `#${refs[0].id_reserva}`}. Puedes agregar fechas nuevas sin eliminar la fecha ya reservada.`);
  }

  for (const item of resolved) {
    if (item.existing) {
      if (String(item.existing.fecha) !== String(item.fecha)) {
        const { error: updateError } = await db.from("plan_fechas").update({ fecha: item.fecha }).eq("id_fecha", item.existing.id_fecha);
        if (updateError) throw updateError;
      }
    } else {
      const { error: insertError } = await db.from("plan_fechas").insert({ id_plan: idPlan, fecha: item.fecha });
      if (insertError) throw insertError;
    }
  }
  if (idsToDelete.length) {
    const { error: deleteError } = await db.from("plan_fechas").delete().in("id_fecha", idsToDelete);
    if (deleteError) throw deleteError;
  }
}

async function syncPlanHoras(idPlan: number, incoming: PlanHoraInput[] = [], preserveWhenEmpty = false) {
  const db = getClient();
  const { data: existing, error } = await db.from("plan_horas").select("id_hora,id_plan,hora").eq("id_plan", idPlan).order("id_hora", { ascending: true });
  if (error) throw error;

  const current = existing ?? [];
  const normalizeHora = (v: unknown) => String(v ?? "").slice(0, 5);
  const validIncoming = incoming.filter((h) => normalizeHora(h?.hora));
  if (preserveWhenEmpty && validIncoming.length === 0) return;

  const currentById = new Map(current.map((row: any) => [Number(row.id_hora), row]));
  const currentByHora = new Map(current.map((row: any) => [normalizeHora(row.hora), row]));
  const resolved = validIncoming.map((h) => {
    const byId = h.id_hora != null ? currentById.get(Number(h.id_hora)) : null;
    const byHora = currentByHora.get(normalizeHora(h.hora));
    return { ...h, hora: normalizeHora(h.hora), existing: byId ?? byHora ?? null };
  });

  const idsToKeep = new Set<number>();
  const idsChanging = new Set<number>();
  for (const item of resolved) {
    if (item.existing) {
      const id = Number(item.existing.id_hora);
      idsToKeep.add(id);
      if (normalizeHora(item.existing.hora) !== item.hora) idsChanging.add(id);
    }
  }

  const idsToDelete = current.map((row: any) => Number(row.id_hora)).filter((id: number) => !idsToKeep.has(id));
  const protectedIds = [...new Set([...idsChanging, ...idsToDelete])];
  if (protectedIds.length) {
    const { data: refs, error: refsError } = await db.from("reserva").select("id_reserva,id_hora,codigo_reserva").in("id_hora", protectedIds).limit(1);
    if (refsError) throw refsError;
    if (refs?.length) throw new Error(`No se puede cambiar o eliminar una hora que ya está usada por la reserva ${refs[0].codigo_reserva || `#${refs[0].id_reserva}`}. Puedes agregar horarios nuevos sin eliminar el horario ya reservado.`);
  }

  for (const item of resolved) {
    if (item.existing) {
      if (normalizeHora(item.existing.hora) !== item.hora) {
        const { error: updateError } = await db.from("plan_horas").update({ hora: item.hora }).eq("id_hora", item.existing.id_hora);
        if (updateError) throw updateError;
      }
    } else {
      const { error: insertError } = await db.from("plan_horas").insert({ id_plan: idPlan, hora: item.hora });
      if (insertError) throw insertError;
    }
  }
  if (idsToDelete.length) {
    const { error: deleteError } = await db.from("plan_horas").delete().in("id_hora", idsToDelete);
    if (deleteError) throw deleteError;
  }
}

export async function updatePlan(id: number, payload: any) {
  const { plan_fechas = [], plan_horas = [], ...rawPlanData } = payload;
  const planData = sanitizePlanData(rawPlanData);
  const preserveFechas = planData.tipo_fecha === "cualquier_dia";
  const preserveHoras = planData.tipo_hora === "sin_hora";

  const { data: rows, error: planError } = await getClient().from("plan").update(planData).eq("id_plan", id).select();
  if (planError) throw planError;
  if (!rows?.length) throw new Error("No se pudo actualizar el plan. Verifica permisos de edición.");

  await syncPlanFechas(id, plan_fechas, preserveFechas);
  await syncPlanHoras(id, plan_horas, preserveHoras);
  return rows[0];
}

export async function deletePlan(id: number) {
  const { error } = await getClient().from("plan").delete().eq("id_plan", id);
  if (error) throw error;
}

/* ─── CLIENTES ───────────────────────────────────────────── */
export async function getClientes(){
  const db=getClient();
  const [{data,error},{data:identidades,error:identidadesError}]=await Promise.all([
    db.from("cliente").select("telefono, atencion_humana, bot_habilitado, estado_atencion, fecha_estado_atencion, ultima_interaccion_cliente, alerta_atencion_pendiente, etapaconversacion, id_plan").order("telefono",{ascending:true}),
    db.from("whatsapp_identidades").select("telefono, username, nombre_perfil, bsuid")
  ]);
  if(error)throw error;
  if(identidadesError) console.warn("No se pudieron consultar identidades WhatsApp",identidadesError);
  const normalize=(v:string|null|undefined)=>String(v??"").replace(/\D/g,"").slice(-10);
  const identityByPhone=new Map<string,{username:string|null;nombre_perfil:string|null;bsuid:string|null}>();
  for(const row of identidades??[]){
    if(row.telefono) identityByPhone.set(normalize(row.telefono),row);
  }
  return (data??[]).map(c=>({...c,identidad:identityByPhone.get(normalize(c.telefono))??null}));
}
export async function asegurarClienteReserva(telefono: string, idPlan: number) {
  const { error } = await getClient().from("cliente").upsert({
    telefono,
    atencion_humana: true,
    etapaconversacion: "saludo",
    id_plan: idPlan,
  }, { onConflict: "telefono", ignoreDuplicates: true });
  if (error) throw error;
}

export async function createCliente(payload:any){const{data,error}=await getClient().from("cliente").insert(payload).select().single();if(error)throw error;return data}
export async function updateCliente(telefono:string,payload:any){const{data,error}=await getClient().from("cliente").update(payload).eq("telefono",telefono).select().single();if(error)throw error;return data}
export async function deleteCliente(telefono:string){const{error}=await getClient().from("cliente").delete().eq("telefono",telefono);if(error)throw error}

/* ─── RESERVAS ───────────────────────────────────────────── */
const pendingLargeGroupCounts = new Map<number, number>();

export async function getReservas() {
  const db = getClient();

  // La reserva se consulta primero sin joins embebidos. Así una relación, RLS
  // secundaria o cambio de esquema en Planes nunca hace desaparecer la tabla.
  const { data: reservas, error } = await db.from("reserva").select(`
    id_reserva, codigo_reserva, fecha_solicitud, fecha_aprobacion, fecha_reserva, telefono_cliente,
    id_plan, id_fecha, id_hora, cantidad_personas, aprobado,
    aprobado_por_user_id, aprobado_por_username, aprobado_por_email,
    precio_unitario, valor_total, valor_abonado, valor_saldo_pagado,
    recargo_mina_extranjeros, cantidad_extranjeros_mina,
    mina, refrigerio, restaurante, observacion, metodo_pago_abono, metodo_pago_saldo,
    id_codigo_operativo, incluye_almuerzo, estado_operativo, motivo_estado_operativo, estado_operativo_at
  `).order("id_reserva", { ascending: false });
  if (error) throw error;

  const rows = reservas ?? [];
  if (!rows.length) return [];

  const planIds = [...new Set(rows.map((r: any) => Number(r.id_plan)).filter(Number.isFinite))];
  const fechaIds = [...new Set(rows.map((r: any) => Number(r.id_fecha)).filter(Number.isFinite))];
  const horaIds = [...new Set(rows.map((r: any) => Number(r.id_hora)).filter(Number.isFinite))];

  const [planesResult, fechasResult, horasResult] = await Promise.allSettled([
    planIds.length ? db.from("plan").select("id_plan,nombre_plan,precio_plan").in("id_plan", planIds) : Promise.resolve({ data: [], error: null }),
    fechaIds.length ? db.from("plan_fechas").select("id_fecha,fecha").in("id_fecha", fechaIds) : Promise.resolve({ data: [], error: null }),
    horaIds.length ? db.from("plan_horas").select("id_hora,hora").in("id_hora", horaIds) : Promise.resolve({ data: [], error: null }),
  ]);

  const safeData = (result: PromiseSettledResult<any>) => {
    if (result.status !== "fulfilled") return [];
    if (result.value?.error) {
      console.warn("Consulta complementaria de reservas falló:", result.value.error);
      return [];
    }
    return result.value?.data ?? [];
  };

  const planes = safeData(planesResult);
  const fechas = safeData(fechasResult);
  const horas = safeData(horasResult);
  const planMap = new Map(planes.map((p: any) => [Number(p.id_plan), p.nombre_plan]));
  const planPriceMap = new Map(planes.map((p: any) => [Number(p.id_plan), p.precio_plan == null ? null : Number(p.precio_plan)]));
  const fechaMap = new Map(fechas.map((f: any) => [Number(f.id_fecha), f.fecha]));
  const horaMap = new Map(horas.map((h: any) => [Number(h.id_hora), h.hora]));

  return rows.map((r: any) => {
    const direct = r.fecha_reserva ? String(r.fecha_reserva).replace(" ", "T") : "";
    return {
      ...r,
      nombre_plan: planMap.get(Number(r.id_plan)) ?? null,
      precio_plan: planPriceMap.get(Number(r.id_plan)) ?? null,
      fecha_reserva: direct ? direct.slice(0, 10) : (fechaMap.get(Number(r.id_fecha)) ?? null),
      hora_reserva: direct && direct.length >= 16 ? direct.slice(11, 16) : (horaMap.get(Number(r.id_hora)) ?? null),
    };
  });
}

export async function getOrCreatePlanFecha(idPlan:number,fecha:string){
  const value=String(fecha??"").slice(0,10);
  if(!idPlan||!/^\d{4}-\d{2}-\d{2}$/.test(value))throw new Error("Selecciona una fecha de visita válida.");
  const db=getClient();
  const{data:existing,error:lookupError}=await db.from("plan_fechas").select("id_fecha").eq("id_plan",idPlan).eq("fecha",value).maybeSingle();
  if(lookupError)throw lookupError;
  if(existing?.id_fecha)return Number(existing.id_fecha);
  const{data:created,error}=await db.from("plan_fechas").insert({id_plan:idPlan,fecha:value}).select("id_fecha").single();
  if(error)throw error;
  const id=Number(created?.id_fecha);
  if(!Number.isFinite(id)||id<=0)throw new Error("No fue posible preparar la fecha de visita seleccionada.");
  return id;
}

export async function getOrCreatePlanHora(idPlan:number,hora:string){
  const value=String(hora??"").slice(0,5);
  if(!idPlan||!/^\d{2}:\d{2}$/.test(value))throw new Error("Selecciona una hora de visita válida.");
  const db=getClient();
  const{data:existing,error:lookupError}=await db.from("plan_horas").select("id_hora,hora").eq("id_plan",idPlan);
  if(lookupError)throw lookupError;
  const match=(existing??[]).find((row:any)=>String(row.hora??"").slice(0,5)===value);
  if(match?.id_hora)return Number(match.id_hora);
  const{data:created,error}=await db.from("plan_horas").insert({id_plan:idPlan,hora:value}).select("id_hora").single();
  if(error)throw error;
  const id=Number(created?.id_hora);
  if(!Number.isFinite(id)||id<=0)throw new Error("No fue posible preparar la hora de visita seleccionada.");
  return id;
}

export async function createReserva(payload:any){
  const{data,error}=await getClient().from("reserva").insert(payload).select().single();
  if(error)throw error;
  const cantidad=Math.max(1,Number(payload?.cantidad_personas??1));
  if(data?.id_reserva&&cantidad>30)pendingLargeGroupCounts.set(Number(data.id_reserva),cantidad);
  return data;
}
export async function updateReserva(id:number,payload:any){
  const db=getClient();
  const hasExplicitPricing=Object.prototype.hasOwnProperty.call(payload,"precio_unitario")&&Object.prototype.hasOwnProperty.call(payload,"valor_total");
  const shouldRecalculate=!hasExplicitPricing&&(Object.prototype.hasOwnProperty.call(payload,"id_plan")||Object.prototype.hasOwnProperty.call(payload,"id_fecha")||Object.prototype.hasOwnProperty.call(payload,"cantidad_personas"));
  const finalPayload={...payload};

  if(shouldRecalculate){
    const{data:current,error:currentError}=await db.from("reserva").select("id_plan,id_fecha,cantidad_personas").eq("id_reserva",id).single();
    if(currentError)throw currentError;

    const idPlan=Number(payload.id_plan??current.id_plan);
    const cantidad=Math.max(1,Number(payload.cantidad_personas??current.cantidad_personas??1));
    const idFecha=payload.id_fecha??current.id_fecha;
    let fecha=new Date().toLocaleDateString("en-CA",{timeZone:"America/Bogota"});

    if(idFecha!=null){
      const{data:fechaData,error:fechaError}=await db.from("plan_fechas").select("fecha").eq("id_fecha",idFecha).maybeSingle();
      if(fechaError)throw fechaError;
      if(fechaData?.fecha)fecha=String(fechaData.fecha).slice(0,10);
    }

    const[{data:precio,error:precioError},{data:total,error:totalError}]=await Promise.all([
      db.rpc("obtener_precio_plan",{p_id_plan:idPlan,p_cantidad_personas:cantidad,p_fecha:fecha}),
      db.rpc("calcular_total_plan",{p_id_plan:idPlan,p_cantidad_personas:cantidad,p_fecha:fecha}),
    ]);
    if(precioError)throw precioError;
    if(totalError)throw totalError;

    const precioUnitario=Number(precio??0);
    const valorTotal=Number(total??0);
    if(!Number.isFinite(precioUnitario)||precioUnitario<=0)throw new Error("No se pudo calcular el precio del plan seleccionado para esta reserva.");
    if(!Number.isFinite(valorTotal)||valorTotal<=0)throw new Error("No se pudo calcular el valor total del plan seleccionado para esta reserva.");

    finalPayload.precio_unitario=precioUnitario;
    finalPayload.valor_total=valorTotal;
  }

  const{data,error}=await db.from("reserva").update(finalPayload).eq("id_reserva",id).select().single();
  if(error)throw error;
  return data;
}
export async function deleteReserva(id:number){const{error}=await getClient().from("reserva").delete().eq("id_reserva",id);if(error)throw error}

/* ─── PARTICIPANTES ──────────────────────────────────────── */
export async function getParticipantes(){const{data,error}=await getClient().from("participante").select("*").order("id_participante",{ascending:false});if(error)throw error;return data??[]}
export async function getParticipantesPorReserva(id:number){const{data,error}=await getClient().from("participante").select("*").eq("id_reserva",id).order("id_participante",{ascending:true});if(error)throw error;return data??[]}
export async function createParticipante(payload:any){
  const db=getClient();
  const{data,error}=await db.from("participante").insert(payload).select().single();
  if(error)throw error;
  const reservaId=Number(payload?.id_reserva);
  const desiredCount=pendingLargeGroupCounts.get(reservaId);
  if(Number.isFinite(reservaId)&&desiredCount&&desiredCount>30){
    await updateReserva(reservaId,{cantidad_personas:desiredCount});
    pendingLargeGroupCounts.delete(reservaId);
  }
  return data;
}
export async function updateParticipante(id:number,payload:any){
  const db=getClient();
  const reservaId=Number(payload?.id_reserva);
  let desiredCount:number|null=null;
  if(Number.isFinite(reservaId)&&reservaId>0){
    const{data:reserva,error:reservaError}=await db.from("reserva").select("cantidad_personas").eq("id_reserva",reservaId).maybeSingle();
    if(reservaError)throw reservaError;
    const currentCount=Number(reserva?.cantidad_personas??0);
    if(currentCount>30)desiredCount=currentCount;
  }
  const{data,error}=await db.from("participante").update(payload).eq("id_participante",id).select().single();
  if(error)throw error;
  if(desiredCount&&desiredCount>30)await updateReserva(reservaId,{cantidad_personas:desiredCount});
  return data;
}
export async function deleteParticipante(id:number){const{error}=await getClient().from("participante").delete().eq("id_participante",id);if(error)throw error}
