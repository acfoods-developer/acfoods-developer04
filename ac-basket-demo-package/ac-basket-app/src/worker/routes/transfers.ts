import { Hono } from 'hono';
import {
  DEFAULT_BASKET_TYPE_ID,
  resolveTypeBucketLabels,
  type TransferDto,
  type TransferResolution,
  type TransferStatus,
} from '../../shared/types';
import {
  adminDeleteReasonSchema,
  cancelTransferSchema,
  createTransferSchema,
  deliverTransferSchema,
  reassignTransferSchema,
  receiveTransferSchema,
  resolveTransferSchema,
} from '../../shared/validation';
import type { HonoEnv } from '../lib/types';
import { getScopedWarehouseId, getSystemSettings, invalidateSettingsCache, requireAuth, requireRole } from '../lib/auth';
import {
  extractRowBucketLabels,
  getWarehouseMap,
  hydrateTransfers,
  nextTransferId,
  type TransferRow,
} from '../lib/db-helpers';
import { deleteManyFromR2 } from '../lib/gdrive';
import { dispatchTransferAlert } from '../lib/notify';

export const transferRoutes = new Hono<HonoEnv>();

transferRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');
  const statusParam = c.req.query('status');
  const whParam = c.req.query('warehouseId');
  const btParam = c.req.query('basketTypeId');

  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (user.role === 'driver') {
    conditions.push('driver_id = ?');
    params.push(user.id);
    conditions.push(
      "(status IN ('transit', 'mgr') OR (status IN ('diff', 'resolved') AND notify_driver = 1 AND driver_ack = 0))",
    );
  } else if (user.role === 'staff') {
    const settings = await getSystemSettings(c.env.DB, c.env);
    const activeWh = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    if (!activeWh) {
      return c.json({ transfers: [] });
    }
    if (whParam && whParam !== 'all' && whParam !== activeWh) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูงานของคลังอื่นที่ไม่ได้เลือกดูอยู่' }, 403);
    }
    conditions.push('to_warehouse_id = ?');
    params.push(activeWh);
    conditions.push("status IN ('mgr', 'received', 'diff', 'resolved')");
  } else {
    const scopedWh = getScopedWarehouseId(user);
    if (scopedWh) {
      if (whParam && whParam !== 'all' && whParam !== scopedWh) {
        return c.json({ error: 'ไม่มีสิทธิ์ดูงานของคลังอื่น' }, 403);
      }
      conditions.push("(from_warehouse_id = ? OR to_warehouse_id = ? OR (status = 'transit' AND to_warehouse_id IS NULL))");
      params.push(scopedWh, scopedWh);
    } else if (whParam && whParam !== 'all') {
      conditions.push('(from_warehouse_id = ? OR to_warehouse_id = ?)');
      params.push(whParam, whParam);
    }
  }

  if (btParam && btParam !== 'all') {
    conditions.push('basket_type_id = ?');
    params.push(btParam);
  }

  const openStatusSet = new Set(['transit', 'mgr', 'diff']);
  let requestedStatuses: string[] | null = null;
  if (statusParam) {
    const allowed = new Set<TransferStatus>(['transit', 'mgr', 'received', 'diff', 'resolved', 'cancelled']);
    const list = Array.from(new Set(statusParam.split(',').filter((s) => allowed.has(s as TransferStatus))));
    if (list.length > 0) {
      requestedStatuses = list;
      conditions.push(`status IN (${list.map(() => '?').join(',')})`);
      params.push(...list);
    }
  }

  const needOpen = requestedStatuses === null || requestedStatuses.some((s) => openStatusSet.has(s));
  const needClosed = requestedStatuses === null || requestedStatuses.some((s) => !openStatusSet.has(s));
  const openConds = [...conditions, "status IN ('transit', 'mgr', 'diff')"];
  const closedConds = [...conditions, "status NOT IN ('transit', 'mgr', 'diff')"];

  const [openRows, closedRows] = await Promise.all([
    needOpen
      ? c.env.DB.prepare(`SELECT * FROM transfers WHERE ${openConds.join(' AND ')} ORDER BY created_at DESC, id DESC`)
          .bind(...params)
          .all<TransferRow>()
      : Promise.resolve({ results: [] as TransferRow[] }),
    needClosed
      ? c.env.DB.prepare(
          `SELECT * FROM transfers WHERE ${closedConds.join(' AND ')} ORDER BY created_at DESC, id DESC`,
        )
          .bind(...params)
          .all<TransferRow>()
      : Promise.resolve({ results: [] as TransferRow[] }),
  ]);

  const mergedRows = [...(openRows.results || []), ...(closedRows.results || [])].sort(
    (a, b) => Number(b.created_at) - Number(a.created_at) || b.id.localeCompare(a.id),
  );
  const transfers = await hydrateTransfers(c.env.DB, mergedRows);
  return c.json({ transfers });
});

transferRoutes.get('/drivers', requireAuth, requireRole('admin'), async (c) => {
  const rows = await c.env.DB.prepare(
    "SELECT id, name, username FROM users WHERE role = 'driver' AND is_active = 1 ORDER BY name ASC, created_at ASC",
  ).all<{ id: string; name: string; username: string }>();
  return c.json({ drivers: rows.results || [] });
});

async function resolveDuplicatePick(
  db: D1Database,
  idempotencyKey: string,
  driverId: string,
): Promise<{ status: 'match'; transfer: TransferDto } | { status: 'conflict' } | { status: 'none' }> {
  const dup = await db
    .prepare('SELECT * FROM transfers WHERE pick_idempotency_key = ?')
    .bind(idempotencyKey)
    .first<TransferRow>();
  if (!dup) return { status: 'none' };
  if (dup.driver_id !== driverId) return { status: 'conflict' };
  const [transfer] = await hydrateTransfers(db, [dup]);
  return { status: 'match', transfer };
}

