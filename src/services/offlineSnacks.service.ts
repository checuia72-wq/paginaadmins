import { supabase } from "../lib/supabase";
import { getSnackProducts, getOperationalSnackProducts, type SnackLocationCode, type SnackSaleInput, type SnackSalePaymentInput } from "./snack.service";
import { getMetodosPagoActivos } from "./medioPago.service";

// La cola es específica de usuario. No almacenamos credenciales ni números
// completos de tarjeta. Los registros se quitan SOLO tras confirmar Supabase.
const DB_NAME = "checua-guia-offline-v1";
const EVENT = "checua-offline-change";
const SCHEMA = 1;
export type OfflineOperation = {
  id: string;
  userId: string;
  kind: "venta" | "consumo";
  location: SnackLocationCode;
  items: SnackSaleInput[];
  payments: SnackSalePaymentInput[] | null;
  expectedTotal: number | null;
  createdAt: string;
  status: "pendiente" | "revision";
  error: string;
};
type Cached<T> = { key: string; userId: string; savedAt: number; data: T };
let dbPromise: Promise<IDBDatabase> | null = null;
let syncPromise: Promise<void> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (!("indexedDB" in window)) return Promise.reject(new Error("Este dispositivo no permite almacenar movimientos sin conexión."));
  if (dbPromise) return dbPromise;
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, SCHEMA);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("operations")) db.createObjectStore("operations", { keyPath: "id" });
      if (!db.objectStoreNames.contains("catalog")) db.createObjectStore("catalog", { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  }).catch(error => { dbPromise = null; throw error; });
  return dbPromise!;
}
async function execute<T>(store: "operations" | "catalog", mode: IDBTransactionMode,
  action: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(store, mode);
    const request = action(transaction.objectStore(store));
    let value: T;
    request.onsuccess = () => { value = request.result; };
    transaction.oncomplete = () => resolve(value);
    transaction.onerror = () => reject(transaction.error ?? request.error);
    transaction.onabort = () => reject(transaction.error ?? new Error("No se guardó el movimiento en el celular."));
  });
}
function notify() {
  window.dispatchEvent(new Event(EVENT));
}
export const OFFLINE_EVENT = EVENT;
export async function cachedCatalog<T>(userId: string, key: string, fetcher: () => Promise<T>): Promise<T> {
  const cacheKey = userId + "::" + key;
  if (navigator.onLine) {
    try {
      const data = await fetcher();
      await execute("catalog", "readwrite", store => store.put({ key: cacheKey, userId, data, savedAt: Date.now() } satisfies Cached<T>));
      return data;
    } catch (error) {
      // Cuando hay una falla de autorización o validación, no ocultarla con caché.
      if (!(error instanceof TypeError) && !/fetch|network|load failed|timeout|connection/i.test(String(error))) throw error;
    }
  }
  const cached = await execute<Cached<T> | undefined>("catalog", "readonly", store => store.get(cacheKey));
  if (!cached || cached.userId !== userId) throw new Error("No hay datos guardados de este módulo. Ábrelo una vez con conexión.");
  return cached.data;
}
export async function listOfflineOperations(userId: string): Promise<OfflineOperation[]> {
  const list = await execute<OfflineOperation[]>("operations", "readonly", s => s.getAll());
  return list.filter(x => x.userId === userId).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
export async function offlineDeductions(userId: string, location: SnackLocationCode): Promise<Record<number, number>> {
  const records = await listOfflineOperations(userId);
  const deduction: Record<number, number> = {};
  for (const r of records) if (r.location === location) for (const item of r.items) {
    deduction[item.id_producto] = (deduction[item.id_producto] || 0) + item.cantidad;
  }
  return deduction;
}
export async function queueOfflineOperation(input: {
  userId: string; kind: "venta" | "consumo"; location: SnackLocationCode;
  items: SnackSaleInput[]; payments?: SnackSalePaymentInput[]; expectedTotal?: number;
}): Promise<OfflineOperation> {
  if (!input.userId || !input.items.length) throw new Error("Identifica al guía y selecciona productos.");
  const record: OfflineOperation = {
    id: crypto.randomUUID(), userId: input.userId, kind: input.kind, location: input.location,
    items: input.items.map(p => ({ id_producto: p.id_producto, cantidad: p.cantidad })),
    payments: input.kind === "venta" ? (input.payments ?? []).map(p => ({ ...p })) : null,
    expectedTotal: input.kind === "venta" ? Number(input.expectedTotal) : null,
    createdAt: new Date().toISOString(), status: "pendiente", error: "",
  };
  await execute("operations", "readwrite", store => store.add(record));
  notify();
  return record;
}
const networkError = (error: unknown) =>
  !navigator.onLine || /failed to fetch|network|networkerror|load failed|timeout|connection|aborterror|fetcherror/i.test(String(error));

async function runSync(userId: string): Promise<void> {
  if (!supabase || !navigator.onLine) return;
  const { data: { session }, error } = await supabase.auth.getSession();
  if (error || !session || session.user.id !== userId) return;
  const operations = (await listOfflineOperations(userId)).filter(item => item.status === "pendiente");
  for (const item of operations) {
    if (!navigator.onLine) break;
    try {
      const { data, error: rpcError } = await supabase.rpc("registrar_operacion_snack_offline", {
        p_operacion_id: item.id, p_tipo: item.kind, p_items: item.items,
        p_pagos: item.payments, p_ubicacion: item.location, p_total_esperado: item.expectedTotal,
      });
      if (rpcError) throw rpcError;
      if (!data || !data.id_operacion || String(data.id_operacion) !== item.id) {
        throw new Error("El servidor no confirmó el identificador del movimiento");
      }
      await execute("operations", "readwrite", store => store.delete(item.id));
      notify();
      window.dispatchEvent(new Event("snack-stock-changed"));
      window.dispatchEvent(new Event("snack-offline-synced"));
    } catch (err) {
      if (networkError(err)) break;
      const failed: OfflineOperation = { ...item, status: "revision", error: String((err as Error)?.message || err).slice(0,400) };
      await execute("operations", "readwrite", store => store.put(failed));
      notify();
    }
  }
}
export async function syncOfflineOperations(userId: string): Promise<void> {
  if (syncPromise) return syncPromise;
  const work = async () => {
    if ("locks" in navigator && navigator.locks) {
      await navigator.locks.request("checua-offline-snacks-sync", () => runSync(userId));
    } else {
      await runSync(userId);
    }
  };
  syncPromise = work().finally(() => { syncPromise = null; });
  return syncPromise;
}
export async function retryOfflineOperation(userId: string, id: string): Promise<void> {
  const record = await execute<OfflineOperation | undefined>("operations", "readonly", store => store.get(id));
  if (!record || record.userId !== userId) throw new Error("Movimiento no disponible para este usuario.");
  await execute("operations", "readwrite", store => store.put({ ...record, status: "pendiente", error: "" }));
  notify();
  await syncOfflineOperations(userId);
}

/** Descarga deliberada de los catálogos en línea antes de perder señal. */
export async function prepareOfflineCatalogs(userId: string, location: SnackLocationCode = "enclave") {
  if (!navigator.onLine) throw new Error("Conéctate a internet para preparar el modo offline.");
  if (import.meta.env.PROD) {
    if (!("serviceWorker" in navigator)) throw new Error("Tu navegador no admite el modo PWA offline.");
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise<never>((_, reject) => window.setTimeout(() =>
        reject(new Error("La instalación offline no está preparada. Recarga la aplicación con buena señal.")), 10000)),
    ]);
  }
  await Promise.all([
    cachedCatalog(userId, "sale:" + location, () => getSnackProducts(false, location)),
    cachedCatalog(userId, "consumption:" + location, () => getOperationalSnackProducts(location)),
    cachedCatalog(userId, "payment-methods", getMetodosPagoActivos),
  ]);
  notify();
}
export async function hasOfflineCatalogs(userId: string, location: SnackLocationCode = "enclave"): Promise<boolean> {
  const keys = ["sale:" + location, "consumption:" + location, "payment-methods"];
  const entries = await Promise.all(keys.map(key =>
    execute<Cached<unknown> | undefined>("catalog", "readonly", store => store.get(userId + "::" + key))
  ));
  return entries.every(x => Boolean(x && x.userId === userId));
}
