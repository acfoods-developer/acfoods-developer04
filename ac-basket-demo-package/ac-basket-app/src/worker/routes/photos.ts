import { Hono } from 'hono';
import type { PhotoKind } from '../../shared/types';
import type { HonoEnv } from '../lib/types';
import { getSystemSettings, getScopedWarehouseId, invalidateSettingsCache, requireAuth } from '../lib/auth';
import { logJson } from '../lib/crypto';
import { base64ToUint8, downloadFromGoogleDrive, storePhoto, uploadToR2 } from '../lib/gdrive';

export const photoRoutes = new Hono<HonoEnv>();

const ALLOWED_KINDS = new Set<PhotoKind>(['pick', 'deliver', 'receive', 'damage']);
const ALLOWED_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_BYTES = 1.5 * 1024 * 1024;
const PHOTO_UNAVAILABLE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" fill="#f1f5f9"/><text x="60" y="46" font-size="26" text-anchor="middle" dominant-baseline="central">📷</text><text x="60" y="82" font-size="15" text-anchor="middle" dominant-baseline="central" fill="#64748b" font-family="sans-serif">ไม่พร้อม</text></svg>';

photoRoutes.post('/uploads', requireAuth, async (c) => {
  const user = c.get('user');
  const form = await c.req.formData().catch(() => null);
  if (!form) {
    return c.json({ error: 'กรุณาส่งข้อมูลรูปภาพแบบ multipart/form-data' }, 400);
  }
  const kindRaw = String(form.get('kind') || '').trim();
  if (!ALLOWED_KINDS.has(kindRaw as PhotoKind)) {
    return c.json({ error: 'ประเภทรูปไม่ถูกต้อง' }, 400);
  }
  const fileEntry = form.get('file');
  if (!fileEntry || typeof fileEntry === 'string') {
    return c.json({ error: 'ไม่พบไฟล์รูปภาพ' }, 400);
  }
  const mimeType = fileEntry.type || 'image/jpeg';
  if (!ALLOWED_MIME.has(mimeType)) {
    return c.json({ error: 'รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP' }, 400);
  }
  if (fileEntry.size <= 0 || fileEntry.size > MAX_BYTES) {
    return c.json({ error: 'ขนาดรูปต้องไม่เกิน 1.5 MB' }, 400);
  }
  const bytes = new Uint8Array(await fileEntry.arrayBuffer());

  try {
    const saved = await storePhoto(c.env.DB, c.env, {
      kind: kindRaw as PhotoKind,
      bytes,
      mimeType,
      userId: user.id,
    });
    if (saved.storageProvider === 'd1_pending') {
      await invalidateSettingsCache(c.env.DB, c.env);
    }
    return c.json(
      {
        id: saved.id,
        url: `/api/photos/${encodeURIComponent(saved.id)}`,
        storageProvider: saved.storageProvider,
      },
      201,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : 'อัปโหลดรูปไม่สำเร็จ';
    logJson('error', 'photo upload failed', { userId: user.id, kind: kindRaw, error: message });
    return c.json({ error: message }, 500);
  }
});

photoRoutes.get('/photos/:id', requireAuth, async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');

  const row = await c.env.DB.prepare(
    `SELECT p.id, p.storage_provider, p.file_key, p.gdrive_file_id, p.mime_type, p.data_base64, p.taken_by_id,
            p.transfer_id, p.movement_id, p.consumable_req_id,
            t.driver_id AS tr_driver_id, t.from_warehouse_id AS tr_from_wh, t.to_warehouse_id AS tr_to_wh, t.status AS tr_status,
            m.from_warehouse_id AS mv_from_wh, m.to_warehouse_id AS mv_to_wh,
            cr.warehouse_id AS cr_wh, cr.actor_id AS cr_actor_id
     FROM photos p
     LEFT JOIN transfers t ON t.id = p.transfer_id
     LEFT JOIN movements m ON m.id = p.movement_id
     LEFT JOIN consumable_requisitions cr ON cr.id = p.consumable_req_id
     WHERE p.id = ?`,
  )
    .bind(id)
    .first<{
      id: string;
      storage_provider: string;
      file_key: string;
      gdrive_file_id: string | null;
      mime_type: string;
      data_base64: string | null;
      taken_by_id: string;
      transfer_id: string | null;
      movement_id: string | null;
      consumable_req_id: string | null;
      tr_driver_id: string | null;
      tr_from_wh: string | null;
      tr_to_wh: string | null;
      tr_status: string | null;
      mv_from_wh: string | null;
      mv_to_wh: string | null;
      cr_wh: string | null;
      cr_actor_id: string | null;
    }>();
  if (!row) {
    return c.json({ error: 'ไม่พบรูปภาพ' }, 404);
  }

  if (user.role === 'driver') {
    const canView = row.taken_by_id === user.id || row.tr_driver_id === user.id || row.cr_actor_id === user.id;
    if (!canView) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูรูปภาพของงานอื่น (ยกเว้น Admin)' }, 403);
    }
  } else if (user.role === 'staff') {
    const settings = await getSystemSettings(c.env.DB, c.env);
    const activeWh = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    const canView =
      row.taken_by_id === user.id ||
      row.cr_actor_id === user.id ||
      (!row.consumable_req_id &&
        activeWh &&
        (row.mv_from_wh === activeWh ||
          row.mv_to_wh === activeWh ||
          (row.tr_to_wh === activeWh && row.tr_status !== 'transit' && row.tr_status !== 'cancelled') ||
          (row.tr_from_wh === activeWh && row.tr_status !== 'cancelled')));
    if (!canView) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูรูปภาพของคลังอื่น' }, 403);
    }
  } else {
    const scopedWh = getScopedWarehouseId(user);
    if (scopedWh) {
      const canView =
        row.taken_by_id === user.id ||
        (row.tr_status === 'transit' && !row.tr_to_wh) ||
        row.tr_from_wh === scopedWh ||
        row.tr_to_wh === scopedWh ||
        row.mv_from_wh === scopedWh ||
        row.mv_to_wh === scopedWh ||
        row.cr_wh === scopedWh;
      if (!canView) {
        return c.json({ error: 'ไม่มีสิทธิ์ดูรูปภาพของคลังอื่น' }, 403);
      }
    }
  }

  if (row.storage_provider === 'd1_pending' && row.data_base64) {
    let bytes: Uint8Array;
    try {
      bytes = base64ToUint8(row.data_base64);
    } catch {
      return c.json({ error: 'ข้อมูลรูปภาพในระบบเสียหายหรือไม่สมบูรณ์' }, 500);
    }
    return new Response(bytes as unknown as BodyInit, {
      headers: {
        'Content-Type': row.mime_type || 'image/jpeg',
        'Cache-Control': 'private, max-age=3600',
      },
    });
  }

  if (row.storage_provider === 'r2' && c.env.PHOTOS_BUCKET) {
    const cache = (caches as unknown as { default: Cache }).default;
    const cacheKey = new Request(`https://cache.ac-basket.internal/photos/${encodeURIComponent(row.id)}`);
    const cached = await cache.match(cacheKey);
    if (cached) {
      return new Response(cached.body, {
        status: cached.status,
        headers: {
          'Content-Type': cached.headers.get('Content-Type') || row.mime_type || 'image/jpeg',
          'Cache-Control': 'private, max-age=86400',
        },
      });
    }

    const obj = await c.env.PHOTOS_BUCKET.get(row.file_key);
    let bytes: Uint8Array;
    let mimeType: string;

    if (obj) {
      mimeType = obj.httpMetadata?.contentType || row.mime_type || 'image/jpeg';
      bytes = new Uint8Array(await obj.arrayBuffer());
    } else if (row.gdrive_file_id) {
      let recovered: { bytes: Uint8Array; mimeType: string } | null = null;
      try {
        recovered = await downloadFromGoogleDrive(c.env, row.gdrive_file_id);
      } catch (err) {
        logJson('warn', 'r2 fallback drive recovery failed', {
          photoId: id,
          key: row.file_key,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      if (!recovered) {
        logJson('error', 'r2 photo not found', { photoId: id, key: row.file_key });
        return new Response(PHOTO_UNAVAILABLE_SVG, {
          status: 502,
          headers: {
            'Content-Type': 'image/svg+xml; charset=utf-8',
            'Cache-Control': 'no-store',
          },
        });
      }
      bytes = recovered.bytes;
      mimeType = recovered.mimeType || row.mime_type || 'image/jpeg';
      try {
        c.executionCtx.waitUntil(uploadToR2(c.env, row.file_key, bytes, mimeType).catch(() => {}));
      } catch {
        // Ignore in local test runtimes without executionCtx
      }
    } else {
      logJson('error', 'r2 photo not found', { photoId: id, key: row.file_key });
      return new Response(PHOTO_UNAVAILABLE_SVG, {
        status: 502,
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    const clientRes = new Response(bytes as unknown as BodyInit, {
      headers: {
        'Content-Type': mimeType,
        'Cache-Control': 'private, max-age=86400',
      },
    });
    try {
      const cacheRes = new Response(bytes as unknown as BodyInit, {
        headers: {
          'Content-Type': mimeType,
          'Cache-Control': 'public, max-age=86400',
        },
      });
      c.executionCtx.waitUntil(cache.put(cacheKey, cacheRes));
    } catch {
      // Ignore in local test runtimes without executionCtx
    }
    return clientRes;
  }

  if (row.storage_provider === 'gdrive' && row.gdrive_file_id) {
    const cache = (caches as unknown as { default: Cache }).default;
    const cacheKey = new Request(`https://cache.ac-basket.internal/photos/${encodeURIComponent(row.id)}`);
    const cached = await cache.match(cacheKey);
    if (cached) {
      return new Response(cached.body, {
        status: cached.status,
        headers: {
          'Content-Type': cached.headers.get('Content-Type') || row.mime_type || 'image/jpeg',
          'Cache-Control': 'private, max-age=86400',
        },
      });
    }

    let downloaded: { bytes: Uint8Array; mimeType: string } | null = null;
    let lastErr: unknown = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        downloaded = await downloadFromGoogleDrive(c.env, row.gdrive_file_id);
        break;
      } catch (err) {
        lastErr = err;
        const msg = err instanceof Error ? err.message : String(err);
        logJson('warn', 'gdrive photo read attempt failed', {
          photoId: id,
          attempt: attempt + 1,
          error: msg,
        });
        if (attempt === 0) {
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
      }
    }

    if (!downloaded) {
      const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
      logJson('error', 'gdrive photo read failed after retry', { photoId: id, error: msg });
      return new Response(PHOTO_UNAVAILABLE_SVG, {
        status: 502,
        headers: {
          'Content-Type': 'image/svg+xml; charset=utf-8',
          'Cache-Control': 'no-store',
        },
      });
    }

    const mimeType = downloaded.mimeType || row.mime_type || 'image/jpeg';
    const clientRes = new Response(downloaded.bytes as unknown as BodyInit, {
      headers: {
        'Content-Type': mimeType,
        'Cache-Control': 'private, max-age=86400',
      },
    });
    const cacheRes = new Response(downloaded.bytes as unknown as BodyInit, {
      headers: {
        'Content-Type': mimeType,
        'Cache-Control': 'public, max-age=86400',
      },
    });
    const backfillR2 = async () => {
      await cache.put(cacheKey, cacheRes);
      if (c.env.PHOTOS_BUCKET) {
        try {
          await uploadToR2(c.env, row.file_key, downloaded.bytes, mimeType);
          await c.env.DB.prepare("UPDATE photos SET storage_provider = 'r2' WHERE id = ? AND storage_provider = 'gdrive'")
            .bind(row.id)
            .run();
        } catch (err) {
          logJson('warn', 'lazy gdrive-to-r2 photo migration failed', {
            photoId: id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    };
    try {
      c.executionCtx.waitUntil(backfillR2());
    } catch {
      // Ignore in local test runtimes without executionCtx
    }
    return clientRes;
  }

  return c.json({ error: 'ไม่พบข้อมูลไฟล์รูปภาพ' }, 404);
});
