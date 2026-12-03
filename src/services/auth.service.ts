import { isSupabaseConfigured, supabase } from "../lib/supabase";

export const login = async (email: string, password: string) => {
  if (!supabase) throw new Error("Supabase no está configurado");
  return await supabase.auth.signInWithPassword({
    email,
    password,
  });
};

export const logout = async () => {
  // No permitir acceder con caché de guía tras una salida de sesión explícita.
  try {
    const previousGuideId = localStorage.getItem("checua-offline-last-guia");
    localStorage.removeItem("checua-offline-last-guia");
    if (previousGuideId) {
      localStorage.removeItem("checua-offline-role-" + previousGuideId);
      localStorage.removeItem("checua-guide-access-" + previousGuideId);
    }
  } catch { /* sin almacenamiento */ }
  if (!isSupabaseConfigured || !supabase) {
    return { error: null };
  }

  try {
    return await supabase.auth.signOut();
  } catch {
    return { error: null };
  }
};

export const getSession = async () => {
  if (!supabase) throw new Error("Supabase no está configurado");
  return await supabase.auth.getSession();
};