transferRoutes.post('/', requireAuth, requireRole('driver'), async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = createTransferSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกข้อมูลเบิกให้ครบถ้วน' }, 400);
  }
  const { fromWarehouseId, toWarehouseId, vehicleId, basketTypeId, qty, photoIds, idempotencyKey } = parsed.data;
  const btId = basketTypeId || DEFAULT_BASKET_TYPE_ID;

  if (idempotencyKey) {
    const dupRes = await resolveDuplicatePick(c.env.DB, idempotencyKey, user.id);
    if (dupRes.status === 'match') {
      return c.json({ transfer: dupRes.transfer, deduplicated: true });
    }
    if (dupRes.status === 'conflict') {
      return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
  }

  const [whRow, destRow, vehRow, btRow, stockRow, settings] = await Promise.all([
    c.env.DB.prepare('SELECT id, name, in_use FROM warehouses WHERE id = ? AND is_active = 1')
      .bind(fromWarehouseId)
      .first<{ id: string; name: string; in_use: number }>(),
    toWarehouseId
      ? c.env.DB.prepare('SELECT id, name FROM warehouses WHERE id = ? AND is_active = 1')
          .bind(toWarehouseId)
          .first<{ id: string; name: string }>()
      : Promise.resolve(null),
    c.env.DB.prepare('SELECT id, label FROM vehicles WHERE id = ? AND is_active = 1')
      .bind(vehicleId)
      .first<{ id: string; label: string }>(),
    c.env.DB.prepare(
      'SELECT id, name, label_in_use, label_empty, label_damaged, label_destroy FROM basket_types WHERE id = ? AND is_active = 1',
    )
      .bind(btId)
      .first<{
        id: string;
        name: string;
        label_in_use: string | null;
        label_empty: string | null;
        label_damaged: string | null;
        label_destroy: string | null;
      }>(),
    c.env.DB.prepare('SELECT in_use FROM warehouse_basket_stocks WHERE warehouse_id = ? AND basket_type_id = ?')
      .bind(fromWarehouseId, btId)
      .first<{ in_use: number }>(),
    getSystemSettings(c.env.DB, c.env),
  ]);

  if (!whRow) return c.json({ error: 'ไม่พบคลังต้นทาง' }, 404);
  if (toWarehouseId && !destRow) return c.json({ error: 'ไม่พบคลังปลายทาง' }, 404);
  if (!vehRow) return c.json({ error: 'ไม่พบข้อมูลรถที่เลือก' }, 404);
  if (!btRow) return c.json({ error: 'ไม่พบประเภทที่เลือก หรือประเภทนี้ถูกปิดใช้งาน' }, 404);
  if (settings.requirePhotoOnTransferDamage && photoIds.length === 0) {
    return c.json({ error: 'กรุณาถ่ายรูปหลักฐานตอนเบิกอย่างน้อย 1 รูป' }, 400);
  }

  const availInUse = Number(stockRow?.in_use ?? 0);
  if (availInUse < qty) {
    const bl = resolveTypeBucketLabels(extractRowBucketLabels(btRow), settings.bucketLabels);
    return c.json({ error: `คลังต้นทางมี${btRow.name}ไม่พอ (${bl.inUse}มี ${availInUse})` }, 409);
  }

  if (photoIds.length > 0) {
    const phPlaceholders = photoIds.map(() => '?').join(',');
    const validPhotos = await c.env.DB.prepare(
      `SELECT id FROM photos
       WHERE id IN (${phPlaceholders})
         AND kind = 'pick'
         AND taken_by_id = ?
         AND transfer_id IS NULL
         AND consumable_req_id IS NULL
         AND movement_id IS NULL`,
    )
      .bind(...photoIds, user.id)
      .all<{ id: string }>();
    if ((validPhotos.results?.length ?? 0) !== photoIds.length) {
      return c.json({ error: 'รูปถ่ายตอนเบิกไม่ถูกต้องหรือถูกใช้งานแล้ว' }, 400);
    }
  }

  const id = await nextTransferId(c.env.DB);
  const now = Date.now();
  const mvId = `MV-${crypto.randomUUID().slice(0, 10)}`;
  const destId = destRow ? destRow.id : null;
  const destGuardSql = destId ? 'AND EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)' : '';
  const destGuardBinds = destId ? [destId] : [];
  const photoGuardSql =
    photoIds.length > 0
      ? `AND (SELECT COUNT(*) FROM photos WHERE id IN (${photoIds.map(() => '?').join(',')}) AND kind = 'pick' AND taken_by_id = ? AND transfer_id IS NULL AND consumable_req_id IS NULL AND movement_id IS NULL) = ?`
      : '';
  const photoGuardBinds = photoIds.length > 0 ? [...photoIds, user.id, photoIds.length] : [];

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO transfers
       (id, from_warehouse_id, to_warehouse_id, vehicle_id, vehicle_label, driver_id, driver_name,
        bucket, basket_type_id, status, pick_qty, created_at, pick_idempotency_key)
       SELECT ?, ?, ?, ?, ?, ?, ?, 'inUse', ?, 'transit', ?, ?, ?
       FROM warehouse_basket_stocks s
       JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
       WHERE s.warehouse_id = ? AND s.basket_type_id = ? AND s.in_use >= ? AND w.in_use >= ?
         ${destGuardSql}
         AND EXISTS (SELECT 1 FROM vehicles WHERE id = ? AND is_active = 1)
         AND EXISTS (SELECT 1 FROM basket_types WHERE id = ? AND is_active = 1) ${photoGuardSql}`,
    ).bind(
      id,
      whRow.id,
      destId,
      vehRow.id,
      vehRow.label,
      user.id,
      user.name,
      btId,
      qty,
      now,
      idempotencyKey || null,
      whRow.id,
      btId,
      qty,
      qty,
      ...destGuardBinds,
      vehRow.id,
      btId,
      ...photoGuardBinds,
    ),
    c.env.DB.prepare(
      `UPDATE warehouse_basket_stocks
       SET in_use = in_use - ?, version = version + 1, updated_at = ?
       WHERE warehouse_id = ? AND basket_type_id = ? AND in_use >= ? AND EXISTS (SELECT 1 FROM transfers WHERE id = ?)`,
    ).bind(qty, now, whRow.id, btId, qty, id),
    c.env.DB.prepare(
      `UPDATE warehouses
       SET in_use = in_use - ?, version = version + 1, updated_at = ?
       WHERE id = ? AND in_use >= ? AND EXISTS (SELECT 1 FROM transfers WHERE id = ?)`,
    ).bind(qty, now, whRow.id, qty, id),
    c.env.DB.prepare(
      `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, transfer_id, actor_id, actor_name, note)
       SELECT ?, ?, 'เบิกออก', ?, ?, ?, ?, ?, ?, ?, ?
       FROM transfers WHERE id = ?`,
    ).bind(mvId, now, whRow.id, destId, qty, btId, id, user.id, user.name, `ประเภท: ${btRow.name} · รถ: ${vehRow.label} · พนักงานขนส่ง: ${user.name}`, id),
  ];

  if (photoIds.length > 0) {
    const phPlaceholders = photoIds.map(() => '?').join(',');
    stmts.push(
      c.env.DB.prepare(
        `UPDATE photos
         SET transfer_id = ?
         WHERE id IN (${phPlaceholders})
           AND transfer_id IS NULL
           AND consumable_req_id IS NULL
           AND movement_id IS NULL
           AND taken_by_id = ?
           AND EXISTS (SELECT 1 FROM transfers WHERE id = ?)`,
      ).bind(id, ...photoIds, user.id, id),
    );
  }

  let results: D1Result[];
  try {
    results = await c.env.DB.batch(stmts);
  } catch (err) {
    if (idempotencyKey && err instanceof Error && err.message.includes('UNIQUE')) {
      const dupRes = await resolveDuplicatePick(c.env.DB, idempotencyKey, user.id);
      if (dupRes.status === 'match') return c.json({ transfer: dupRes.transfer, deduplicated: true });
      if (dupRes.status === 'conflict') return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
    throw err;
  }

  if ((results[0].meta?.changes ?? 0) !== 1 || (results[1].meta?.changes ?? 0) !== 1 || (results[2].meta?.changes ?? 0) !== 1) {
    if (idempotencyKey) {
      const dupRes = await resolveDuplicatePick(c.env.DB, idempotencyKey, user.id);
      if (dupRes.status === 'match') return c.json({ transfer: dupRes.transfer, deduplicated: true });
      if (dupRes.status === 'conflict') return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
    return c.json({ error: `คลังต้นทางมี${btRow.name}ไม่พอ หรือข้อมูลอ้างอิง/รูปภาพเปลี่ยนแปลงระหว่างทำรายการ` }, 409);
  }

  const created = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  const [transfer] = created ? await hydrateTransfers(c.env.DB, [created]) : [];
  return c.json({ transfer }, 201);
});

transferRoutes.post('/:id/deliver', requireAuth, requireRole('driver'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = deliverTransferSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกข้อมูลส่งมอบให้ครบถ้วน' }, 400);
  }
  const { toWarehouseId, qty, photoIds, idempotencyKey } = parsed.data;

  const existing = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  if (!existing) return c.json({ error: 'ไม่พบงานขนส่ง' }, 404);
  if (existing.driver_id !== user.id) {
    return c.json({ error: 'ส่งมอบได้เฉพาะงานของคุณเท่านั้น' }, 403);
  }
  if (idempotencyKey && existing.deliver_idempotency_key === idempotencyKey) {
    const [transfer] = await hydrateTransfers(c.env.DB, [existing]);
    return c.json({ transfer, deduplicated: true });
  }
  if (existing.status !== 'transit') return c.json({ error: 'งานนี้ถูกแจ้งส่งมอบแล้ว' }, 409);
  if (qty > existing.pick_qty) {
    return c.json({ error: `จำนวนส่งมอบต้องไม่เกินจำนวนที่เบิก (${existing.pick_qty})` }, 400);
  }

  const [destWh, settings] = await Promise.all([
    c.env.DB.prepare('SELECT id FROM warehouses WHERE id = ? AND is_active = 1')
      .bind(toWarehouseId)
      .first(),
    getSystemSettings(c.env.DB, c.env),
  ]);
  if (!destWh) return c.json({ error: 'ไม่พบคลังปลายทาง' }, 404);
  if (settings.requirePhotoOnTransferDamage && photoIds.length === 0) {
    return c.json({ error: 'กรุณาถ่ายรูปหลักฐานตอนส่งมอบอย่างน้อย 1 รูป' }, 400);
  }

  if (photoIds.length > 0) {
    const phPlaceholders = photoIds.map(() => '?').join(',');
    const validPhotos = await c.env.DB.prepare(
      `SELECT id FROM photos
       WHERE id IN (${phPlaceholders})
         AND kind = 'deliver'
         AND taken_by_id = ?
         AND transfer_id IS NULL
         AND consumable_req_id IS NULL
         AND movement_id IS NULL`,
    )
      .bind(...photoIds, user.id)
      .all<{ id: string }>();
    if ((validPhotos.results?.length ?? 0) !== photoIds.length) {
      return c.json({ error: 'รูปถ่ายตอนส่งมอบไม่ถูกต้องหรือถูกใช้งานแล้ว' }, 400);
    }
  }

  const now = Date.now();
  const mvId = `MV-${crypto.randomUUID().slice(0, 10)}`;
  const delivGuardSql =
    `AND EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)` +
    (photoIds.length > 0
      ? ` AND (SELECT COUNT(*) FROM photos WHERE id IN (${photoIds.map(() => '?').join(',')}) AND kind = 'deliver' AND taken_by_id = ? AND transfer_id IS NULL AND consumable_req_id IS NULL AND movement_id IS NULL) = ?`
      : '');
  const delivGuardBinds =
    photoIds.length > 0 ? [toWarehouseId, ...photoIds, user.id, photoIds.length] : [toWarehouseId];

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, transfer_id, actor_id, actor_name, note)
       SELECT ?, ?, 'แจ้งส่งมอบ', from_warehouse_id, ?, ?, basket_type_id, id, ?, ?, ''
       FROM transfers WHERE id = ? AND driver_id = ? AND status = 'transit' ${delivGuardSql}`,
    ).bind(mvId, now, toWarehouseId, qty, user.id, user.name, id, user.id, ...delivGuardBinds),
  ];

  stmts.push(
    c.env.DB.prepare(
      `UPDATE transfers
       SET to_warehouse_id = ?, deliv_qty = ?, status = 'mgr', delivered_at = ?, deliver_idempotency_key = ?
       WHERE id = ? AND driver_id = ? AND status = 'transit' ${delivGuardSql}`,
    ).bind(toWarehouseId, qty, now, idempotencyKey || null, id, user.id, ...delivGuardBinds),
  );
  const updateTransferIdx = stmts.length - 1;

  if (photoIds.length > 0) {
    const phPlaceholders = photoIds.map(() => '?').join(',');
    stmts.push(
      c.env.DB.prepare(
        `UPDATE photos
         SET transfer_id = ?
         WHERE id IN (${phPlaceholders})
           AND transfer_id IS NULL
           AND consumable_req_id IS NULL
           AND movement_id IS NULL
           AND taken_by_id = ?
           AND EXISTS (SELECT 1 FROM transfers WHERE id = ? AND driver_id = ? AND status = 'mgr' AND delivered_at = ?)
           AND EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)`,
      ).bind(id, ...photoIds, user.id, id, user.id, now, toWarehouseId),
    );
  }

  let results: D1Result[];
  try {
    results = await c.env.DB.batch(stmts);
  } catch (err) {
    if (idempotencyKey && err instanceof Error && err.message.includes('UNIQUE')) {
      const dup = await c.env.DB.prepare('SELECT * FROM transfers WHERE deliver_idempotency_key = ?')
        .bind(idempotencyKey)
        .first<TransferRow>();
      if (dup && dup.id === id && dup.driver_id === user.id) {
        const [transfer] = await hydrateTransfers(c.env.DB, [dup]);
        return c.json({ transfer, deduplicated: true });
      }
      if (dup) return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
    throw err;
  }

  if ((results[updateTransferIdx].meta?.changes ?? 0) !== 1) {
    if (idempotencyKey) {
      const dup = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ? AND deliver_idempotency_key = ?')
        .bind(id, idempotencyKey)
        .first<TransferRow>();
      if (dup) {
        const [transfer] = await hydrateTransfers(c.env.DB, [dup]);
        return c.json({ transfer, deduplicated: true });
      }
    }
    return c.json({ error: 'สถานะงาน คลังปลายทาง หรือรูปหลักฐานเปลี่ยนแปลงแล้ว กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }

  const updated = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  const [transfer] = updated ? await hydrateTransfers(c.env.DB, [updated]) : [];
  if (transfer) {
    try {
      c.executionCtx.waitUntil(dispatchTransferAlert(c.env.DB, c.env, 'deliver', transfer));
    } catch {
      // Ignore in tests
    }
  }
  return c.json({ transfer });
});

transferRoutes.post('/:id/receive', requireAuth, requireRole('staff', 'manager', 'admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = receiveTransferSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกจำนวนรับเข้าให้ถูกต้อง' }, 400);
  }
  const { qty, damagedQty: rawDamagedQty, note, photoIds, idempotencyKey } = parsed.data;
  const damagedQty = Math.max(0, Math.min(qty, rawDamagedQty ?? 0));
  const goodQty = qty - damagedQty;

  const existing = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  if (!existing) return c.json({ error: 'ไม่พบงานขนส่ง' }, 404);
  if (!existing.to_warehouse_id) {
    return c.json({ error: 'งานนี้ยังไม่ได้ระบุคลังปลายทาง' }, 409);
  }

  const settings = await getSystemSettings(c.env.DB, c.env);
  if (user.role === 'staff') {
    const activeWh = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    if (!activeWh || existing.to_warehouse_id !== activeWh) {
      return c.json({ error: 'งานนี้ไม่ได้ส่งมาที่คลังที่คุณกำลังดูอยู่' }, 403);
    }
  } else {
    const scopedWh = getScopedWarehouseId(user);
    if (scopedWh && existing.to_warehouse_id !== scopedWh) {
      return c.json({ error: 'ไม่มีสิทธิ์ตรวจรับงานของคลังอื่น' }, 403);
    }
  }

  if (idempotencyKey && existing.receive_idempotency_key === idempotencyKey) {
    const [transfer] = await hydrateTransfers(c.env.DB, [existing]);
    return c.json({ transfer, deduplicated: true });
  }
  if (existing.status !== 'mgr') {
    return c.json({ error: 'งานนี้ถูกรับเข้าคลังแล้วหรือยังไม่พร้อมรับ' }, 409);
  }
  if (qty > existing.pick_qty) {
    return c.json({ error: `จำนวนรับจริงต้องอยู่ระหว่าง 0 ถึง ${existing.pick_qty}` }, 400);
  }

  const diff = existing.pick_qty - qty;
  if (diff > 0 && settings.requirePhotoOnShortReceive && photoIds.length === 0) {
    return c.json({ error: 'กรุณาถ่ายรูปหลักฐานเมื่อรับวัสดุไม่ครบ' }, 400);
  }

  if (photoIds.length > 0) {
    const phPlaceholders = photoIds.map(() => '?').join(',');
    const validPhotos = await c.env.DB.prepare(
      `SELECT id FROM photos
       WHERE id IN (${phPlaceholders})
         AND kind = 'receive'
         AND taken_by_id = ?
         AND transfer_id IS NULL
         AND consumable_req_id IS NULL
         AND movement_id IS NULL`,
    )
      .bind(...photoIds, user.id)
      .all<{ id: string }>();
    if ((validPhotos.results?.length ?? 0) !== photoIds.length) {
      return c.json({ error: 'รูปถ่ายตอนตรวจรับไม่ถูกต้องหรือถูกใช้งานแล้ว' }, 400);
    }
  }

  const destWh = await c.env.DB.prepare('SELECT name FROM warehouses WHERE id = ?')
    .bind(existing.to_warehouse_id)
    .first<{ name: string }>();
  const destName = destWh?.name ?? existing.to_warehouse_id;
  const btId = existing.basket_type_id || DEFAULT_BASKET_TYPE_ID;

  const now = Date.now();
  const nextStatus: TransferStatus = diff > 0 ? 'diff' : 'received';
  const actorTag = user.role === 'staff' ? 'พนักงานคลังยืนยัน' : 'ผู้จัดการยืนยัน';
  const dmgSplitTag = damagedQty > 0 ? ` (สภาพดี ${goodQty} · ชำรุด ${damagedQty})` : '';
  const recvNoteMsg = actorTag + dmgSplitTag + (note ? ` – ${note}` : '');
  const storedRecvNote =
    damagedQty > 0 ? [note, `สภาพดี ${goodQty} / ชำรุด ${damagedQty}`].filter(Boolean).join(' · ') : note;

  if (qty > 0) {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO warehouse_basket_stocks
       (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
       VALUES (?, ?, 0, 0, 0, 0, 1, ?)`,
    )
      .bind(existing.to_warehouse_id, btId, now)
      .run();
  }

  const recvPhotoGuardSql =
    photoIds.length > 0
      ? `AND (SELECT COUNT(*) FROM photos WHERE id IN (${photoIds.map(() => '?').join(',')}) AND kind = 'receive' AND taken_by_id = ? AND transfer_id IS NULL AND consumable_req_id IS NULL AND movement_id IS NULL) = ?`
      : '';
  const recvPhotoGuardBinds = photoIds.length > 0 ? [...photoIds, user.id, photoIds.length] : [];

  const stmts: D1PreparedStatement[] = [];
  if (qty > 0) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE warehouse_basket_stocks
         SET in_use = in_use + ?, damaged = damaged + ?, version = version + 1, updated_at = ?
         WHERE warehouse_id = ? AND basket_type_id = ? AND EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status = 'mgr') ${recvPhotoGuardSql}`,
      ).bind(goodQty, damagedQty, now, existing.to_warehouse_id, btId, id, ...recvPhotoGuardBinds),
      c.env.DB.prepare(
        `UPDATE warehouses
         SET in_use = in_use + ?, damaged = damaged + ?, version = version + 1, updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status = 'mgr') ${recvPhotoGuardSql}`,
      ).bind(goodQty, damagedQty, now, existing.to_warehouse_id, id, ...recvPhotoGuardBinds),
    );
  }

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, transfer_id, actor_id, actor_name, note)
       SELECT ?, ?, 'รับเข้า', from_warehouse_id, to_warehouse_id, ?, basket_type_id, id, ?, ?, ?
       FROM transfers WHERE id = ? AND status = 'mgr' ${recvPhotoGuardSql}`,
    ).bind(`MV-${crypto.randomUUID().slice(0, 10)}`, now, qty, user.id, user.name, recvNoteMsg, id, ...recvPhotoGuardBinds),
  );

  if (damagedQty > 0) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, transfer_id, actor_id, actor_name, note)
         SELECT ?, ?, 'แจ้งชำรุด', to_warehouse_id, to_warehouse_id, ?, basket_type_id, id, ?, ?, ?
         FROM transfers WHERE id = ? AND status = 'mgr' ${recvPhotoGuardSql}`,
      ).bind(
        `MV-${crypto.randomUUID().slice(0, 10)}`,
        now,
        damagedQty,
        user.id,
        user.name,
        `คัดแยกชำรุดตอนตรวจรับงาน ${id}` + (note ? ` – ${note}` : ''),
        id,
        ...recvPhotoGuardBinds,
      ),
    );
  }

  if (diff > 0) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, transfer_id, actor_id, actor_name, note)
         SELECT ?, ?, 'วัสดุหาย', from_warehouse_id, to_warehouse_id, ?, basket_type_id, id, ?, ?, ?
         FROM transfers WHERE id = ? AND status = 'mgr' ${recvPhotoGuardSql}`,
      ).bind(
        `MV-${crypto.randomUUID().slice(0, 10)}`,
        now + 1,
        diff,
        user.id,
        user.name,
        'รอผู้จัดการตรวจสอบ' + (note ? ` – ${note}` : ''),
        id,
        ...recvPhotoGuardBinds,
      ),
      c.env.DB.prepare(
        `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, transfer_id, actor_id, actor_name, note)
         SELECT ?, ?, 'แจ้งขนส่ง', from_warehouse_id, to_warehouse_id, ?, basket_type_id, id, ?, ?, ?
         FROM transfers WHERE id = ? AND status = 'mgr' ${recvPhotoGuardSql}`,
      ).bind(
        `MV-${crypto.randomUUID().slice(0, 10)}`,
        now + 2,
        diff,
        user.id,
        user.name,
        `วัสดุไม่ครบ ${diff} แจ้ง ${existing.driver_name}`,
        id,
        ...recvPhotoGuardBinds,
      ),
    );
  }

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       SELECT ?, ?, ?, ?, ?, 'ตรวจรับวัสดุ', ?
       FROM transfers WHERE id = ? AND status = 'mgr' ${recvPhotoGuardSql}`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      `${id}: รับ ${qty} จาก ${existing.pick_qty}${damagedQty > 0 ? ` (ดี ${goodQty}, ชำรุด ${damagedQty})` : ''} → ${destName}${diff > 0 ? ` (วัสดุหาย ${diff})` : ' (ครบ)'}`,
      id,
      ...recvPhotoGuardBinds,
    ),
    c.env.DB.prepare(
      `UPDATE transfers
       SET status = ?, recv_qty = ?, recv_by_id = ?, recv_by_name = ?, recv_note = ?,
           notify_driver = ?, driver_ack = 0, received_at = ?, receive_idempotency_key = ?
       WHERE id = ? AND status = 'mgr' ${recvPhotoGuardSql}`,
    ).bind(
      nextStatus,
      qty,
      user.id,
      user.name,
      storedRecvNote,
      diff > 0 ? 1 : 0,
      now,
      idempotencyKey || null,
      id,
      ...recvPhotoGuardBinds,
    ),
  );
  const flipTransferIdx = stmts.length - 1;

  if (photoIds.length > 0) {
    const phPlaceholders = photoIds.map(() => '?').join(',');
    stmts.push(
      c.env.DB.prepare(
        `UPDATE photos
         SET transfer_id = ?
         WHERE id IN (${phPlaceholders})
           AND transfer_id IS NULL
           AND consumable_req_id IS NULL
           AND movement_id IS NULL
           AND taken_by_id = ?
           AND EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status IN ('received', 'diff') AND received_at = ?)`,
      ).bind(id, ...photoIds, user.id, id, now),
    );
  }

  let results: D1Result[];
  try {
    results = await c.env.DB.batch(stmts);
  } catch (err) {
    if (idempotencyKey && err instanceof Error && err.message.includes('UNIQUE')) {
      const dup = await c.env.DB.prepare('SELECT * FROM transfers WHERE receive_idempotency_key = ?')
        .bind(idempotencyKey)
        .first<TransferRow>();
      if (dup && dup.id === id) {
        const [transfer] = await hydrateTransfers(c.env.DB, [dup]);
        return c.json({ transfer, deduplicated: true });
      }
      if (dup) return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
    throw err;
  }

  const flipRes = results[flipTransferIdx];
  if ((flipRes.meta?.changes ?? 0) !== 1) {
    if (idempotencyKey) {
      const dup = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ? AND receive_idempotency_key = ?')
        .bind(id, idempotencyKey)
        .first<TransferRow>();
      if (dup) {
        const [transfer] = await hydrateTransfers(c.env.DB, [dup]);
        return c.json({ transfer, deduplicated: true });
      }
    }
    return c.json({ error: 'งานนี้ถูกรับเข้าคลังไปแล้ว หรือรูปหลักฐานเปลี่ยนแปลงระหว่างทำรายการ' }, 409);
  }

  const updated = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  const [transfer] = updated ? await hydrateTransfers(c.env.DB, [updated]) : [];
  if (diff > 0 && transfer) {
    try {
      c.executionCtx.waitUntil(dispatchTransferAlert(c.env.DB, c.env, 'diff', transfer));
    } catch {
      // Ignore in tests
    }
  }
  return c.json({ transfer });
});

