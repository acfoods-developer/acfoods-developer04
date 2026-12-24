import type { AppEnv } from './types';
import { bangkokDateParts } from './db-helpers';
import { sha256Hex } from './crypto';

export type DriveMode = 'oauth2' | 'gas_bridge' | 'fallback_d1';

const DRIVE_FETCH_TIMEOUT_MS = 15_000;
const DRIVE_UPLOAD_TIMEOUT_MS = 25_000;
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;
const DEFAULT_GDRIVE_FOLDER_ID = '1jupCRoBu6cE7KxS_XjBd5eVvPpjUCezq';
const DEFAULT_GDRIVE_SHEET_ID = '1b6yWwaBb1VI-lckVnueycMdpu-MXHuVHSPtXNT5Z01I';

function truncateErr(raw: string, max = 220): string {
  const clean = raw.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function escapeDriveQuery(val: string): string {
  return val.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
}

function sanitizeMimeType(raw?: string): string {
  const clean = (raw || 'application/octet-stream').replace(/[\r\n]/g, '').trim();
  return /^[a-z0-9.!#$&^_+-]+\/[a-z0-9.!#$&^_+-]+(?:\s*;\s*charset=[a-z0-9._-]+)?$/i.test(clean)
    ? clean
    : 'application/octet-stream';
}

async function fetchGasBridge(url: string, body: unknown, timeoutMs: number): Promise<Response> {
  const res = await fetch(url, {
    method: 'POST',
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (res.status === 302 || res.status === 303) {
    const location = res.headers.get('Location');
    if (location) {
      await res.body?.cancel().catch(() => {});
      return fetch(location, {
        method: 'GET',
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs),
        headers: { 'Content-Length': '0' },
      });
    }
  }
  return res;
}

export function getDriveMode(env: AppEnv): DriveMode {
  if (env.GDRIVE_CLIENT_ID && env.GDRIVE_CLIENT_SECRET && env.GDRIVE_REFRESH_TOKEN) {
    return 'oauth2';
  }
  if (env.GDRIVE_BRIDGE_URL && env.GDRIVE_BRIDGE_TOKEN) {
    return 'gas_bridge';
  }
  return 'fallback_d1';
}

export function hasR2(env: AppEnv): boolean {
  return !!env.PHOTOS_BUCKET;
}

export async function uploadToR2(env: AppEnv, key: string, bytes: Uint8Array, mimeType: string): Promise<void> {
  if (!env.PHOTOS_BUCKET) throw new Error('R2 bucket not configured');
  await env.PHOTOS_BUCKET.put(key, bytes, {
    httpMetadata: { contentType: sanitizeMimeType(mimeType) },
  });
}

export async function deleteFromR2(env: AppEnv, key: string): Promise<void> {
  if (!env.PHOTOS_BUCKET) return;
  await env.PHOTOS_BUCKET.delete(key);
}

export async function deleteManyFromR2(env: AppEnv, keys: (string | null | undefined)[]): Promise<void> {
  if (!env.PHOTOS_BUCKET) return;
  const unique = Array.from(new Set(keys.filter((k): k is string => Boolean(k))));
  if (unique.length === 0) return;
  await Promise.allSettled(unique.map((k) => env.PHOTOS_BUCKET!.delete(k)));
}

export interface DriveUploadResult {
  id: string;
  name: string;
  webViewLink?: string;
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 32768;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function base64ToUint8(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

let oauthTokenCache: { cacheKey: string; token: string; expiresAt: number } | null = null;

async function fetchOAuthAccessToken(env: AppEnv, forceRefresh = false): Promise<string> {
  const cacheKey = await sha256Hex(`${env.GDRIVE_CLIENT_ID || ''}:${env.GDRIVE_REFRESH_TOKEN || ''}`);
  const now = Date.now();
  if (!forceRefresh && oauthTokenCache && oauthTokenCache.cacheKey === cacheKey && oauthTokenCache.expiresAt > now) {
    return oauthTokenCache.token;
  }
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    signal: AbortSignal.timeout(DRIVE_FETCH_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GDRIVE_CLIENT_ID!,
      client_secret: env.GDRIVE_CLIENT_SECRET!,
      refresh_token: env.GDRIVE_REFRESH_TOKEN!,
      grant_type: 'refresh_token',
    }),
  });
  if (!res.ok) {
    const msg = truncateErr(await res.text());
    throw new Error(`Google OAuth token refresh failed (${res.status}): ${msg}`);
  }
  const json = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error('Missing access_token from Google OAuth response');
  const ttlSec = Math.max(60, Math.min(Number(json.expires_in ?? 3600) - 60, 3500));
  oauthTokenCache = { cacheKey, token: json.access_token, expiresAt: Date.now() + ttlSec * 1000 };
  return json.access_token;
}

async function findOrCreateFolderOAuth(
  accessToken: string,
  parentId: string,
  name: string,
): Promise<string> {
  const escaped = escapeDriveQuery(name);
  const escapedParent = escapeDriveQuery(parentId);
  const q = `name='${escaped}' and '${escapedParent}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`;
  const listUrl = new URL('https://www.googleapis.com/drive/v3/files');
  listUrl.searchParams.set('q', q);
  listUrl.searchParams.set('fields', 'files(id,name)');
  listUrl.searchParams.set('pageSize', '1');

  const listRes = await fetch(listUrl.toString(), {
    signal: AbortSignal.timeout(DRIVE_FETCH_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!listRes.ok) {
    if (listRes.status === 401) oauthTokenCache = null;
    throw new Error(`Drive list folder failed (${listRes.status}): ${truncateErr(await listRes.text())}`);
  }
  const listed = (await listRes.json()) as { files?: { id: string; name: string }[] };
  if (listed.files && listed.files.length > 0) {
    return listed.files[0].id;
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files?fields=id,name', {
    method: 'POST',
    signal: AbortSignal.timeout(DRIVE_FETCH_TIMEOUT_MS),
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name,
      mimeType: 'application/vnd.google-apps.folder',
      parents: [parentId],
    }),
  });
  if (!createRes.ok) {
    if (createRes.status === 401) oauthTokenCache = null;
    throw new Error(`Drive create folder failed (${createRes.status}): ${truncateErr(await createRes.text())}`);
  }
  const created = (await createRes.json()) as { id: string };
  return created.id;
}

async function resolvePathOAuth(
  accessToken: string,
  rootFolderId: string,
  subfolders: string[],
): Promise<string> {
  let parent = rootFolderId;
  for (const part of subfolders) {
    if (!part) continue;
    parent = await findOrCreateFolderOAuth(accessToken, parent, part);
  }
  return parent;
}

async function uploadMultipartOAuth(
  accessToken: string,
  parentFolderId: string,
  fileName: string,
  mimeType: string,
  bytes: Uint8Array,
): Promise<DriveUploadResult> {
  const boundary = `acbasket_${crypto.randomUUID().replace(/-/g, '')}`;
  const metadataPart = JSON.stringify({
    name: fileName,
    parents: [parentFolderId],
  });
  const safeMime = sanitizeMimeType(mimeType);

  const enc = new TextEncoder();
  const pre = enc.encode(
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${metadataPart}\r\n--${boundary}\r\nContent-Type: ${safeMime}\r\n\r\n`,
  );
  const post = enc.encode(`\r\n--${boundary}--`);

  const body = new Uint8Array(pre.length + bytes.length + post.length);
  body.set(pre, 0);
  body.set(bytes, pre.length);
  body.set(post, pre.length + bytes.length);

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
    {
      method: 'POST',
      signal: AbortSignal.timeout(DRIVE_UPLOAD_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body,
    },
  );
  if (!res.ok) {
    if (res.status === 401) oauthTokenCache = null;
    throw new Error(`Drive upload failed (${res.status}): ${truncateErr(await res.text())}`);
  }
  return (await res.json()) as DriveUploadResult;
}

export async function uploadToGoogleDrive(
  env: AppEnv,
  params: {
    subfolders: string[];
    fileName: string;
    mimeType: string;
    bytes: Uint8Array;
  },
): Promise<DriveUploadResult> {
  const mode = getDriveMode(env);
  const rootFolderId = env.GDRIVE_FOLDER_ID || DEFAULT_GDRIVE_FOLDER_ID;
  const safeMime = sanitizeMimeType(params.mimeType);

  if (mode === 'oauth2') {
    const accessToken = await fetchOAuthAccessToken(env);
    const parentId = await resolvePathOAuth(accessToken, rootFolderId, params.subfolders);
    return uploadMultipartOAuth(accessToken, parentId, params.fileName, safeMime, params.bytes);
  }

  if (mode === 'gas_bridge') {
    const res = await fetchGasBridge(
      env.GDRIVE_BRIDGE_URL!,
      {
        token: env.GDRIVE_BRIDGE_TOKEN,
        folderId: rootFolderId,
        subfolders: params.subfolders,
        fileName: params.fileName,
        mimeType: safeMime,
        base64: uint8ToBase64(params.bytes),
      },
      DRIVE_UPLOAD_TIMEOUT_MS,
    );
    if (!res.ok) {
      throw new Error(`GAS Bridge upload failed (${res.status})`);
    }
    const json = (await res.json()) as {
      ok: boolean;
      id?: string;
      name?: string;
      webViewLink?: string;
      error?: string;
    };
    if (!json.ok || !json.id) {
      throw new Error(`GAS Bridge error: ${truncateErr(json.error || 'unknown')}`);
    }
    return { id: json.id, name: json.name || params.fileName, webViewLink: json.webViewLink };
  }

  throw new Error('Google Drive credentials are not configured');
}

export async function testGasBridge(env: AppEnv): Promise<{
  ok: boolean;
  mode: DriveMode;
  status?: string;
  sheets?: string[];
  error?: string;
}> {
  const mode = getDriveMode(env);
  if (mode !== 'gas_bridge') {
    return { ok: mode === 'oauth2', mode };
  }
  try {
    const res = await fetchGasBridge(
      env.GDRIVE_BRIDGE_URL!,
      {
        action: 'test',
        token: env.GDRIVE_BRIDGE_TOKEN,
      },
      DRIVE_FETCH_TIMEOUT_MS,
    );
    if (!res.ok) {
      return { ok: false, mode, error: `HTTP ${res.status}` };
    }
    const json = (await res.json()) as { ok?: boolean; status?: string; sheets?: string[]; error?: string };
    return {
      ok: Boolean(json.ok),
      mode,
      status: json.status,
      sheets: json.sheets,
      error: json.error,
    };
  } catch (err) {
    return { ok: false, mode, error: err instanceof Error ? err.message : String(err) };
  }
}

export interface SheetTabSync {
  name: string;
  rows: (string | number)[][];
}

export async function syncSheetsViaGasBridge(
  env: AppEnv,
  tabs: SheetTabSync[],
): Promise<{ id: string; name: string; webViewLink?: string; tabsSynced: number } | null> {
  if (getDriveMode(env) !== 'gas_bridge') return null;
  const sheetId = env.GDRIVE_SHEET_ID || DEFAULT_GDRIVE_SHEET_ID;

  const res = await fetchGasBridge(
    env.GDRIVE_BRIDGE_URL!,
    {
      action: 'syncSheets',
      token: env.GDRIVE_BRIDGE_TOKEN,
      sheetId,
      tabs,
    },
    DRIVE_UPLOAD_TIMEOUT_MS,
  );
  if (!res.ok) {
    throw new Error(`GAS Bridge sheet sync failed (${res.status})`);
  }
  const json = (await res.json()) as {
    ok: boolean;
    id?: string;
    name?: string;
    webViewLink?: string;
    tabsSynced?: number;
    error?: string;
  };
  if (!json.ok || !json.id) {
    throw new Error(`GAS Bridge sheet sync error: ${truncateErr(json.error || 'unknown')}`);
  }
  return {
    id: json.id,
    name: json.name || 'ฐานตารางข้อมูลระบบจัดการวัสดุหมุนเวียน',
    webViewLink: json.webViewLink,
    tabsSynced: json.tabsSynced ?? tabs.length,
  };
}

export async function downloadFromGoogleDrive(
  env: AppEnv,
  fileId: string,
): Promise<{ bytes: Uint8Array; mimeType: string }> {
  const mode = getDriveMode(env);
  if (mode === 'oauth2') {
    const accessToken = await fetchOAuthAccessToken(env);
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`, {
      signal: AbortSignal.timeout(DRIVE_FETCH_TIMEOUT_MS),
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) {
      if (res.status === 401) oauthTokenCache = null;
      throw new Error(`Drive download failed (${res.status})`);
    }
    const contentLen = Number(res.headers.get('Content-Length') || 0);
    if (contentLen > MAX_DOWNLOAD_BYTES) {
      await res.body?.cancel().catch(() => {});
      throw new Error('Drive file exceeds maximum download size');
    }
    const mimeType = res.headers.get('Content-Type') || 'image/jpeg';
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength > MAX_DOWNLOAD_BYTES) {
      throw new Error('Drive file exceeds maximum download size');
    }
    return { bytes, mimeType };
  }

  if (mode === 'gas_bridge') {
    const res = await fetchGasBridge(
      env.GDRIVE_BRIDGE_URL!,
      {
        token: env.GDRIVE_BRIDGE_TOKEN,
        action: 'get',
        fileId,
      },
      DRIVE_FETCH_TIMEOUT_MS,
    );
    if (!res.ok) {
      throw new Error(`GAS Bridge download failed (${res.status})`);
    }
    const json = (await res.json()) as { ok: boolean; mimeType?: string; base64?: string; error?: string };
    if (!json.ok || !json.base64) {
      throw new Error(`GAS Bridge get error: ${truncateErr(json.error || 'missing')}`);
    }
    if (json.base64.length > Math.ceil((MAX_DOWNLOAD_BYTES * 4) / 3) + 16) {
      throw new Error('Drive file exceeds maximum download size');
    }
    return { bytes: base64ToUint8(json.base64), mimeType: json.mimeType || 'image/jpeg' };
  }

  throw new Error('Google Drive credentials are not configured');
}

