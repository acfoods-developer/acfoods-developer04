export interface OfflineJob {
  id: string;
  userId?: string;
  createdAt: number;
  kind: 'pickup' | 'deliver' | 'damage' | 'clean' | 'consumable_req';
  payload: Record<string, unknown>;
  photos: { blob: Blob; kind: 'pick' | 'deliver' | 'damage' }[];
  idempotencyKey: string;
  label: string;
  lastError?: string;
  lastAttemptAt?: number;
  failedPermanent?: boolean;
}

const DB_NAME = 'ac_basket_offline';
const STORE_NAME = 'queue';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueOfflineJob(job: OfflineJob): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(job);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

export const updateOfflineJob = enqueueOfflineJob;

export async function listOfflineJobs(userId?: string): Promise<OfflineJob[]> {
  if (typeof indexedDB === 'undefined') return [];
  const db = await openDb();
  const rows = await new Promise<OfflineJob[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).getAll();
    req.onsuccess = () => resolve((req.result as OfflineJob[]) || []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  const visible = userId ? rows.filter((j) => !j.userId || j.userId === userId) : rows;
  return visible.sort((a, b) => a.createdAt - b.createdAt);
}

export async function removeOfflineJob(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
