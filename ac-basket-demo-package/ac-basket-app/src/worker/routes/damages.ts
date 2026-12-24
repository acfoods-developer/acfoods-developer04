import { Hono } from 'hono';
import { DEFAULT_BASKET_TYPE_ID, resolveTypeBucketLabels } from '../../shared/types';
import { damageSchema } from '../../shared/validation';
import type { HonoEnv } from '../lib/types';
import { getSystemSettings, requireAuth, requireRole } from '../lib/auth';
import { extractRowBucketLabels } from '../lib/db-helpers';

export const damageRoutes = new Hono<HonoEnv>();

async function resolveDuplicateDamage(
  db: D1Database,
  idempotencyKey: string,
  warehouseId: string,
  actorId: string,
): Promise<{ status: 'match'; movementId: string; warehouseName: string } | { status: 'conflict' } | { status: 'none' }> {
  const dup = await db
    .prepare(
      `SELECT m.id, m.from_warehouse_id, m.actor_id, m.type, w.name AS wh_name
       FROM movements m
       LEFT JOIN warehouses w ON w.id = m.from_warehouse_id
       WHERE m.idempotency_key = ?`,
    )
    .bind(idempotencyKey)
    .first<{ id: string; from_warehouse_id: string; actor_id: string; type: string; wh_name: string | null }>();
  if (!dup) return { status: 'none' };
  if (dup.from_warehouse_id === warehouseId && dup.actor_id === actorId && dup.type === 'แจ้งชำรุด') {
    return { status: 'match', movementId: dup.id, warehouseName: dup.wh_name || warehouseId };
  }
  return { status: 'conflict' };
}

