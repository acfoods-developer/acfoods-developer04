import { resolveBucketLabels } from '../../shared/types';
import { sanitizeFormulaText } from '../../shared/xlsx';
import { getSystemSettings, invalidateSettingsCache } from './auth';
import { logJson } from './crypto';
import { bangkokDateParts, computeTotals, mapWarehouse, WarehouseRow } from './db-helpers';
import {
  base64ToUint8,
  deleteFromR2,
  downloadFromGoogleDrive,
  getDriveMode,
  hasR2,
  SheetTabSync,
  syncSheetsViaGasBridge,
  trashFromGoogleDrive,
  uploadToGoogleDrive,
  uploadToR2,
} from './gdrive';
import { dispatchSystemAlert } from './notify';
import type { AppEnv } from './types';

const ORPHAN_PHOTO_TTL_MS = 24 * 60 * 60 * 1000;
const STALE_LOGIN_WINDOW_TTL_MS = 24 * 60 * 60 * 1000;

export async function pruneDatabaseHygiene(db: D1Database, now = Date.now(), env?: AppEnv): Promise<void> {
  try {
    const cutoff = now - ORPHAN_PHOTO_TTL_MS;
    const processedOrphanIds: string[] = [];
    if (env) {
      const orphans = await db
        .prepare(
          `SELECT id, storage_provider, file_key, gdrive_file_id FROM photos
           WHERE transfer_id IS NULL AND movement_id IS NULL AND consumable_req_id IS NULL
             AND taken_at < ?
           LIMIT 20`,
        )
        .bind(cutoff)
        .all<{
          id: string;
          storage_provider: string;
          file_key: string;
          gdrive_file_id: string | null;
        }>();
      for (const ph of orphans.results || []) {
        if (ph.storage_provider === 'r2' && ph.file_key) {
          await deleteFromR2(env, ph.file_key).catch(() => {});
        }
        if (ph.gdrive_file_id && getDriveMode(env) !== 'fallback_d1') {
          await trashFromGoogleDrive(env, ph.gdrive_file_id).catch(() => {});
        }
        processedOrphanIds.push(ph.id);
      }
    }
    const pruneStmts: D1PreparedStatement[] = [
      db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
      db
        .prepare('DELETE FROM login_attempts WHERE window_start < ? AND locked_until < ?')
        .bind(now - STALE_LOGIN_WINDOW_TTL_MS, now),
    ];
    if (processedOrphanIds.length > 0) {
      pruneStmts.push(
        db
          .prepare(`DELETE FROM photos WHERE id IN (${processedOrphanIds.map(() => '?').join(',')})`)
          .bind(...processedOrphanIds),
      );
    }
    await db.batch(pruneStmts);
  } catch (err) {
    logJson('warn', 'pruneDatabaseHygiene failed', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function recordDailySnapshots(db: D1Database, now = Date.now()): Promise<string> {
  const { date } = bangkokDateParts(now);
  const [whRows, totals] = await Promise.all([
    db.prepare('SELECT * FROM warehouses WHERE is_active = 1').all<WarehouseRow>(),
    computeTotals(db),
  ]);

  const stmts: D1PreparedStatement[] = [];
  stmts.push(
    db
      .prepare(
        `INSERT OR REPLACE INTO daily_stock_snapshots
         (snapshot_date, warehouse_id, warehouse_name, in_use, empty, damaged, destroy, in_transit, in_review, total, created_at)
         VALUES (?, 'ALL', 'ทุกคลัง', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(date, totals.inUse, totals.empty, totals.damaged, totals.destroy, totals.transit, totals.review, totals.total, now),
  );

  for (const raw of whRows.results || []) {
    const w = mapWarehouse(raw);
    stmts.push(
      db
        .prepare(
          `INSERT OR REPLACE INTO daily_stock_snapshots
           (snapshot_date, warehouse_id, warehouse_name, in_use, empty, damaged, destroy, in_transit, in_review, total, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
        )
        .bind(date, w.id, w.name, w.inUse, w.empty, w.damaged, w.destroy, w.total, now),
    );
  }

  await db.batch(stmts);
  return date;
}

export async function syncPendingPhotosToDrive(db: D1Database, env: AppEnv, limit = 25): Promise<number> {
  if (getDriveMode(env) === 'fallback_d1') return 0;

  const pending = await db
    .prepare(
      `SELECT id, kind, file_key, mime_type, taken_at
       FROM photos
       WHERE storage_provider = 'd1_pending' AND data_base64 IS NOT NULL
       ORDER BY taken_at ASC
       LIMIT ?`,
    )
    .bind(limit)
    .all<{
      id: string;
      kind: string;
      file_key: string;
      mime_type: string;
      taken_at: number;
    }>();

  let synced = 0;
  for (const p of pending.results || []) {
    try {
      const payloadRow = await db
        .prepare("SELECT data_base64 FROM photos WHERE id = ? AND storage_provider = 'd1_pending'")
        .bind(p.id)
        .first<{ data_base64: string | null }>();
      if (!payloadRow?.data_base64) continue;
      const { month } = bangkokDateParts(p.taken_at);
      const fileName = p.file_key.split('/').pop() || `${p.id}.jpg`;
      const bytes = base64ToUint8(payloadRow.data_base64);

      let uploaded: { id: string; webViewLink?: string } | undefined;
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          uploaded = await uploadToGoogleDrive(env, {
            subfolders: ['photos', month],
            fileName,
            mimeType: p.mime_type,
            bytes,
          });
          break;
        } catch (err) {
          if (attempt < 2) {
            await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
          } else {
            throw err;
          }
        }
      }

      const updRes = await db
        .prepare(
          `UPDATE photos
           SET storage_provider = 'gdrive', gdrive_file_id = ?, gdrive_web_link = ?, data_base64 = NULL
           WHERE id = ? AND storage_provider = 'd1_pending'`,
        )
        .bind(uploaded!.id, uploaded!.webViewLink || null, p.id)
        .run();
      if ((updRes.meta?.changes ?? 0) === 1) {
        synced++;
      }
    } catch (err) {
      logJson('warn', 'single pending photo drive sync failed', {
        photoId: p.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (synced > 0) {
    await invalidateSettingsCache(db, env);
  }
  return synced;
}

export async function syncPendingPhotosToR2(db: D1Database, env: AppEnv, limit = 25): Promise<number> {
  if (!hasR2(env)) return 0;

  const pending = await db
    .prepare(
      `SELECT id, kind, file_key, mime_type, taken_at
       FROM photos
       WHERE storage_provider = 'd1_pending' AND data_base64 IS NOT NULL
       ORDER BY taken_at ASC
       LIMIT ?`,
    )
    .bind(limit)
    .all<{
      id: string;
      kind: string;
      file_key: string;
      mime_type: string;
      taken_at: number;
    }>();

  let synced = 0;
  for (const p of pending.results || []) {
    try {
      const payloadRow = await db
        .prepare("SELECT data_base64 FROM photos WHERE id = ? AND storage_provider = 'd1_pending'")
        .bind(p.id)
        .first<{ data_base64: string | null }>();
      if (!payloadRow?.data_base64) continue;
      const bytes = base64ToUint8(payloadRow.data_base64);
      await uploadToR2(env, p.file_key, bytes, p.mime_type);
      const updRes = await db
        .prepare(
          `UPDATE photos
           SET storage_provider = 'r2', data_base64 = NULL
           WHERE id = ? AND storage_provider = 'd1_pending'`,
        )
        .bind(p.id)
        .run();
      if ((updRes.meta?.changes ?? 0) === 1) {
        synced++;
      }
    } catch (err) {
      logJson('warn', 'single pending photo r2 sync failed', {
        photoId: p.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (synced > 0) {
    await invalidateSettingsCache(db, env);
  }
  return synced;
}

export async function syncGdrivePhotosToR2(
  db: D1Database,
  env: AppEnv,
  limit = 25,
): Promise<{ synced: number; failed: number; remaining: number }> {
  const countRemaining = async (): Promise<number> => {
    const row = await db
      .prepare("SELECT COUNT(*) AS cnt FROM photos WHERE storage_provider = 'gdrive' AND gdrive_file_id IS NOT NULL")
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  };

  if (!hasR2(env) || getDriveMode(env) === 'fallback_d1') {
    return { synced: 0, failed: 0, remaining: await countRemaining() };
  }

  const rows = await db
    .prepare(
      `SELECT id, file_key, gdrive_file_id, mime_type
       FROM photos
       WHERE storage_provider = 'gdrive' AND gdrive_file_id IS NOT NULL
       ORDER BY taken_at DESC
       LIMIT ?`,
    )
    .bind(limit)
    .all<{
      id: string;
      file_key: string;
      gdrive_file_id: string;
      mime_type: string;
    }>();

  let synced = 0;
  let failed = 0;
  for (const p of rows.results || []) {
    try {
      const existingObj = env.PHOTOS_BUCKET ? await env.PHOTOS_BUCKET.head(p.file_key) : null;
      if (!existingObj) {
        const downloaded = await downloadFromGoogleDrive(env, p.gdrive_file_id);
        await uploadToR2(env, p.file_key, downloaded.bytes, downloaded.mimeType || p.mime_type);
      }
      const updRes = await db
        .prepare("UPDATE photos SET storage_provider = 'r2' WHERE id = ? AND storage_provider = 'gdrive'")
        .bind(p.id)
        .run();
      if ((updRes.meta?.changes ?? 0) === 1) {
        synced++;
      }
    } catch (err) {
      failed++;
      logJson('warn', 'single gdrive-to-r2 migration failed', {
        photoId: p.id,
        gdriveFileId: p.gdrive_file_id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  if (synced > 0) {
    await invalidateSettingsCache(db, env);
  }
  return { synced, failed, remaining: await countRemaining() };
}

function csvRow(cells: (string | number | null | undefined)[]): string {
  return cells
    .map((c) => {
      const s = typeof c === 'number' ? String(c) : sanitizeFormulaText(String(c ?? ''));
      return `"${s.replace(/"/g, '""')}"`;
    })
    .join(',');
}

export async function runBackup(
  db: D1Database,
  env: AppEnv,
  triggerType: 'cron' | 'manual',
): Promise<{
  runId: string;
  status: 'success' | 'failed';
  photosSynced: number;
  files: { name: string; id?: string; webViewLink?: string; kind: string }[];
  errorMessage: string | null;
}> {
  const now = Date.now();
  const STALE_RUNNING_MS = 16 * 60 * 1000;
  const runId = `BK-${crypto.randomUUID().slice(0, 10)}`;
  const folderId = env.GDRIVE_FOLDER_ID || '1jupCRoBu6cE7KxS_XjBd5eVvPpjUCezq';

  await db
    .prepare(
      `UPDATE backup_runs
       SET finished_at = ?, status = 'failed', error_message = COALESCE(error_message, 'หมดเวลาการสำรองข้อมูลก่อนเสร็จสิ้น')
       WHERE status = 'running' AND started_at < ?`,
    )
    .bind(now, now - STALE_RUNNING_MS)
    .run();

  const lockRes = await db
    .prepare(
      `INSERT INTO backup_runs (id, started_at, trigger_type, status, gdrive_folder_id)
       SELECT ?, ?, ?, 'running', ?
       WHERE NOT EXISTS (SELECT 1 FROM backup_runs WHERE status = 'running')`,
    )
    .bind(runId, now, triggerType, folderId)
    .run();

  if ((lockRes.meta?.changes ?? 0) !== 1) {
    const activeRun = await db
      .prepare("SELECT id FROM backup_runs WHERE status = 'running' ORDER BY started_at DESC LIMIT 1")
      .first<{ id: string }>();
    return {
      runId: activeRun?.id || runId,
      status: 'failed',
      photosSynced: 0,
      files: [],
      errorMessage: 'กำลังมีงานสำรองข้อมูลดำเนินการอยู่ กรุณารอสักครู่แล้วดำเนินการใหม่อีกครั้ง',
    };
  }

  let photosSynced = 0;

  try {
    await pruneDatabaseHygiene(db, now, env);
    const dateStr = await recordDailySnapshots(db, now);
    const { month, stamp } = bangkokDateParts(now);

    if (hasR2(env)) {
      photosSynced = await syncPendingPhotosToR2(db, env, 30);
      if (getDriveMode(env) !== 'fallback_d1') {
        const gdriveRes = await syncGdrivePhotosToR2(db, env, 30);
        photosSynced += gdriveRes.synced;
      }
    } else if (getDriveMode(env) !== 'fallback_d1') {
      photosSynced = await syncPendingPhotosToDrive(db, env, 30);
    }

    if (getDriveMode(env) === 'fallback_d1') {
      throw new Error(
        'บันทึก Daily Snapshot ลง D1 แล้ว แต่ยังไม่ได้ตั้งค่า Google Drive Secret (GDRIVE_CLIENT_ID / GDRIVE_CLIENT_SECRET / GDRIVE_REFRESH_TOKEN หรือ GDRIVE_BRIDGE_URL) จึงยังไม่สามารถอัปโหลดขึ้น Google Drive',
      );
    }

    const [
      warehouses,
      basketTypes,
      warehouseBasketStocks,
      users,
      vehicles,
      transfers,
      photos,
      adjReports,
      adjRows,
      movements,
      auditLogs,
      snapshots,
      consumablesRes,
      consReqsRes,
      consReqItemsRes,
      consStockLogsRes,
      consumableWarehouseStocksRes,
      sequencesRes,
      publicSettingsRes,
    ] = await db.batch([
      db.prepare('SELECT * FROM warehouses'),
      db.prepare('SELECT * FROM basket_types'),
      db.prepare('SELECT * FROM warehouse_basket_stocks'),
      db.prepare('SELECT id, name, username, role, warehouse_id, last_warehouse_id, is_active, created_at, updated_at FROM users'),
      db.prepare('SELECT * FROM vehicles'),
      db.prepare('SELECT * FROM transfers ORDER BY created_at DESC'),
      db.prepare(
        'SELECT id, transfer_id, movement_id, consumable_req_id, kind, storage_provider, file_key, gdrive_file_id, gdrive_web_link, mime_type, size_bytes, taken_by_id, taken_at FROM photos ORDER BY taken_at DESC',
      ),
      db.prepare('SELECT * FROM adjustment_reports ORDER BY created_at DESC'),
      db.prepare(
        `SELECT * FROM adjustment_report_rows
         ORDER BY report_id DESC`,
      ),
      db.prepare('SELECT * FROM movements ORDER BY at DESC'),
      db.prepare('SELECT * FROM audit_logs ORDER BY at DESC'),
      db.prepare('SELECT * FROM daily_stock_snapshots ORDER BY snapshot_date DESC'),
      db.prepare('SELECT * FROM consumables ORDER BY sort_order ASC, created_at ASC'),
      db.prepare('SELECT * FROM consumable_requisitions ORDER BY created_at DESC'),
      db.prepare(
        `SELECT * FROM consumable_requisition_items
         ORDER BY rowid DESC`,
      ),
      db.prepare('SELECT * FROM consumable_stock_logs ORDER BY created_at DESC'),
      db.prepare('SELECT * FROM consumable_warehouse_stocks ORDER BY warehouse_id, consumable_id'),
      db.prepare('SELECT * FROM sequences'),
      db.prepare("SELECT key, value, updated_at, updated_by FROM system_settings WHERE key NOT IN ('alert_webhook_url', 'session_hmac_fallback')"),
    ]);

    const totals = await computeTotals(db);

    const jsonPayload = JSON.stringify({
      exportedAt: new Date(now).toISOString(),
      dateICT: dateStr,
      totals,
      tables: {
        warehouses: warehouses.results,
        basket_types: basketTypes.results,
        warehouse_basket_stocks: warehouseBasketStocks.results,
        users: users.results,
        vehicles: vehicles.results,
        transfers: transfers.results,
        photos: photos.results,
        adjustment_reports: adjReports.results,
        adjustment_report_rows: adjRows.results,
        movements: movements.results,
        audit_logs: auditLogs.results,
        daily_stock_snapshots: snapshots.results,
        consumables: consumablesRes.results,
        consumable_requisitions: consReqsRes.results,
        consumable_requisition_items: consReqItemsRes.results,
        consumable_stock_logs: consStockLogsRes.results,
        consumable_warehouse_stocks: consumableWarehouseStocksRes.results,
        sequences: sequencesRes.results,
        system_settings: publicSettingsRes.results,
      },
    });

    const whList = (warehouses.results || []) as WarehouseRow[];
    const activeWhList = whList.filter((w) => w.is_active === 1);
    const settings = await getSystemSettings(db, env);
    const bl = resolveBucketLabels(settings.bucketLabels);
    const csvLines = [
      csvRow(['รายงานสรุปสต๊อกระบบจัดการวัสดุหมุนเวียน A&C ประจำวันที่', dateStr]),
      csvRow(['คลัง', 'ทั้งหมด', bl.inUse, bl.empty, bl.damaged, bl.destroy, 'ระหว่างขนส่ง', 'รอตรวจสอบ']),
      csvRow(['รวมทุกคลัง', totals.total, totals.inUse, totals.empty, totals.damaged, totals.destroy, totals.transit, totals.review]),
      ...activeWhList.map((raw) => {
        const w = mapWarehouse(raw);
        return csvRow([w.name, w.total, w.inUse, w.empty, w.damaged, w.destroy, '-', '-']);
      }),
    ];
    const csvBytes = new TextEncoder().encode('\uFEFF' + csvLines.join('\r\n'));
    const jsonBytes = new TextEncoder().encode(jsonPayload);

    const files: { name: string; id?: string; webViewLink?: string; kind: string }[] = [];

    const dbUp = await uploadToGoogleDrive(env, {
      subfolders: ['db-backups', month],
      fileName: `ac-basket-db-${stamp}.json`,
      mimeType: 'application/json',
      bytes: jsonBytes,
    });
    files.push({ name: dbUp.name, id: dbUp.id, webViewLink: dbUp.webViewLink, kind: 'db_json' });

    const repUp = await uploadToGoogleDrive(env, {
      subfolders: ['daily-reports', month],
      fileName: `stock-summary-${dateStr}.csv`,
      mimeType: 'text/csv; charset=utf-8',
      bytes: csvBytes,
    });
    files.push({ name: repUp.name, id: repUp.id, webViewLink: repUp.webViewLink, kind: 'daily_csv' });

    if (getDriveMode(env) === 'gas_bridge') {
      const fmtTs = (ms: unknown) =>
        ms ? new Date(Number(ms)).toLocaleString('th-TH', { timeZone: 'Asia/Bangkok' }) : '';
      const whNameById = new Map(whList.map((w) => [w.id, w.name]));
      const trList = (transfers.results || []) as Record<string, unknown>[];
      const mvList = (movements.results || []) as Record<string, unknown>[];
      const phList = (photos.results || []) as Record<string, unknown>[];
      const adjRList = (adjReports.results || []) as Record<string, unknown>[];
      const adjRowList = (adjRows.results || []) as Record<string, unknown>[];
      const vehList = (vehicles.results || []) as Record<string, unknown>[];
      const audList = (auditLogs.results || []) as Record<string, unknown>[];
      const snapList = (snapshots.results || []) as Record<string, unknown>[];
      const consList = (consumablesRes.results || []) as Record<string, unknown>[];
      const consReqList = (consReqsRes.results || []) as Record<string, unknown>[];
      const consReqItemList = (consReqItemsRes.results || []) as Record<string, unknown>[];
      const consReqById = new Map(consReqList.map((r) => [r.id as string, r]));
      const adjById = new Map(adjRList.map((r) => [r.id as string, r]));

      const tabs: SheetTabSync[] = [
        {
          name: 'ภาพรวมสต๊อก',
          rows: [
            ['รายการ', 'ทั้งหมด', bl.inUse, bl.empty, bl.damaged, bl.destroy, 'ระหว่างขนส่ง', 'รอตรวจสอบ', 'อัปเดตล่าสุด'],
            ['รวมทุกคลัง', totals.total, totals.inUse, totals.empty, totals.damaged, totals.destroy, totals.transit, totals.review, fmtTs(now)],
            ...activeWhList.map((raw) => {
              const w = mapWarehouse(raw);
              return [w.name, w.total, w.inUse, w.empty, w.damaged, w.destroy, 0, 0, fmtTs(now)];
            }),
          ],
        },
        {
          name: 'คลังสินค้า',
          rows: [
            ['รหัสคลัง', 'ชื่อคลัง', bl.inUse, bl.empty, bl.damaged, bl.destroy, 'รวม', 'สถานะ'],
            ...whList.map((raw) => {
              const w = mapWarehouse(raw);
              return [w.id, w.name, w.inUse, w.empty, w.damaged, w.destroy, w.total, w.isActive ? 'ใช้งาน' : 'ปิด'];
            }),
          ],
        },
        {
          name: 'งานขนส่ง',
          rows: [
            ['รหัสงาน', 'สถานะ', 'ต้นทาง', 'ปลายทาง', 'รถ', 'ขนส่ง', 'เบิก', 'ส่งมอบ', 'รับจริง', 'ผู้รับ', 'หมายเหตุผู้รับ', 'ผลตรวจ', 'เวลาเบิก', 'เวลาส่ง', 'เวลารับ'],
            ...trList.map((t) => [
              String(t.id ?? ''),
              String(t.status ?? ''),
              whNameById.get(String(t.from_warehouse_id ?? '')) || String(t.from_warehouse_id ?? ''),
              t.to_warehouse_id ? whNameById.get(String(t.to_warehouse_id)) || String(t.to_warehouse_id) : '-',
              String(t.vehicle_label || ''),
              String(t.driver_name || ''),
              Number(t.pick_qty ?? 0),
              t.deliv_qty !== null && t.deliv_qty !== undefined ? Number(t.deliv_qty) : '',
              t.recv_qty !== null && t.recv_qty !== undefined ? Number(t.recv_qty) : '',
              String(t.recv_by_name || ''),
              sanitizeFormulaText(String(t.recv_note || '')),
              String(t.resolution || ''),
              fmtTs(t.created_at),
              fmtTs(t.delivered_at),
              fmtTs(t.received_at),
            ]),
          ],
        },
        {
          name: 'ความเคลื่อนไหว',
          rows: [
            ['รหัส', 'เวลา', 'ประเภท', 'ต้นทาง', 'ปลายทาง', 'จำนวน', 'รหัสงาน', 'ผู้ดำเนินการ', 'หมายเหตุ'],
            ...mvList.map((m) => [
              String(m.id ?? ''),
              fmtTs(m.at),
              String(m.type ?? ''),
              m.from_warehouse_id ? whNameById.get(String(m.from_warehouse_id)) || String(m.from_warehouse_id) : '-',
              m.to_warehouse_id ? whNameById.get(String(m.to_warehouse_id)) || String(m.to_warehouse_id) : '-',
              Number(m.qty ?? 0),
              String(m.transfer_id || ''),
              String(m.actor_name || ''),
              sanitizeFormulaText(String(m.note || '')),
            ]),
          ],
        },
        {
          name: 'ปรับปรุงสต๊อก',
          rows: [
            ['รหัสรายงาน', 'เวลา', 'คลัง', 'ผู้ปรับ', 'ช่องสถานะ', 'ก่อน', 'หลัง', 'ผลต่าง', 'หมายเหตุ'],
            ...adjRowList.map((r) => {
              const rep = adjById.get(String(r.report_id ?? '')) || {};
              return [
                String(r.report_id ?? ''),
                fmtTs(rep.created_at),
                whNameById.get(String(rep.warehouse_id ?? '')) || String(rep.warehouse_id || ''),
                String(rep.actor_name || ''),
                String(r.bucket ?? ''),
                Number(r.qty_before ?? 0),
                Number(r.qty_after ?? 0),
                Number(r.qty_after ?? 0) - Number(r.qty_before ?? 0),
                sanitizeFormulaText(String(r.note || '')),
              ];
            }),
          ],
        },
        {
          name: 'รูปหลักฐาน',
          rows: [
            ['รหัสรูป', 'รหัสงาน', 'รหัสเคลื่อนไหว', 'รหัสเบิกวัสดุ', 'ประเภท', 'ที่เก็บ', 'Drive File ID', 'ลิงก์ดูรูป', 'เวลาถ่าย'],
            ...phList.map((p) => [
              String(p.id ?? ''),
              String(p.transfer_id || ''),
              String(p.movement_id || ''),
              String(p.consumable_req_id || ''),
              String(p.kind ?? ''),
              String(p.storage_provider ?? ''),
              String(p.gdrive_file_id || ''),
              String(p.gdrive_web_link || ''),
              fmtTs(p.taken_at),
            ]),
          ],
        },
        {
          name: 'ทะเบียนรถ',
          rows: [
            ['รหัสรถ', 'ชื่อเรียกรถ', 'ทะเบียน', 'สถานะ'],
            ...vehList.map((v) => [
              String(v.id ?? ''),
              String(v.label ?? ''),
              String(v.plate_no ?? ''),
              v.is_active === 1 ? 'ใช้งาน' : 'ปิด',
            ]),
          ],
        },
        {
          name: 'สต๊อกรายวัน',
          rows: [
            ['วันที่', 'รหัสคลัง', 'ชื่อคลัง', bl.inUse, bl.empty, bl.damaged, bl.destroy, 'ระหว่างขนส่ง', 'รอตรวจสอบ', 'รวม'],
            ...snapList.map((s) => [
              String(s.snapshot_date ?? ''),
              String(s.warehouse_id ?? ''),
              String(s.warehouse_name ?? ''),
              Number(s.in_use ?? 0),
              Number(s.empty ?? 0),
              Number(s.damaged ?? 0),
              Number(s.destroy ?? 0),
              Number(s.in_transit ?? 0),
              Number(s.in_review ?? 0),
              Number(s.total ?? 0),
            ]),
          ],
        },
        {
          name: 'ประวัติแก้ไข',
          rows: [
            ['รหัส', 'เวลา', 'ผู้แก้ไข', 'บทบาท', 'การกระทำ', 'รายละเอียด'],
            ...audList.map((a) => [
              String(a.id ?? ''),
              fmtTs(a.at),
              String(a.actor_name ?? ''),
              String(a.actor_role ?? ''),
              String(a.action ?? ''),
              sanitizeFormulaText(String(a.detail || '')),
            ]),
          ],
        },
        {
          name: 'วัสดุสิ้นเปลือง',
          rows: [
            ['รหัส', 'รายการวัสดุสิ้นเปลือง', 'ราคา/หน่วย (บาท)', 'หน่วย', 'จำนวนชิ้น', 'หน่วยย่อย', 'ต้นทุนเฉลี่ยต่อชิ้น', 'สต๊อกคงเหลือ', 'มูลค่าสต๊อก (บาท)', 'สถานะ', 'หมายเหตุ'],
            ...consList.map((item) => {
              const price = Number(item.unit_price ?? 0);
              const pieces = Math.max(1, Number(item.pieces_per_unit ?? 1));
              const avgCost = Math.round((price / pieces) * 1e4) / 1e4;
              const qty = Number(item.stock_qty ?? 0);
              return [
                String(item.code ?? ''),
                sanitizeFormulaText(String(item.name || '')),
                price,
                sanitizeFormulaText(String(item.unit || '')),
                pieces,
                sanitizeFormulaText(String(item.piece_unit || 'ชิ้น')),
                avgCost,
                qty,
                Math.round(price * qty * 100) / 100,
                item.is_active === 1 ? 'ใช้งาน' : 'ปิด',
                sanitizeFormulaText(String(item.note || '')),
              ];
            }),
          ],
        },
        {
          name: 'ประวัติเบิกวัสดุสิ้นเปลือง',
          rows: [
            ['อัปเดตล่าสุด', 'เลขใบเบิก', 'รายการ (คลัง)', 'รายการวัสดุสิ้นเปลือง', 'จำนวนที่เบิก', 'หน่วยที่เบิก', 'ราคา/หน่วยที่เบิก', 'รวมเป็นเงิน', 'ผู้ที่เบิก', 'รถขนส่ง', 'สถานะ', 'หมายเหตุ'],
            ...consReqItemList.map((it) => {
              const req = consReqById.get(String(it.requisition_id ?? '')) || {};
              return [
                fmtTs(req.created_at),
                String(it.requisition_id ?? ''),
                whNameById.get(String(req.warehouse_id ?? '')) || String(req.warehouse_id || ''),
                sanitizeFormulaText(`${String(it.consumable_name || '')} (${String(it.consumable_code || '')})`),
                Number(it.qty ?? 0),
                sanitizeFormulaText(String(it.unit || '')),
                Number(it.unit_price ?? 0),
                Number(it.line_total ?? 0),
                String(req.actor_name || ''),
                String(req.vehicle_label || ''),
                req.status === 'cancelled' ? 'ยกเลิก' : 'สำเร็จ',
                sanitizeFormulaText(String(req.status === 'cancelled' ? req.cancel_reason || '' : req.note || '')),
              ];
            }),
          ],
        },
      ];
      const sanitizedTabs: SheetTabSync[] = tabs.map((tab) => ({
        name: tab.name,
        rows: tab.rows.map((row) =>
          row.map((cell) => (typeof cell === 'number' ? cell : sanitizeFormulaText(String(cell ?? '')))),
        ),
      }));
      const sheetSynced = await syncSheetsViaGasBridge(env, sanitizedTabs);
      if (sheetSynced) {
        files.push({
          name: sheetSynced.name,
          id: sheetSynced.id,
          webViewLink: sheetSynced.webViewLink,
          kind: 'google_sheet',
        });
      }
    }

    await db
      .prepare(
        `UPDATE backup_runs
         SET finished_at = ?, status = 'success', files_json = ?, photos_synced = ?
         WHERE id = ?`,
      )
      .bind(Date.now(), JSON.stringify(files), photosSynced, runId)
      .run();
    await invalidateSettingsCache(db, env);

    logJson('info', 'backup completed', { runId, triggerType, photosSynced, filesCount: files.length });
    return { runId, status: 'success', photosSynced, files, errorMessage: null };
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const msg = rawMsg.length > 400 ? `${rawMsg.slice(0, 400)}…` : rawMsg;
    await db
      .prepare(
        `UPDATE backup_runs
         SET finished_at = ?, status = 'failed', error_message = ?, photos_synced = ?
         WHERE id = ?`,
      )
      .bind(Date.now(), msg, photosSynced, runId)
      .run();
    await invalidateSettingsCache(db, env);
    logJson('error', 'backup failed', { runId, triggerType, photosSynced, error: msg });
    await dispatchSystemAlert(
      db,
      env,
      '🚨 สำรองข้อมูล Google Drive ไม่สำเร็จ',
      `รหัสงาน: ${runId} (${triggerType})\nสาเหตุ: ${msg}`,
    ).catch(() => {});
    return { runId, status: 'failed', photosSynced, files: [], errorMessage: msg };
  }
}