transferRoutes.post('/:id/ack-lost', requireAuth, requireRole('driver'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const res = await c.env.DB.prepare(
    `UPDATE transfers
     SET driver_ack = 1, driver_ack_at = ?
     WHERE id = ? AND driver_id = ? AND notify_driver = 1`,
  )
    .bind(Date.now(), id, user.id)
    .run();
  if ((res.meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่พบแจ้งเตือนของงานนี้' }, 404);
  }
  return c.json({ ok: true });
});

transferRoutes.post('/:id/resolve', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = resolveTransferSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'กรุณาเลือกผลการตรวจสอบ' }, 400);

  const [existing, settings] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>(),
    getSystemSettings(c.env.DB, c.env),
  ]);
  if (!existing) return c.json({ error: 'ไม่พบงานขนส่ง' }, 404);
  const scopedWh = getScopedWarehouseId(user);
  if (scopedWh && existing.to_warehouse_id !== scopedWh) {
    return c.json({ error: 'ไม่มีสิทธิ์ปิดเรื่องวัสดุหายของคลังอื่น' }, 403);
  }
  if (existing.status !== 'diff' || !existing.to_warehouse_id || existing.recv_qty === null) {
    return c.json({ error: 'งานนี้ไม่อยู่ในสถานะรอตรวจสอบ' }, 409);
  }

  const diff = existing.pick_qty - existing.recv_qty;
  const btId = existing.basket_type_id || DEFAULT_BASKET_TYPE_ID;
  const btRow = await c.env.DB.prepare(
    'SELECT label_in_use, label_empty, label_damaged, label_destroy FROM basket_types WHERE id = ?',
  )
    .bind(btId)
    .first<{
      label_in_use: string | null;
      label_empty: string | null;
      label_damaged: string | null;
      label_destroy: string | null;
    }>();
  const { result, note } = parsed.data;
  const bl = resolveTypeBucketLabels(extractRowBucketLabels(btRow), settings.bucketLabels);
  const labelMap: Record<TransferResolution, string> = {
    found: `พบวัสดุ เข้าคลังปลายทาง (${bl.inUse})`,
    damaged: bl.damaged,
    lost: 'สูญหาย ตัดออกจากระบบ',
  };
  const txt = labelMap[result];
  const now = Date.now();

  if (result === 'found' || result === 'damaged') {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO warehouse_basket_stocks
       (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
       VALUES (?, ?, 0, 0, 0, 0, 1, ?)`,
    )
      .bind(existing.to_warehouse_id, btId, now)
      .run();
  }

  const stmts: D1PreparedStatement[] = [];
  if (result === 'found') {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE warehouse_basket_stocks
         SET in_use = in_use + ?, version = version + 1, updated_at = ?
         WHERE warehouse_id = ? AND basket_type_id = ? AND EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status = 'diff')`,
      ).bind(diff, now, existing.to_warehouse_id, btId, id),
      c.env.DB.prepare(
        `UPDATE warehouses
         SET in_use = in_use + ?, version = version + 1, updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status = 'diff')`,
      ).bind(diff, now, existing.to_warehouse_id, id),
    );
  } else if (result === 'damaged') {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE warehouse_basket_stocks
         SET damaged = damaged + ?, version = version + 1, updated_at = ?
         WHERE warehouse_id = ? AND basket_type_id = ? AND EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status = 'diff')`,
      ).bind(diff, now, existing.to_warehouse_id, btId, id),
      c.env.DB.prepare(
        `UPDATE warehouses
         SET damaged = damaged + ?, version = version + 1, updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status = 'diff')`,
      ).bind(diff, now, existing.to_warehouse_id, id),
    );
  }

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, transfer_id, actor_id, actor_name, note)
       SELECT ?, ?, 'ปิดเรื่องวัสดุหาย', from_warehouse_id, to_warehouse_id, ?, basket_type_id, id, ?, ?, ?
       FROM transfers WHERE id = ? AND status = 'diff'`,
    ).bind(`MV-${crypto.randomUUID().slice(0, 10)}`, now, diff, user.id, user.name, txt + (note ? ` – ${note}` : ''), id),
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       SELECT ?, ?, ?, ?, ?, 'ปิดเรื่องวัสดุหาย', ?
       FROM transfers WHERE id = ? AND status = 'diff'`,
    ).bind(`AU-${crypto.randomUUID().slice(0, 10)}`, now, user.id, user.name, user.role, `${id}: ${diff} → ${txt}`, id),
    c.env.DB.prepare(
      `UPDATE transfers
       SET status = 'resolved', resolution = ?, resolution_note = ?, resolved_by_id = ?, resolved_by_name = ?, resolved_at = ?
       WHERE id = ? AND status = 'diff'`,
    ).bind(result, note, user.id, user.name, now, id),
  );

  const results = await c.env.DB.batch(stmts);
  if ((results[results.length - 1].meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'รายการนี้ถูกปิดเรื่องไปแล้ว' }, 409);
  }

  const updated = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  const [transfer] = updated ? await hydrateTransfers(c.env.DB, [updated]) : [];
  return c.json({ transfer });
});

transferRoutes.post('/:id/cancel', requireAuth, requireRole('admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = cancelTransferSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณาระบุเหตุผลในการยกเลิก/ตีกลับงาน' }, 400);
  }
  const { reason, idempotencyKey } = parsed.data;

  if (idempotencyKey) {
    const dup = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ? AND cancel_idempotency_key = ?')
      .bind(id, idempotencyKey)
      .first<TransferRow>();
    if (dup) {
      const [transfer] = await hydrateTransfers(c.env.DB, [dup]);
      return c.json({ transfer, deduplicated: true });
    }
  }

  const existing = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  if (!existing) return c.json({ error: 'ไม่พบงานขนส่ง' }, 404);
  if (existing.status !== 'transit' && existing.status !== 'mgr') {
    return c.json({ error: 'ยกเลิก/ตีกลับได้เฉพาะงานที่ยังไม่ถูกรับเข้าคลัง (ระหว่างขนส่งหรือรอตรวจรับ)' }, 409);
  }

  const fromWh = await c.env.DB.prepare('SELECT name FROM warehouses WHERE id = ?')
    .bind(existing.from_warehouse_id)
    .first<{ name: string }>();
  const fromName = fromWh?.name ?? existing.from_warehouse_id;
  const btId = existing.basket_type_id || DEFAULT_BASKET_TYPE_ID;

  const now = Date.now();
  const mvId = `MV-${crypto.randomUUID().slice(0, 10)}`;
  const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;
  const mvNote = `ตีกลับคืน ${fromName} – ${reason}`;

  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO warehouse_basket_stocks
     (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
     VALUES (?, ?, 0, 0, 0, 0, 1, ?)`,
  )
    .bind(existing.from_warehouse_id, btId, now)
    .run();

  let results: D1Result[];
  try {
    results = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
         SELECT ?, ?, ?, ?, ?, 'ยกเลิก/ตีกลับงาน', ?
         WHERE EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status IN ('transit', 'mgr'))`,
      ).bind(auId, now, user.id, user.name, user.role, `${id}: คืน ${existing.pick_qty} → ${fromName} (เหตุผล: ${reason})`, id),
      c.env.DB.prepare(
        `UPDATE transfers
         SET status = 'cancelled', cancel_reason = ?, cancelled_by_id = ?, cancelled_by_name = ?, cancelled_at = ?, cancel_idempotency_key = ?
         WHERE id = ? AND status IN ('transit', 'mgr') AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(reason, user.id, user.name, now, idempotencyKey || null, id, auId),
      c.env.DB.prepare(
        `UPDATE warehouse_basket_stocks
         SET in_use = in_use + ?, version = version + 1, updated_at = ?
         WHERE warehouse_id = ? AND basket_type_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(existing.pick_qty, now, existing.from_warehouse_id, btId, auId),
      c.env.DB.prepare(
        `UPDATE warehouses
         SET in_use = in_use + ?, version = version + 1, updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(existing.pick_qty, now, existing.from_warehouse_id, auId),
      c.env.DB.prepare(
        `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, transfer_id, actor_id, actor_name, note)
         SELECT ?, ?, 'ยกเลิกงาน', ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(mvId, now, existing.from_warehouse_id, existing.from_warehouse_id, existing.pick_qty, btId, id, user.id, user.name, mvNote, auId),
    ]);
  } catch (err) {
    if (idempotencyKey && err instanceof Error && err.message.includes('UNIQUE')) {
      const dup = await c.env.DB.prepare('SELECT * FROM transfers WHERE cancel_idempotency_key = ?')
        .bind(idempotencyKey)
        .first<TransferRow>();
      if (dup && dup.id === id) {
        const [transfer] = await hydrateTransfers(c.env.DB, [dup]);
        return c.json({ transfer, deduplicated: true });
      }
      if (dup) return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
    throw err;
  }

  if (
    (results[0].meta?.changes ?? 0) !== 1 ||
    (results[1].meta?.changes ?? 0) !== 1 ||
    (results[2].meta?.changes ?? 0) !== 1 ||
    (results[3].meta?.changes ?? 0) !== 1
  ) {
    if (idempotencyKey) {
      const dup = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ? AND cancel_idempotency_key = ?')
        .bind(id, idempotencyKey)
        .first<TransferRow>();
      if (dup) {
        const [transfer] = await hydrateTransfers(c.env.DB, [dup]);
        return c.json({ transfer, deduplicated: true });
      }
    }
    return c.json({ error: 'สถานะงานเปลี่ยนแปลงแล้ว ไม่สามารถยกเลิกได้' }, 409);
  }

  const updated = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  const [transfer] = updated ? await hydrateTransfers(c.env.DB, [updated]) : [];
  return c.json({ transfer });
});

transferRoutes.post('/:id/reassign', requireAuth, requireRole('admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = reassignTransferSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณาเลือกพนักงานขนส่งและระบุเหตุผล' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  if (!existing) return c.json({ error: 'ไม่พบงานขนส่ง' }, 404);
  if (existing.status !== 'transit') {
    return c.json({ error: 'เปลี่ยนพนักงานขนส่งได้เฉพาะงานที่อยู่ระหว่างขนส่งเท่านั้น' }, 409);
  }

  const nextDriver = await c.env.DB.prepare(
    "SELECT id, name FROM users WHERE id = ? AND role = 'driver' AND is_active = 1",
  )
    .bind(parsed.data.driverId)
    .first<{ id: string; name: string }>();
  if (!nextDriver) {
    return c.json({ error: 'ไม่พบพนักงานขนส่งที่เปิดใช้งาน' }, 404);
  }
  if (existing.driver_id === nextDriver.id) {
    return c.json({ error: 'งานนี้อยู่กับพนักงานขนส่งท่านนี้แล้ว' }, 400);
  }

  const now = Date.now();
  const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;
  const noteText = parsed.data.note ? ` (หมายเหตุ: ${parsed.data.note})` : '';
  const detail = `${id}: เปลี่ยนพนักงานขนส่ง จาก ${existing.driver_name} เป็น ${nextDriver.name}${noteText}`;

  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       SELECT ?, ?, ?, ?, ?, 'โอนงานขนส่ง', ?
       WHERE EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status = 'transit')`,
    ).bind(auId, now, user.id, user.name, user.role, detail, id),
    c.env.DB.prepare(
      `UPDATE transfers
       SET driver_id = ?, driver_name = ?
       WHERE id = ? AND status = 'transit' AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
    ).bind(nextDriver.id, nextDriver.name, id, auId),
  ]);

  if ((results[0].meta?.changes ?? 0) !== 1 || (results[1].meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'สถานะงานเปลี่ยนแปลงแล้ว ไม่สามารถเปลี่ยนพนักงานขนส่งได้' }, 409);
  }

  const updated = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  const [transfer] = updated ? await hydrateTransfers(c.env.DB, [updated]) : [];
  return c.json({ transfer });
});

transferRoutes.delete('/:id', requireAuth, requireRole('admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = adminDeleteReasonSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณาระบุเหตุผลในการลบงานขนส่ง' }, 400);
  }
  const reason = parsed.data.reason;

  const existing = await c.env.DB.prepare('SELECT * FROM transfers WHERE id = ?').bind(id).first<TransferRow>();
  if (!existing) return c.json({ error: 'ไม่พบงานขนส่ง' }, 404);

  const [dmgRow, photoRows, whMap, btRow] = await Promise.all([
    c.env.DB.prepare("SELECT COALESCE(SUM(qty), 0) AS dmg FROM movements WHERE transfer_id = ? AND type = 'แจ้งชำรุด'")
      .bind(id)
      .first<{ dmg: number }>(),
    c.env.DB.prepare(
      `SELECT file_key, storage_provider FROM photos
       WHERE transfer_id = ? OR movement_id IN (SELECT id FROM movements WHERE transfer_id = ?)`,
    )
      .bind(id, id)
      .all<{ file_key: string; storage_provider: string }>(),
    getWarehouseMap(c.env.DB),
    c.env.DB.prepare('SELECT name FROM basket_types WHERE id = ?')
      .bind(existing.basket_type_id || DEFAULT_BASKET_TYPE_ID)
      .first<{ name: string }>(),
  ]);

  const btId = existing.basket_type_id || DEFAULT_BASKET_TYPE_ID;
  const btName = btRow?.name ?? btId;
  const fromName = whMap.get(existing.from_warehouse_id) ?? existing.from_warehouse_id;
  const toWh = existing.to_warehouse_id;
  const toName = toWh ? whMap.get(toWh) ?? toWh : '-';

  let restorePick = 0;
  let deductDestInUse = 0;
  let deductDestDamaged = 0;

  if (existing.status === 'cancelled') {
    // Stock was already restored to from_warehouse_id when cancelled
  } else if (existing.status === 'transit' || existing.status === 'mgr') {
    restorePick = existing.pick_qty;
  } else if (existing.status === 'received' || existing.status === 'diff' || existing.status === 'resolved') {
    const recvTotal = existing.recv_qty ?? 0;
    const recvDamaged = Math.min(recvTotal, Math.max(0, Number(dmgRow?.dmg ?? 0)));
    const recvGood = Math.max(0, recvTotal - recvDamaged);
    const diff = Math.max(0, existing.pick_qty - recvTotal);
    restorePick = existing.pick_qty;
    deductDestInUse = recvGood + (existing.status === 'resolved' && existing.resolution === 'found' ? diff : 0);
    deductDestDamaged = recvDamaged + (existing.status === 'resolved' && existing.resolution === 'damaged' ? diff : 0);
  }

  const now = Date.now();
  const isSameWh = Boolean(toWh && existing.from_warehouse_id === toWh);
  if (restorePick > 0) {
    await c.env.DB.prepare(
      `INSERT OR IGNORE INTO warehouse_basket_stocks
       (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
       SELECT ?, ?, 0, 0, 0, 0, 1, ?
       FROM warehouses WHERE id = ? AND is_active = 1`,
    )
      .bind(existing.from_warehouse_id, btId, now, existing.from_warehouse_id)
      .run();
  }

  const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;
  const detail = `${id} (สถานะเดิม: ${existing.status}, ${btName}, ${fromName} → ${toName}, เบิก ${existing.pick_qty}) เหตุผล: ${reason}`;

  const guardConds: string[] = ['EXISTS (SELECT 1 FROM transfers WHERE id = ? AND status = ?)'];
  const guardBinds: (string | number)[] = [id, existing.status];

  const stockStmts: D1PreparedStatement[] = [];

  if (isSameWh && toWh) {
    const netInUse = restorePick - deductDestInUse;
    const netDamaged = -deductDestDamaged;
    if (netInUse !== 0 || netDamaged !== 0) {
      guardConds.push(
        'EXISTS (SELECT 1 FROM warehouse_basket_stocks WHERE warehouse_id = ? AND basket_type_id = ? AND in_use + ? >= 0 AND damaged + ? >= 0)',
        'EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1 AND in_use + ? >= 0 AND damaged + ? >= 0)',
      );
      guardBinds.push(toWh, btId, netInUse, netDamaged, toWh, netInUse, netDamaged);
      stockStmts.push(
        c.env.DB.prepare(
          `UPDATE warehouse_basket_stocks
           SET in_use = in_use + ?, damaged = damaged + ?, version = version + 1, updated_at = ?
           WHERE warehouse_id = ? AND basket_type_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
        ).bind(netInUse, netDamaged, now, toWh, btId, auId),
        c.env.DB.prepare(
          `UPDATE warehouses
           SET in_use = in_use + ?, damaged = damaged + ?, version = version + 1, updated_at = ?
           WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
        ).bind(netInUse, netDamaged, now, toWh, auId),
      );
    }
  } else {
    if (toWh && (deductDestInUse > 0 || deductDestDamaged > 0)) {
      guardConds.push(
        'EXISTS (SELECT 1 FROM warehouse_basket_stocks WHERE warehouse_id = ? AND basket_type_id = ? AND in_use >= ? AND damaged >= ?)',
        'EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1 AND in_use >= ? AND damaged >= ?)',
      );
      guardBinds.push(toWh, btId, deductDestInUse, deductDestDamaged, toWh, deductDestInUse, deductDestDamaged);
      stockStmts.push(
        c.env.DB.prepare(
          `UPDATE warehouse_basket_stocks
           SET in_use = in_use - ?, damaged = damaged - ?, version = version + 1, updated_at = ?
           WHERE warehouse_id = ? AND basket_type_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
        ).bind(deductDestInUse, deductDestDamaged, now, toWh, btId, auId),
        c.env.DB.prepare(
          `UPDATE warehouses
           SET in_use = in_use - ?, damaged = damaged - ?, version = version + 1, updated_at = ?
           WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
        ).bind(deductDestInUse, deductDestDamaged, now, toWh, auId),
      );
    }
    if (restorePick > 0) {
      guardConds.push('EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)');
      guardBinds.push(existing.from_warehouse_id);
      stockStmts.push(
        c.env.DB.prepare(
          `UPDATE warehouse_basket_stocks
           SET in_use = in_use + ?, version = version + 1, updated_at = ?
           WHERE warehouse_id = ? AND basket_type_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
        ).bind(restorePick, now, existing.from_warehouse_id, btId, auId),
        c.env.DB.prepare(
          `UPDATE warehouses
           SET in_use = in_use + ?, version = version + 1, updated_at = ?
           WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
        ).bind(restorePick, now, existing.from_warehouse_id, auId),
      );
    }
  }

  const results = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       SELECT ?, ?, ?, ?, ?, 'ลบงานขนส่ง', ?
       WHERE ${guardConds.join(' AND ')}`,
    ).bind(auId, now, user.id, user.name, user.role, detail, ...guardBinds),
    ...stockStmts,
    c.env.DB.prepare(
      `DELETE FROM photos
       WHERE (transfer_id = ? OR movement_id IN (SELECT id FROM movements WHERE transfer_id = ?))
         AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
    ).bind(id, id, auId),
    c.env.DB.prepare('DELETE FROM movements WHERE transfer_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)').bind(
      id,
      auId,
    ),
    c.env.DB.prepare('DELETE FROM transfers WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)').bind(id, auId),
  ]);

  if ((results[0].meta?.changes ?? 0) !== 1 || (results[results.length - 1].meta?.changes ?? 0) !== 1) {
    return c.json(
      { error: 'ไม่สามารถลบงานขนส่งได้ คลังที่เกี่ยวข้องอาจถูกปิดใช้งาน สต็อกปลายทางถูกเบิกใช้ไปแล้ว หรือสถานะงานเปลี่ยนแปลง' },
      409,
    );
  }

  const r2Keys = (photoRows.results || []).filter((p) => p.storage_provider === 'r2').map((p) => p.file_key);
  await deleteManyFromR2(c.env, r2Keys);
  if ((photoRows.results || []).some((p) => p.storage_provider === 'd1_pending')) {
    await invalidateSettingsCache(c.env.DB, c.env);
  }

  return c.json({ ok: true });
});
