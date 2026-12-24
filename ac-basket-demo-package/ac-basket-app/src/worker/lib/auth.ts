import { createMiddleware } from 'hono/factory';
import { getCookie } from 'hono/cookie';
import {
  BucketStateConfig,
  DEFAULT_BUCKET_STATES,
  Role,
  SystemSettingsDto,
  UserPublic,
  resolveBucketLabels,
} from '../../shared/types';
import { randomHex, sha256Hex, verifySignedToken } from './crypto';
import { getDriveMode } from './gdrive';
import type { AppEnv, HonoEnv } from './types';

export const SESSION_COOKIE_NAME = 'ac_basket_session';
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const sessionSecretCache = new WeakMap<D1Database, string>();
const settingsCache = new WeakMap<
  D1Database,
  {
    map: Map<string, string>;
    pendingPhotosCount: number;
    stalePendingPhotosCount: number;
    lastBackupFailed: SystemSettingsDto['lastBackupFailed'];
    bucketStates: BucketStateConfig[];
    expiresAt: number;
  }
>();
const SETTINGS_CACHE_TTL_MS = 2000;
const SETTINGS_KV_KEY = 'settings:system';
const SETTINGS_KV_TTL_SEC = 60;

function hasConfiguredSessionSecret(env: AppEnv): boolean {
  return Boolean(env.SESSION_SECRET && env.SESSION_SECRET.length >= 16);
}

export async function invalidateSettingsCache(db: D1Database, env: AppEnv): Promise<void> {
  settingsCache.delete(db);
  if (env.KV) {
    await env.KV.delete(SETTINGS_KV_KEY).catch(() => {});
  }
}

export async function getSessionSecret(db: D1Database, env: AppEnv, forceRefresh = false): Promise<string> {
  if (hasConfiguredSessionSecret(env)) {
    return env.SESSION_SECRET!;
  }
  if (!forceRefresh) {
    const cached = sessionSecretCache.get(db);
    if (cached) return cached;
  }
  const existing = await db
    .prepare("SELECT value FROM system_settings WHERE key = 'session_hmac_fallback'")
    .first<{ value: string }>();
  if (existing?.value) {
    sessionSecretCache.set(db, existing.value);
    return existing.value;
  }

  const generated = randomHex(32);
  await db
    .prepare(
      "INSERT OR IGNORE INTO system_settings (key, value, updated_at, updated_by) VALUES ('session_hmac_fallback', ?, ?, 'system')",
    )
    .bind(generated, Date.now())
    .run();

  const row = await db
    .prepare("SELECT value FROM system_settings WHERE key = 'session_hmac_fallback'")
    .first<{ value: string }>();
  if (!row?.value) {
    throw new Error('Failed to load or persist session HMAC key');
  }
  sessionSecretCache.set(db, row.value);
  return row.value;
}

