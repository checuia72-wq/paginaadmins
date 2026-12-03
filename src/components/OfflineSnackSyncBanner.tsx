import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, CloudUpload, RefreshCw, Wifi, WifiOff } from "lucide-react";
import { getCurrentRole } from "../services/role.service";
import { OFFLINE_EVENT, hasOfflineCatalogs, prepareOfflineCatalogs, listOfflineOperations, retryOfflineOperation, syncOfflineOperations, type OfflineOperation } from "../services/offlineSnacks.service";
import { getMyGuideSalesPermissions } from "../services/guideSalesAccess.service";
import "../styles/snacks-offline.css";

/** Visible únicamente al guía; sincroniza al abrir, recuperar señal y volver a la pestaña. */
export default function OfflineSnackSyncBanner() {
  const [userId, setUserId] = useState("");
  const [online, setOnline] = useState(() => navigator.onLine);
  const [operations, setOperations] = useState<OfflineOperation[]>([]);
  const [busy, setBusy] = useState(false);
  const [prepared, setPrepared] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState("");
  const refresh = useCallback(async () => {
    if (!userId) return;
    try { setOperations(await listOfflineOperations(userId)); }
    catch (e) { setError(String((e as Error)?.message || e)); }
  }, [userId]);
  useEffect(() => {
    void getCurrentRole().then(user => { if (user?.role === "guia") setUserId(user.userId); });
  }, []);
  const synchronize = useCallback(async () => {
    if (!userId || !navigator.onLine) return;
    setBusy(true); setError("");
    try { await syncOfflineOperations(userId); await refresh(); }
    catch (e) { setError(String((e as Error)?.message || e)); }
    finally { setBusy(false); }
  }, [userId, refresh]);
  useEffect(() => {
    if (!userId) return;
    void refresh(); void synchronize();
    void hasOfflineCatalogs(userId).then(setPrepared).catch(() => setPrepared(false));
    const updated = () => { setOnline(navigator.onLine); void refresh(); if (navigator.onLine) void synchronize(); };
    const changed = () => void refresh();
    const visible = () => { if (document.visibilityState === "visible") updated(); };
    window.addEventListener("online", updated);
    window.addEventListener("offline", updated);
    window.addEventListener("focus", updated);
    window.addEventListener(OFFLINE_EVENT, changed);
    document.addEventListener("visibilitychange", visible);
    const timer = window.setInterval(() => { if (navigator.onLine) void synchronize(); }, 60000);
    return () => {
      window.removeEventListener("online", updated);
      window.removeEventListener("offline", updated);
      window.removeEventListener("focus", updated);
      window.removeEventListener(OFFLINE_EVENT, changed);
      document.removeEventListener("visibilitychange", visible);
      window.clearInterval(timer);
    };
  }, [userId, refresh, synchronize]);
  if (!userId) return null;
  const installed = window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const waiting = operations.filter(x => x.status === "pendiente");
  const review = operations.filter(x => x.status === "revision");
  return <section className={`snack-offline-banner ${online ? "online" : "offline"}`} aria-live="polite">
    <div className="snack-offline-main">
      <span className="snack-offline-mode">{online ? <Wifi size={17} /> : <WifiOff size={17} />}
        <strong>{online ? "Con conexión" : "Trabajando sin conexión"}</strong>
      </span>
      <span className="snack-offline-detail">
        {waiting.length ? `${waiting.length} movimiento(s) pendiente(s) de sincronizar` : prepared ? "Catálogos del Enclave preparados" : "Preparar catálogos antes de ir al enclave"}
        {review.length > 0 ? ` · ${review.length} en revisión` : ""}
      </span>
      <button className="snack-offline-button" type="button" disabled={!online || preparing} onClick={() => {
        setPreparing(true); setError("");
        void getMyGuideSalesPermissions().then(p => {
          if (!p.enclave) throw new Error("El guía necesita permiso de ventas en el Enclave para preparar este módulo.");
          return prepareOfflineCatalogs(userId, "enclave");
        }).then(() => setPrepared(true)).catch(e => setError(String((e as Error)?.message || e)))
          .finally(() => setPreparing(false));
      }}><RefreshCw size={15}/>{preparing ? "Preparando…" : "Preparar offline"}</button>
      <button className="snack-offline-button" type="button" onClick={() => void synchronize()} disabled={busy || !online || !waiting.length}>
        <CloudUpload size={16}/>{busy ? "Sincronizando…" : "Sincronizar ahora"}
      </button>
    </div>
    {!installed && <small>Para instalar: iPhone → Safari → Compartir → Añadir a pantalla de inicio. Android → Chrome → Instalar aplicación. Después abre la app instalada con señal y pulsa «Preparar offline».</small>}
    {!online && <small>Los movimientos se guardan en este celular. Conserva la aplicación instalada y no borres sus datos hasta sincronizar.</small>}
    {error && <p className="snack-offline-error">{error}</p>}
    {review.length > 0 && <div className="snack-offline-conflicts">
      <div><AlertTriangle size={16}/><strong>Movimientos sin aplicar: necesitan revisión</strong></div>
      {review.map(r => <div className="snack-offline-conflict" key={r.id}>
        <span>{r.kind === "venta" ? "Venta" : "Consumo"} · {r.location === "enclave" ? "Enclave" : "Taquilla 1"} · {new Date(r.createdAt).toLocaleString("es-CO")}<small>{r.error}</small></span>
        <button type="button" disabled={busy || !online} onClick={() => {
          setBusy(true);
          void retryOfflineOperation(userId,r.id).catch(e => setError(String(e)))
            .finally(() => { setBusy(false); void refresh(); });
        }}><RefreshCw size={14} /> Reintentar</button>
      </div>)}
      <small>Si falta inventario, cambió un precio o se retiró un permiso, consulta a coordinación antes de reintentar. No se ha aplicado el movimiento.</small>
    </div>}
    {online && !waiting.length && !review.length && <span className="snack-offline-ready"><CheckCircle2 size={14}/> {prepared ? "Listo para abrir ventas y consumo sin señal." : "Antes de subir al enclave, pulsa «Preparar offline» con señal."}</span>}
  </section>;
}
