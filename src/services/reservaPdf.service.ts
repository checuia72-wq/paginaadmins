import { supabase } from "../lib/supabase";

/** El flujo existente de n8n genera y envía el PDF en una misma ejecución. */
export async function rehacerYReenviarPdfReserva(idReserva: number): Promise<void> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { error } = await supabase.rpc("rehacer_y_reenviar_pdf_reserva", {
    p_id_reserva: idReserva,
  });
  if (error) throw new Error(error.message);
  // La solicitud se encola de forma asíncrona; no implica que WhatsApp ya la haya entregado.
}

export type EstadoPdfReserva = {
  disponible: boolean;
  cambios_sin_pdf?: boolean;
  tiene_archivo: boolean;
  pendiente_generacion: boolean;
  generado_en: string | null;
  solicitado_en: string | null;
  request_id: number | null;
};

/** Evita descargar un PDF viejo cuando ya se pidió regenerarlo tras editar una reserva. */
export async function obtenerEstadoPdfReserva(idReserva: number): Promise<EstadoPdfReserva> {
  if (!supabase) throw new Error("Supabase no está configurado.");
  const { data, error } = await supabase.rpc("estado_pdf_reserva", {
    p_id_reserva: idReserva,
  });
  if (error) throw new Error(error.message);
  if (!data || typeof data !== "object" || typeof data.disponible !== "boolean") {
    throw new Error("No fue posible confirmar si el PDF está actualizado.");
  }
  return data as EstadoPdfReserva;
}