export const requireAuth = createMiddleware<HonoEnv>(async (c, next) => {
  const cookieVal = getCookie(c, SESSION_COOKIE_NAME);
  if (!cookieVal) {
    return c.json({ error: 'กรุณาเข้าสู่ระบบ' }, 401);
  }

  let secret = await getSessionSecret(c.env.DB, c.env);
  let rawToken = await verifySignedToken(cookieVal, secret);
  if (!rawToken && !hasConfiguredSessionSecret(c.env)) {
    secret = await getSessionSecret(c.env.DB, c.env, true);
    rawToken = await verifySignedToken(cookieVal, secret);
  }
  if (!rawToken) {
    return c.json({ error: 'เซสชันไม่ถูกต้อง กรุณาเข้าสู่ระบบใหม่' }, 401);
  }

  const tokenHash = await sha256Hex(rawToken);
  const now = Date.now();
  const row = await c.env.DB.prepare(
    `SELECT u.id, u.name, u.username, u.role, u.warehouse_id, u.last_warehouse_id, u.is_active
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.is_active = 1`,
  )
    .bind(tokenHash, now)
    .first<{
      id: string;
      name: string;
      username: string;
      role: Role;
      warehouse_id: string | null;
      last_warehouse_id: string | null;
      is_active: number;
    }>();

  if (!row) {
    return c.json({ error: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่' }, 401);
  }

  const user: UserPublic = {
    id: row.id,
    name: row.name,
    username: row.username,
    role: row.role,
    warehouseId: row.warehouse_id,
    lastWarehouseId: row.last_warehouse_id,
    isActive: row.is_active === 1,
  };

  c.set('user', user);
  c.set('sessionTokenHash', tokenHash);
  await next();
});

export function getScopedWarehouseId(user: UserPublic): string | null {
  return user.role === 'manager' && user.warehouseId ? user.warehouseId : null;
}

export function requireRole(...roles: Role[]) {
  return createMiddleware<HonoEnv>(async (c, next) => {
    const user = c.get('user');
    if (!user || !roles.includes(user.role)) {
      return c.json({ error: 'ไม่มีสิทธิ์ทำรายการนี้' }, 403);
    }
    await next();
  });
}

export async function getSystemSettings(db: D1Database, env: AppEnv): Promise<SystemSettingsDto> {
  const now = Date.now();
  let cached = settingsCache.get(db);
  if (!cached || cached.expiresAt <= now) {
    const staleCutoff = now - 24 * 60 * 60 * 1000;
    let loaded: {
      map: Map<string, string>;
      pendingPhotosCount: number;
      stalePendingPhotosCount: number;
      lastBackupFailed: SystemSettingsDto['lastBackupFailed'];
      bucketStates: BucketStateConfig[];
      expiresAt: number;
    } | null = null;

    if (env.KV) {
      try {
        const kvRaw = await env.KV.get<{
          settings: Record<string, string>;
          pendingPhotosCount: number;
          stalePendingPhotosCount: number;
          lastBackupFailed: SystemSettingsDto['lastBackupFailed'];
          bucketStates: BucketStateConfig[];
        }>(SETTINGS_KV_KEY, 'json');
        if (kvRaw) {
          loaded = {
            map: new Map(Object.entries(kvRaw.settings)),
            pendingPhotosCount: kvRaw.pendingPhotosCount,
            stalePendingPhotosCount: kvRaw.stalePendingPhotosCount,
            lastBackupFailed: kvRaw.lastBackupFailed,
            bucketStates: kvRaw.bucketStates,
            expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS,
          };
          settingsCache.set(db, loaded);
        }
      } catch {}
    }

    if (!loaded) {
      const [rows, pendingRow, staleRow, lastBackup, bucketStatesRows] = await db.batch([
        db.prepare("SELECT key, value FROM system_settings WHERE key != 'session_hmac_fallback'"),
        db.prepare("SELECT COUNT(*) as cnt FROM photos WHERE storage_provider = 'd1_pending'"),
        db.prepare("SELECT COUNT(*) as cnt FROM photos WHERE storage_provider = 'd1_pending' AND taken_at < ?").bind(staleCutoff),
        db.prepare(
          'SELECT id, COALESCE(finished_at, started_at) AS at, status, error_message FROM backup_runs ORDER BY started_at DESC LIMIT 1',
        ),
        db.prepare(
          'SELECT key, label, color, icon, sort_order, is_system, is_movable, is_active FROM bucket_states ORDER BY sort_order ASC',
        ),
      ]);

      const lb = lastBackup.results?.[0] as
        | { id: string; at: number; status: string; error_message: string | null }
        | undefined;
      const bsRows = (bucketStatesRows.results ?? []) as {
        key: string;
        label: string;
        color: string;
        icon: string;
        sort_order: number;
        is_system: number;
        is_movable: number;
        is_active: number;
      }[];

      loaded = {
        map: new Map(((rows.results || []) as { key: string; value: string }[]).map((r) => [r.key, r.value])),
        pendingPhotosCount: Number((pendingRow.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0),
        stalePendingPhotosCount: Number((staleRow.results?.[0] as { cnt?: number } | undefined)?.cnt ?? 0),
        lastBackupFailed:
          lb?.status === 'failed'
            ? {
                runId: lb.id,
                at: Number(lb.at || now),
                error: lb.error_message || 'สำรองข้อมูลไม่สำเร็จ',
              }
            : null,
        bucketStates:
          bsRows.length === 0
            ? DEFAULT_BUCKET_STATES
            : bsRows.map((r) => ({
                key: r.key,
                label: r.label,
                color: r.color,
                icon: r.icon,
                sortOrder: r.sort_order,
                isSystem: !!r.is_system,
                isMovable: !!r.is_movable,
                isActive: !!r.is_active,
              })),
        expiresAt: Date.now() + SETTINGS_CACHE_TTL_MS,
      };
      settingsCache.set(db, loaded);
      if (env.KV) {
        try {
          await env.KV.put(
            SETTINGS_KV_KEY,
            JSON.stringify({
              settings: Object.fromEntries(loaded.map),
              pendingPhotosCount: loaded.pendingPhotosCount,
              stalePendingPhotosCount: loaded.stalePendingPhotosCount,
              lastBackupFailed: loaded.lastBackupFailed,
              bucketStates: loaded.bucketStates,
            }),
            { expirationTtl: SETTINGS_KV_TTL_SEC },
          );
        } catch {}
      }
    }
    cached = loaded;
  }

  const { map, pendingPhotosCount, stalePendingPhotosCount, lastBackupFailed, bucketStates } = cached;
  const mode = getDriveMode(env);
  const resolvedLabels = resolveBucketLabels({
    inUse: map.get('bucket_label_inUse'),
    empty: map.get('bucket_label_empty'),
    damaged: map.get('bucket_label_damaged'),
    destroy: map.get('bucket_label_destroy'),
  });
  const syncedBucketStates = bucketStates.map((bs) =>
    bs.key in resolvedLabels ? { ...bs, label: resolvedLabels[bs.key as keyof typeof resolvedLabels] } : bs,
  );

  return {
    staffCanSwitchWarehouse: map.get('staff_can_switch_warehouse') !== 'false',
    requirePhotoOnShortReceive: map.get('require_photo_on_short_receive') === 'true',
    requirePhotoOnTransferDamage: map.get('require_photo_on_transfer_damage') !== 'false',
    bucketLabels: resolvedLabels,
    bucketStates: syncedBucketStates,
    gdriveFolderId: env.GDRIVE_FOLDER_ID || map.get('gdrive_folder_id') || '1jupCRoBu6cE7KxS_XjBd5eVvPpjUCezq',
    gdriveSheetId: env.GDRIVE_SHEET_ID || '1b6yWwaBb1VI-lckVnueycMdpu-MXHuVHSPtXNT5Z01I',
    gdriveConfigured: mode !== 'fallback_d1',
    gdriveMode: mode,
    pendingPhotosCount,
    stalePendingPhotosCount,
    lastBackupFailed,
    alertWebhookConfigured: Boolean((map.get('alert_webhook_url') || '').trim()),
  };
}

export function scopeSettingsForUser(settings: SystemSettingsDto, role: Role): SystemSettingsDto {
  if (role === 'admin') return settings;
  return {
    ...settings,
    gdriveFolderId: '',
    gdriveSheetId: '',
    gdriveMode: 'fallback_d1',
    pendingPhotosCount: 0,
    stalePendingPhotosCount: 0,
    lastBackupFailed: null,
    alertWebhookConfigured: settings.alertWebhookConfigured,
  };
}

export async function getAdminAlertSettings(db: D1Database, env: AppEnv): Promise<SystemSettingsDto> {
  const [base, rows] = await Promise.all([
    getSystemSettings(db, env),
    db.prepare("SELECT key, value FROM system_settings WHERE key = 'alert_webhook_url'").all<{
      key: string;
      value: string;
    }>(),
  ]);
  const map = new Map((rows.results || []).map((r) => [r.key, r.value]));
  const rawUrl = (map.get('alert_webhook_url') || '').trim();
  let preview = '';
  if (rawUrl) {
    try {
      const u = new URL(rawUrl);
      preview = `${u.origin}${u.pathname.slice(0, 18)}${u.pathname.length > 18 || u.search ? '…' : ''}`;
    } catch {
      preview = 'ตั้งค่าแล้ว';
    }
  }
  return {
    ...base,
    alertWebhookConfigured: Boolean(rawUrl),
    alertWebhookPreview: preview,
  };
}