damageRoutes.post('/', requireAuth, requireRole('staff'), async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = damageSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกข้อมูลแจ้งชำรุดให้ครบถ้วน' }, 400);
  }

  const { warehouseId, basketTypeId, fromBucket, qty, photoIds, note, idempotencyKey } = parsed.data;
  const btId = basketTypeId || DEFAULT_BASKET_TYPE_ID;
  const srcBucket = fromBucket === 'inUse' ? 'inUse' : 'empty';
  const srcCol = srcBucket === 'inUse' ? 'in_use' : 'empty';

  const settings = await getSystemSettings(c.env.DB, c.env);
  if (user.role === 'staff') {
    const allowedWh = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    if (!allowedWh || allowedWh !== warehouseId) {
      return c.json({ error: 'ไม่มีสิทธิ์แจ้งชำรุดของคลังอื่น' }, 403);
    }
  }

  if (idempotencyKey) {
    const dupRes = await resolveDuplicateDamage(c.env.DB, idempotencyKey, warehouseId, user.id);
    if (dupRes.status === 'match') {
      return c.json({ movementId: dupRes.movementId, warehouseName: dupRes.warehouseName, deduplicated: true });
    }
    if (dupRes.status === 'conflict') {
      return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
  }

  if (settings.requirePhotoOnTransferDamage && photoIds.length === 0) {
    return c.json({ error: 'กรุณาถ่ายรูปวัสดุที่ชำรุดอย่างน้อย 1 รูป' }, 400);
  }

  const [validPhotos, whRow, btRow] = await Promise.all([
    photoIds.length > 0
      ? c.env.DB.prepare(
          `SELECT id FROM photos
           WHERE id IN (${photoIds.map(() => '?').join(',')})
             AND kind = 'damage'
             AND taken_by_id = ?
             AND movement_id IS NULL
             AND transfer_id IS NULL
             AND consumable_req_id IS NULL`,
        )
          .bind(...photoIds, user.id)
          .all<{ id: string }>()
      : Promise.resolve({ results: [] as { id: string }[] }),
    c.env.DB.prepare('SELECT name FROM warehouses WHERE id = ? AND is_active = 1')
      .bind(warehouseId)
      .first<{ name: string }>(),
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
  ]);

  if (photoIds.length > 0 && (validPhotos.results?.length ?? 0) !== photoIds.length) {
    return c.json({ error: 'รูปภาพหลักฐานไม่ถูกต้องหรือถูกใช้งานแล้ว' }, 400);
  }
  if (!whRow) return c.json({ error: 'ไม่พบคลังสินค้า' }, 404);
  if (!btRow) return c.json({ error: 'ไม่พบประเภทที่เลือก หรือประเภทนี้ถูกปิดใช้งาน' }, 404);

  const btLabels = resolveTypeBucketLabels(extractRowBucketLabels(btRow), settings.bucketLabels);
  const srcLabel = srcBucket === 'inUse' ? btLabels.inUse : btLabels.empty;

  const now = Date.now();
  const mvId = `MV-${crypto.randomUUID().slice(0, 10)}`;
  const noteMsg = `ย้ายจากสถานะ${srcLabel}เป็นสถานะ${btLabels.damaged} (ประเภท${btRow.name})` + (note ? ` — ${note}` : '');
  const photoGuardSql =
    photoIds.length > 0
      ? `AND (SELECT COUNT(*) FROM photos WHERE id IN (${photoIds.map(() => '?').join(',')}) AND kind = 'damage' AND taken_by_id = ? AND movement_id IS NULL AND transfer_id IS NULL AND consumable_req_id IS NULL) = ?`
      : '';
  const photoGuardBinds = photoIds.length > 0 ? [...photoIds, user.id, photoIds.length] : [];

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, actor_id, actor_name, note, idempotency_key)
       SELECT ?, ?, 'แจ้งชำรุด', ?, ?, ?, ?, ?, ?, ?, ?
       FROM warehouse_basket_stocks s
       JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
       JOIN basket_types bt ON bt.id = s.basket_type_id AND bt.is_active = 1
       WHERE s.warehouse_id = ? AND s.basket_type_id = ? AND s.${srcCol} >= ? AND w.${srcCol} >= ? ${photoGuardSql}`,
    ).bind(
      mvId,
      now,
      warehouseId,
      warehouseId,
      qty,
      btId,
      user.id,
      user.name,
      noteMsg,
      idempotencyKey || null,
      warehouseId,
      btId,
      qty,
      qty,
      ...photoGuardBinds,
    ),
    c.env.DB.prepare(
      `UPDATE warehouse_basket_stocks
       SET ${srcCol} = ${srcCol} - ?, damaged = damaged + ?, version = version + 1, updated_at = ?
       WHERE warehouse_id = ? AND basket_type_id = ? AND ${srcCol} >= ? AND EXISTS (SELECT 1 FROM movements WHERE id = ?)`,
    ).bind(qty, qty, now, warehouseId, btId, qty, mvId),
    c.env.DB.prepare(
      `UPDATE warehouses
       SET ${srcCol} = ${srcCol} - ?, damaged = damaged + ?, version = version + 1, updated_at = ?
       WHERE id = ? AND ${srcCol} >= ? AND EXISTS (SELECT 1 FROM movements WHERE id = ?)`,
    ).bind(qty, qty, now, warehouseId, qty, mvId),
  ];

  if (photoIds.length > 0) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE photos
         SET movement_id = ?
         WHERE id IN (${photoIds.map(() => '?').join(',')})
           AND movement_id IS NULL
           AND transfer_id IS NULL
           AND consumable_req_id IS NULL
           AND taken_by_id = ?
           AND EXISTS (SELECT 1 FROM movements WHERE id = ?)`,
      ).bind(mvId, ...photoIds, user.id, mvId),
    );
  }

  let results: D1Result[];
  try {
    results = await c.env.DB.batch(stmts);
  } catch (err) {
    if (idempotencyKey && err instanceof Error && err.message.includes('UNIQUE')) {
      const dupRes = await resolveDuplicateDamage(c.env.DB, idempotencyKey, warehouseId, user.id);
      if (dupRes.status === 'match') {
        return c.json({ movementId: dupRes.movementId, warehouseName: dupRes.warehouseName, deduplicated: true });
      }
      if (dupRes.status === 'conflict') {
        return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
      }
    }
    throw err;
  }

  if ((results[0].meta?.changes ?? 0) !== 1 || (results[1].meta?.changes ?? 0) !== 1 || (results[2].meta?.changes ?? 0) !== 1) {
    if (idempotencyKey) {
      const dupRes = await resolveDuplicateDamage(c.env.DB, idempotencyKey, warehouseId, user.id);
      if (dupRes.status === 'match') {
        return c.json({ movementId: dupRes.movementId, warehouseName: dupRes.warehouseName, deduplicated: true });
      }
      if (dupRes.status === 'conflict') {
        return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
      }
    }
    return c.json({ error: `จำนวน${srcLabel} (${btRow.name}) ในคลังไม่พอหรือรูปหลักฐานถูกใช้ไปแล้ว` }, 409);
  }
  return c.json({ movementId: mvId, warehouseName: whRow.name }, 201);
});
