import { supabase } from "../lib/supabase";
import type { SnackLocationCode } from "./snack.service";
import { lastPreparedGuideId } from "./role.service";

function client() {
  if (!supabase) throw new Error("Supabase no está configurado");
  return supabase;
}

export type GuideSalesPermissions = {
  taquilla_1: boolean;
  enclave: boolean;
};

export type GuideSalesAccessRow = {
  user_id: string;
  email: string;
  taquilla_1: boolean;
  enclave: boolean;
};

async function cachedPermissions(): Promise<GuideSalesPermissions> {
  let userId = "";
  if (!navigator.onLine) userId = lastPreparedGuideId();
  if (!userId) {
    try {
      const { data: { session } } = await client().auth.getSession();
      userId = session?.user.id || lastPreparedGuideId();
    } catch { userId = lastPreparedGuideId(); }
  }
  if (!userId) throw new Error("Inicia sesión con internet para preparar el modo offline.");
  let cached: { userId: string; savedAt: number; permissions: GuideSalesPermissions } | null = null;
  try {
    const value = localStorage.getItem("checua-guide-access-" + userId);
    cached = value ? JSON.parse(value) : null;
  } catch { /* Sin caché local */ }
  if (!cached || cached.userId !== userId || Date.now() - cached.savedAt > 48 * 60 * 60 * 1000)
    throw new Error("Los permisos offline no están preparados. Abre el módulo con internet antes de subir al enclave.");
  return cached.permissions;
}
export async function getMyGuideSalesPermissions(): Promise<GuideSalesPermissions> {
  if (!navigator.onLine) return cachedPermissions();
  const { data, error } = await client().rpc("mis_permisos_venta_snack");
  if (error) {
    if (/fetch|network|load failed|timeout/i.test(error.message)) return cachedPermissions();
    throw error;
  }
  const raw: any = data ?? {};
  const permissions = {
    taquilla_1: raw.taquilla_1 === true,
    enclave: raw.enclave === true,
  };
  try {
    const { data: { session } } = await client().auth.getSession();
    if (session) localStorage.setItem("checua-guide-access-" + session.user.id,
      JSON.stringify({ userId: session.user.id, savedAt: Date.now(), permissions }));
  } catch { /* El servidor validará el permiso durante la sincronización */ }
  return permissions;
}

export async function listGuideSalesAccess(): Promise<GuideSalesAccessRow[]> {
  const { data, error } = await client().rpc("listar_guias_ventas");
  if (error) throw error;

  return (data ?? []).map((row: any) => ({
    user_id: String(row.user_id ?? ""),
    email: String(row.email ?? ""),
    taquilla_1: row.taquilla_1 === true,
    enclave: row.enclave === true,
  }));
}

export async function setGuideSalesAccess(
  userId: string,
  ubicacion: SnackLocationCode,
  enabled: boolean,
) {
  const { data, error } = await client().rpc("actualizar_permiso_venta_guia", {
    p_user_id: userId,
    p_ubicacion: ubicacion,
    p_habilitado: enabled,
  });
  if (error) throw error;

  window.dispatchEvent(new CustomEvent("guide-sales-access-changed"));
  return data;
}