export async function trashFromGoogleDrive(env: AppEnv, fileId: string): Promise<void> {
  const mode = getDriveMode(env);
  if (mode === 'oauth2') {
    const accessToken = await fetchOAuthAccessToken(env);
    const res = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, {
      method: 'PATCH',
      signal: AbortSignal.timeout(DRIVE_FETCH_TIMEOUT_MS),
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ trashed: true }),
    });
    await res.body?.cancel().catch(() => {});
    return;
  }

  if (mode === 'gas_bridge') {
    const res = await fetchGasBridge(
      env.GDRIVE_BRIDGE_URL!,
      {
        token: env.GDRIVE_BRIDGE_TOKEN,
        action: 'trash',
        fileId,
      },
      DRIVE_FETCH_TIMEOUT_MS,
    );
    await res.body?.cancel().catch(() => {});
  }
}

export async function storePhoto(
  db: D1Database,
  env: AppEnv,
  params: {
    kind: 'pick' | 'deliver' | 'receive' | 'damage';
    bytes: Uint8Array;
    mimeType: string;
    userId: string;
  },
): Promise<{ id: string; storageProvider: 'r2' | 'gdrive' | 'd1_pending'; fileKey: string; gdriveFileId: string | null }> {
  const id = `PH-${crypto.randomUUID().slice(0, 12)}`;
  const now = Date.now();
  const { month } = bangkokDateParts(now);
  const ext = params.mimeType.includes('png') ? 'png' : params.mimeType.includes('webp') ? 'webp' : 'jpg';
  const fileName = `${id}_${params.kind}.${ext}`;
  const fileKey = `photos/${month}/${fileName}`;
  const mode = getDriveMode(env);

  if (env.PHOTOS_BUCKET) {
    try {
      await env.PHOTOS_BUCKET.put(fileKey, params.bytes, {
        httpMetadata: { contentType: sanitizeMimeType(params.mimeType) },
      });
      await db
        .prepare(
          `INSERT INTO photos (id, kind, storage_provider, file_key, mime_type, size_bytes, taken_by_id, taken_at)
           VALUES (?, ?, 'r2', ?, ?, ?, ?, ?)`,
        )
        .bind(id, params.kind, fileKey, params.mimeType, params.bytes.byteLength, params.userId, now)
        .run();
      return { id, storageProvider: 'r2', fileKey, gdriveFileId: null };
    } catch (err) {
      console.warn(
        JSON.stringify({
          level: 'warn',
          message: 'R2 upload failed, falling back to Drive/D1',
          photoId: id,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  if (mode !== 'fallback_d1') {
    const MAX_UPLOAD_ATTEMPTS = 3;
    let lastUploadErr: unknown = null;
    for (let attempt = 0; attempt < MAX_UPLOAD_ATTEMPTS; attempt++) {
      try {
        const uploaded = await uploadToGoogleDrive(env, {
          subfolders: ['photos', month],
          fileName,
          mimeType: params.mimeType,
          bytes: params.bytes,
        });

        await db
          .prepare(
            `INSERT INTO photos (id, kind, storage_provider, file_key, gdrive_file_id, gdrive_web_link, mime_type, size_bytes, taken_by_id, taken_at)
             VALUES (?, ?, 'gdrive', ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            id,
            params.kind,
            fileKey,
            uploaded.id,
            uploaded.webViewLink || null,
            params.mimeType,
            params.bytes.byteLength,
            params.userId,
            now,
          )
          .run();

        return { id, storageProvider: 'gdrive', fileKey, gdriveFileId: uploaded.id };
      } catch (err) {
        lastUploadErr = err;
        if (attempt < MAX_UPLOAD_ATTEMPTS - 1) {
          await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
        }
      }
    }
    if (params.bytes.byteLength > 600 * 1024) {
      throw lastUploadErr;
    }
    console.warn(
      JSON.stringify({
        level: 'warn',
        message: 'drive upload failed after retries, falling back to d1_pending',
        attempts: MAX_UPLOAD_ATTEMPTS,
        error: lastUploadErr instanceof Error ? lastUploadErr.message : String(lastUploadErr),
      }),
    );
  }

  if (params.bytes.byteLength > 600 * 1024) {
    throw new Error('ไฟล์รูปใหญ่เกิน 600 KB สำหรับโหมดสำรองในเครื่อง กรุณาย่อรูปหรือตั้งค่า Google Drive Secret');
  }

  const b64 = uint8ToBase64(params.bytes);
  await db
    .prepare(
      `INSERT INTO photos (id, kind, storage_provider, file_key, mime_type, size_bytes, data_base64, taken_by_id, taken_at)
       VALUES (?, ?, 'd1_pending', ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id, params.kind, fileKey, params.mimeType, params.bytes.byteLength, b64, params.userId, now)
    .run();

  return { id, storageProvider: 'd1_pending', fileKey, gdriveFileId: null };
}
