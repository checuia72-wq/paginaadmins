import { useEffect, useRef } from "react";
import ReservasApprovalGuard from "./ReservasApprovalGuard";
import { getReservas } from "../../services/api.service";
import { obtenerEstadoPdfReserva } from "../../services/reservaPdf.service";

type ReservaPdf = {
  id_reserva: number;
  codigo_reserva?: string | null;
  aprobado?: boolean | null;
};

const supabaseUrl = String(import.meta.env.VITE_SUPABASE_URL || "").replace(/\/$/, "");
const PDF_BUCKET = "reservas-pdf";

function getReservaFromRow(row: HTMLTableRowElement, reservas: ReservaPdf[]) {
  const codigo = row.querySelector("td:first-child")?.textContent?.trim() ?? "";
  if (!codigo) return null;

  const byCode = reservas.find(
    (r) => String(r.codigo_reserva ?? "").trim().toLowerCase() === codigo.toLowerCase(),
  );
  if (byCode) return byCode;

  if (codigo.startsWith("#")) {
    const id = Number(codigo.replace(/\D/g, ""));
    if (id) return reservas.find((r) => Number(r.id_reserva) === id) ?? null;
  }

  return null;
}

async function downloadReservaPdf(reserva: ReservaPdf) {
  if (!reserva.aprobado) {
    alert("No se puede descargar el PDF hasta que la reserva haya sido aprobada.");
    return;
  }

  if (!supabaseUrl) {
    alert("No se pudo consultar el PDF porque Supabase no está configurado.");
    return;
  }

  // Si acaba de modificarse la reserva, el PDF antiguo puede seguir en
  // Storage mientras n8n genera la versión nueva. Nunca descargarlo.
  let version: string;
  try {
    const estado = await obtenerEstadoPdfReserva(reserva.id_reserva);
    if (!estado.disponible || !estado.generado_en) {
      alert(estado.pendiente_generacion
        ? "La nueva confirmación está pendiente de generarse en n8n. El PDF anterior está bloqueado para evitar enviar datos desactualizados. Verifica n8n y vuelve a intentar."
        : estado.cambios_sin_pdf
          ? "La reserva cambió después de generar el PDF. Usa «Editar / rehacer PDF» para solicitar la confirmación con los datos actuales."
          : "Todavía no hay un PDF de confirmación disponible para esta reserva. Solicita su regeneración desde Editar / rehacer PDF.");
      return;
    }
    version = estado.generado_en;
  } catch (error) {
    console.error("No se pudo verificar la vigencia del PDF", error);
    alert("No se puede comprobar si el PDF está actualizado. Por seguridad no se descargará; inténtalo nuevamente.");
    return;
  }

  // Convención usada para asociar el PDF directamente con la reserva.
  const objectName = `Reserva_${reserva.id_reserva}.pdf`;
  const publicUrl = `${supabaseUrl}/storage/v1/object/public/${PDF_BUCKET}/${encodeURIComponent(objectName)}?v=${encodeURIComponent(version)}`;

  try {
    const response = await fetch(publicUrl, { cache: "no-store" });
    if (!response.ok) throw new Error(`PDF no disponible (${response.status})`);

    const blob = await response.blob();
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = blobUrl;
    link.download = `Confirmacion_${reserva.codigo_reserva || reserva.id_reserva}.pdf`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
  } catch (error) {
    console.warn("No se encontró el PDF de la reserva", reserva.id_reserva, error);
    alert(
      "El PDF de esta reserva no está disponible. Pulsa «Editar / rehacer PDF» para revisar la reserva y solicitar un nuevo documento.",
    );
  }
}

export default function ReservasPdfGuard() {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    let observer: MutationObserver | null = null;
    const cleanups: Array<() => void> = [];

    const setup = async () => {
      try {
        const data = await getReservas();
        if (cancelled) return;
        const reservas = (Array.isArray(data) ? data : []) as ReservaPdf[];

        const decorateRows = () => {
          const root = rootRef.current;
          if (!root) return;

          root.querySelectorAll<HTMLTableRowElement>(".rv-table tbody tr").forEach((row) => {
            const actions = row.querySelector<HTMLElement>(".action-buttons");
            if (!actions || actions.querySelector("[data-reserva-pdf]")) return;

            const reserva = getReservaFromRow(row, reservas);
            if (!reserva) return;

            const button = document.createElement("button");
            button.type = "button";
            button.className = "action-btn action-ver";
            button.dataset.reservaPdf = String(reserva.id_reserva);
            button.textContent = "PDF";
            button.title = reserva.aprobado
              ? "Descargar PDF de confirmación"
              : "Disponible después de aprobar la reserva";

            const onClick = (event: Event) => {
              event.preventDefault();
              event.stopPropagation();
              void downloadReservaPdf(reserva);
            };

            button.addEventListener("click", onClick);
            cleanups.push(() => button.removeEventListener("click", onClick));
            actions.insertBefore(button, actions.firstChild);
            if (reserva.aprobado && !actions.querySelector('[data-rehacer-pdf]')) {
              const regen = document.createElement("button");
              regen.type = "button";
              regen.className = "action-btn action-ver";
              regen.dataset.rehacerPdf = String(reserva.id_reserva);
              regen.textContent = "Editar / rehacer PDF";
              regen.title = "Abrir la reserva aprobada, revisar sus datos y solicitar un nuevo PDF al guardar";
              regen.addEventListener("click", (event) => {
                event.preventDefault();
                event.stopPropagation();
                // Nunca solicitar el PDF antes de guardar las correcciones.
                window.dispatchEvent(new CustomEvent("checua:editar-reserva-para-pdf", {
                  detail: { idReserva: reserva.id_reserva },
                }));
              });
              actions.insertBefore(regen, button);
            }
          });
        };

        decorateRows();
        observer = new MutationObserver(decorateRows);
        observer.observe(rootRef.current!, { childList: true, subtree: true });
      } catch (error) {
        console.error("No se pudo preparar la descarga de PDFs de reservas", error);
      }
    };

    void setup();

    return () => {
      cancelled = true;
      observer?.disconnect();
      cleanups.forEach((cleanup) => cleanup());
    };
  }, []);

  return (
    <div ref={rootRef}>
      <ReservasApprovalGuard />
    </div>
  );
}
