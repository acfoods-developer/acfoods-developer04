import { Hono } from 'hono';
import {
  BUCKETS,
  type Bucket,
  DEFAULT_BASKET_TYPE_ID,
  resolveTypeBucketLabels,
} from '../../shared/types';
import {
  adjustWarehouseSchema,
  bucketMoveSchema,
  createWarehouseSchema,
  updateBucketLabelsSchema,
  updateWarehouseSchema,
} from '../../shared/validation';
import type { HonoEnv } from '../lib/types';
import {
  getScopedWarehouseId,
  getSystemSettings,
  invalidateSettingsCache,
  requireAuth,
  requireRole,
} from '../lib/auth';
import {
  BUCKET_COL,
  extractRowBucketLabels,
  getActiveBasketTypes,
  getBasketTypeMap,
  getWarehouseMap,
  hydrateWarehousesWithTypes,
  pickWarehouseColor,
  type WarehouseRow,
} from '../lib/db-helpers';

export const warehouseRoutes = new Hono<HonoEnv>();

warehouseRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');
  const btParam = c.req.query('basketTypeId');
  const btFilter = btParam && btParam !== 'all' ? btParam : null;
  const includeAll = user.role === 'admin' && c.req.query('all') === '1';

  const [whRows, trAgg, settings] = await Promise.all([
    c.env.DB.prepare(
      includeAll
        ? 'SELECT * FROM warehouses ORDER BY is_active DESC, created_at ASC'
        : 'SELECT * FROM warehouses WHERE is_active = 1 ORDER BY created_at ASC',
    ).all<WarehouseRow>(),
    user.role === 'driver'
      ? Promise.resolve({ results: [] as { from_warehouse_id: string; to_warehouse_id: string | null; pick_qty: number }[] })
      : btFilter
        ? c.env.DB.prepare(
            `SELECT from_warehouse_id, to_warehouse_id, pick_qty
             FROM transfers
             WHERE status IN ('transit', 'mgr') AND basket_type_id = ?`,
          )
            .bind(btFilter)
            .all<{ from_warehouse_id: string; to_warehouse_id: string | null; pick_qty: number }>()
        : c.env.DB.prepare(
            `SELECT from_warehouse_id, to_warehouse_id, pick_qty
             FROM transfers
             WHERE status IN ('transit', 'mgr')`,
          ).all<{ from_warehouse_id: string; to_warehouse_id: string | null; pick_qty: number }>(),
    user.role === 'staff' ? getSystemSettings(c.env.DB, c.env) : Promise.resolve(null),
  ]);

  const rawList = whRows.results || [];

  if (user.role === 'driver') {
    const warehouses = await hydrateWarehousesWithTypes(c.env.DB, rawList, {
      basketTypeId: btFilter,
      maskDriver: true,
    });
    return c.json({ warehouses });
  }

  const incoming = new Map<string, number>();
  const outgoing = new Map<string, number>();
  for (const t of trAgg.results || []) {
    outgoing.set(t.from_warehouse_id, (outgoing.get(t.from_warehouse_id) ?? 0) + t.pick_qty);
    if (t.to_warehouse_id) {
      incoming.set(t.to_warehouse_id, (incoming.get(t.to_warehouse_id) ?? 0) + t.pick_qty);
    }
  }

  if (user.role === 'staff') {
    const canSwitch = settings?.staffCanSwitchWarehouse ?? true;
    const visibleList = canSwitch
      ? rawList
      : user.warehouseId
        ? rawList.filter((r) => r.id === user.warehouseId)
        : [];
    const warehouses = await hydrateWarehousesWithTypes(c.env.DB, visibleList, {
      basketTypeId: btFilter,
      incoming,
      outgoing,
    });
    return c.json({ warehouses });
  }

  const scopedWh = getScopedWarehouseId(user);
  const visibleRawList = scopedWh ? rawList.filter((r) => r.id === scopedWh) : rawList;
  const warehouses = await hydrateWarehousesWithTypes(c.env.DB, visibleRawList, {
    basketTypeId: btFilter,
    incoming,
    outgoing,
  });
  return c.json({ warehouses });
});

warehouseRoutes.get('/:id/summary', requireAuth, async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const btParam = c.req.query('basketTypeId');
  const btFilter = btParam && btParam !== 'all' ? btParam : null;
  if (user.role === 'driver') {
    return c.json({ error: 'ไม่มีสิทธิ์ดูรายละเอียดคลัง' }, 403);
  }
  const settings = await getSystemSettings(c.env.DB, c.env);
  if (user.role === 'staff') {
    const activeWhId = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    if (!activeWhId || activeWhId !== id) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูคลังอื่นที่ไม่ได้เลือกอยู่' }, 403);
    }
  } else {
    const scopedWh = getScopedWarehouseId(user);
    if (scopedWh && id !== scopedWh) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูรายละเอียดคลังอื่น' }, 403);
    }
  }

  const row = await c.env.DB.prepare('SELECT * FROM warehouses WHERE id = ? AND is_active = 1')
    .bind(id)
    .first<WarehouseRow>();
  if (!row) return c.json({ error: 'ไม่พบคลังสินค้า' }, 404);

  const [trAgg, diffRow] = await Promise.all([
    btFilter
      ? c.env.DB.prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN to_warehouse_id = ? THEN pick_qty ELSE 0 END), 0) AS incoming,
            COALESCE(SUM(CASE WHEN from_warehouse_id = ? THEN pick_qty ELSE 0 END), 0) AS outgoing
           FROM transfers WHERE status IN ('transit', 'mgr') AND basket_type_id = ?`,
        )
          .bind(id, id, btFilter)
          .first<{ incoming: number; outgoing: number }>()
      : c.env.DB.prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN to_warehouse_id = ? THEN pick_qty ELSE 0 END), 0) AS incoming,
            COALESCE(SUM(CASE WHEN from_warehouse_id = ? THEN pick_qty ELSE 0 END), 0) AS outgoing
           FROM transfers WHERE status IN ('transit', 'mgr')`,
        )
          .bind(id, id)
          .first<{ incoming: number; outgoing: number }>(),
    btFilter
      ? c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM transfers WHERE to_warehouse_id = ? AND status = 'diff' AND basket_type_id = ?")
          .bind(id, btFilter)
          .first<{ cnt: number }>()
      : c.env.DB.prepare("SELECT COUNT(*) AS cnt FROM transfers WHERE to_warehouse_id = ? AND status = 'diff'")
          .bind(id)
          .first<{ cnt: number }>(),
  ]);

  const incoming = new Map([[id, Number(trAgg?.incoming ?? 0)]]);
  const outgoing = new Map([[id, Number(trAgg?.outgoing ?? 0)]]);
  const [warehouse] = await hydrateWarehousesWithTypes(c.env.DB, [row], {
    basketTypeId: btFilter,
    incoming,
    outgoing,
  });

  return c.json({
    warehouse,
    diffCount: Number(diffRow?.cnt ?? 0),
  });
});

warehouseRoutes.post('/', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'ผู้จัดการสาขาไม่สามารถสร้างคลังใหม่ได้' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = createWarehouseSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'กรุณากรอกชื่อคลังและจำนวนตั้งต้นให้ถูกต้อง' }, 400);

  const [countRow, activeTypes, settings] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM warehouses').first<{ cnt: number }>(),
    getActiveBasketTypes(c.env.DB),
    getSystemSettings(c.env.DB, c.env),
  ]);
  const requestedBtId = parsed.data.basketTypeId || DEFAULT_BASKET_TYPE_ID;
  const targetType = activeTypes.find((t) => t.id === requestedBtId) || activeTypes[0];
  if (!targetType) {
    return c.json({ error: 'ไม่พบประเภทที่เปิดใช้งาน' }, 400);
  }

  const idx = Number(countRow?.cnt ?? 0);
  const id = `W${idx + 1}-${crypto.randomUUID().slice(0, 4).toUpperCase()}`;
  const now = Date.now();
  const color = parsed.data.colorHex || pickWarehouseColor(idx);
  const qty = parsed.data.initialEmpty;
  const labels = resolveTypeBucketLabels(targetType, settings.bucketLabels);

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO warehouses (id, name, color_hex, in_use, empty, damaged, destroy, is_active, version, created_at, updated_at)
       VALUES (?, ?, ?, 0, ?, 0, 0, 1, 1, ?, ?)`,
    ).bind(id, parsed.data.name, color, qty, now, now),
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, 'เพิ่มคลัง', ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      `${parsed.data.name} ตั้งต้น ${qty} (${targetType.name})`,
    ),
  ];

  for (const bt of activeTypes) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO warehouse_basket_stocks
         (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
         VALUES (?, ?, 0, ?, 0, 0, 1, ?)`,
      ).bind(id, bt.id, bt.id === targetType.id ? qty : 0, now),
    );
  }

  if (qty > 0) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, actor_id, actor_name, note)
         VALUES (?, ?, 'ปรับยอด', ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(
        `MV-${crypto.randomUUID().slice(0, 10)}`,
        now,
        id,
        id,
        qty,
        targetType.id,
        user.id,
        user.name,
        `ตั้งต้นคลังใหม่ (${targetType.name} · ${labels.empty})`,
      ),
    );
  }

  await c.env.DB.batch(stmts);
  const created = await c.env.DB.prepare('SELECT * FROM warehouses WHERE id = ?').bind(id).first<WarehouseRow>();
  const [warehouse] = created ? await hydrateWarehousesWithTypes(c.env.DB, [created]) : [null];
  return c.json({ warehouse }, 201);
});

warehouseRoutes.patch('/settings/bucket-labels', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'ผู้จัดการสาขาไม่สามารถเปลี่ยนชื่อสถานะกลางทั้งระบบได้' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = updateBucketLabelsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกชื่อสถานะให้ครบทั้ง 4 ช่อง' }, 400);
  }

  const now = Date.now();
  const { inUse, empty, damaged, destroy } = parsed.data;
  await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by) VALUES ('bucket_label_inUse', ?, ?, ?)`,
    ).bind(inUse, now, user.username),
    c.env.DB.prepare(
      `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by) VALUES ('bucket_label_empty', ?, ?, ?)`,
    ).bind(empty, now, user.username),
    c.env.DB.prepare(
      `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by) VALUES ('bucket_label_damaged', ?, ?, ?)`,
    ).bind(damaged, now, user.username),
    c.env.DB.prepare(
      `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by) VALUES ('bucket_label_destroy', ?, ?, ?)`,
    ).bind(destroy, now, user.username),
    c.env.DB.prepare(`UPDATE bucket_states SET label = ? WHERE key = 'inUse'`).bind(inUse),
    c.env.DB.prepare(`UPDATE bucket_states SET label = ? WHERE key = 'empty'`).bind(empty),
    c.env.DB.prepare(`UPDATE bucket_states SET label = ? WHERE key = 'damaged'`).bind(damaged),
    c.env.DB.prepare(`UPDATE bucket_states SET label = ? WHERE key = 'destroy'`).bind(destroy),
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, 'เปลี่ยนชื่อสถานะวัสดุ', ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      `${inUse} / ${empty} / ${damaged} / ${destroy}`,
    ),
  ]);

  await invalidateSettingsCache(c.env.DB, c.env);
  const settings = await getSystemSettings(c.env.DB, c.env);
  return c.json({ settings });
});

warehouseRoutes.patch('/:id', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const scopedWh = getScopedWarehouseId(user);
  if (scopedWh && id !== scopedWh) {
    return c.json({ error: 'ไม่มีสิทธิ์แก้ไขข้อมูลคลังอื่น' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = updateWarehouseSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกชื่อคลังหรือสีคลัง' }, 400);

  const existing = await c.env.DB.prepare('SELECT name, color_hex FROM warehouses WHERE id = ? AND is_active = 1')
    .bind(id)
    .first<{ name: string; color_hex: string }>();
  if (!existing) return c.json({ error: 'ไม่พบคลังสินค้า' }, 404);

  const nextName = parsed.data.name ?? existing.name;
  const nextColor = parsed.data.colorHex ?? existing.color_hex;
  const details: string[] = [];
  if (nextName !== existing.name) details.push(`ชื่อ: ${existing.name} → ${nextName}`);
  if (nextColor.toLowerCase() !== existing.color_hex.toLowerCase()) {
    details.push(`สี: ${existing.color_hex} → ${nextColor}`);
  }
  const action =
    nextName !== existing.name && nextColor.toLowerCase() === existing.color_hex.toLowerCase()
      ? 'แก้ไขชื่อคลัง'
      : 'แก้ไขข้อมูลคลัง';

  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE warehouses SET name = ?, color_hex = ?, version = version + 1, updated_at = ? WHERE id = ?').bind(
      nextName,
      nextColor,
      now,
      id,
    ),
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      action,
      details.join(' · ') || nextName,
    ),
  ]);
  return c.json({ ok: true, name: nextName, colorHex: nextColor });
});

warehouseRoutes.delete('/:id', requireAuth, requireRole('admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');

  const [existing, activeCnt, stockRow, legacyRow, consumableRow, pendingRow, usersRes] = await Promise.all([
    c.env.DB.prepare('SELECT id, name FROM warehouses WHERE id = ? AND is_active = 1')
      .bind(id)
      .first<{ id: string; name: string }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM warehouses WHERE is_active = 1').first<{ cnt: number }>(),
    c.env.DB.prepare(
      'SELECT COALESCE(SUM(in_use + empty + damaged + destroy), 0) AS qty FROM warehouse_basket_stocks WHERE warehouse_id = ?',
    )
      .bind(id)
      .first<{ qty: number }>(),
    c.env.DB.prepare('SELECT (in_use + empty + damaged + destroy) AS qty FROM warehouses WHERE id = ?')
      .bind(id)
      .first<{ qty: number }>(),
    c.env.DB.prepare('SELECT 1 AS found FROM consumable_warehouse_stocks WHERE warehouse_id = ? AND qty > 0 LIMIT 1')
      .bind(id)
      .first<{ found: number }>(),
    c.env.DB.prepare(
      `SELECT COUNT(*) AS cnt FROM transfers
       WHERE (from_warehouse_id = ? OR to_warehouse_id = ?) AND status IN ('transit', 'mgr', 'diff')`,
    )
      .bind(id, id)
      .first<{ cnt: number }>(),
    c.env.DB.prepare('SELECT name FROM users WHERE warehouse_id = ? AND is_active = 1 ORDER BY name')
      .bind(id)
      .all<{ name: string }>(),
  ]);

  if (!existing) return c.json({ error: 'ไม่พบคลังสินค้า หรือคลังนี้ถูกปิดใช้งานแล้ว' }, 404);
  if (Number(activeCnt?.cnt ?? 0) <= 1) {
    return c.json({ error: 'ไม่สามารถปิดใช้งานคลังสุดท้ายในระบบได้' }, 409);
  }
  const pending = Number(pendingRow?.cnt ?? 0);
  if (pending > 0) {
    return c.json(
      { error: `คลังนี้ยังมีงานขนส่งที่ค้างอยู่ ${pending} งาน (ระหว่างขนส่ง / รอรับ / ยอดไม่ตรง) กรุณาปิดงานให้เรียบร้อยก่อน` },
      409,
    );
  }
  if (consumableRow) {
    return c.json({ error: 'คลังนี้ยังมีวัสดุสิ้นเปลืองคงเหลือ กรุณาจัดการยอดให้เรียบร้อยก่อนปิดคลัง' }, 409);
  }
  const stockQty = Math.max(Number(stockRow?.qty ?? 0), Number(legacyRow?.qty ?? 0));
  if (stockQty > 0) {
    return c.json(
      { error: `คลังนี้ยังมีวัสดุคงเหลือ ${stockQty.toLocaleString('en-US')} กรุณาปรับยอดทุกประเภทเป็น 0 ก่อนปิดใช้งาน` },
      409,
    );
  }
  const assigned = usersRes.results ?? [];
  if (assigned.length > 0) {
    const names = assigned.slice(0, 5).map((u) => u.name).join(', ');
    const more = assigned.length > 5 ? ` และอีก ${assigned.length - 5} คน` : '';
    return c.json(
      { error: `มีผู้ใช้ ${assigned.length} คนผูกกับคลังนี้ (${names}${more}) กรุณาย้ายผู้ใช้ไปคลังอื่นก่อน` },
      409,
    );
  }

  const now = Date.now();
  const batchRes = await c.env.DB.batch([
    c.env.DB.prepare(
      `UPDATE warehouses
       SET is_active = 0, version = version + 1, updated_at = ?
       WHERE id = ?
         AND is_active = 1
         AND (in_use + empty + damaged + destroy) = 0
         AND (SELECT COUNT(*) FROM warehouses WHERE is_active = 1) > 1
         AND NOT EXISTS (
           SELECT 1 FROM warehouse_basket_stocks
           WHERE warehouse_id = ? AND (in_use + empty + damaged + destroy) > 0
         )
         AND NOT EXISTS (
           SELECT 1 FROM consumable_warehouse_stocks WHERE warehouse_id = ? AND qty > 0
         )
         AND NOT EXISTS (
           SELECT 1 FROM transfers
           WHERE (from_warehouse_id = ? OR to_warehouse_id = ?) AND status IN ('transit', 'mgr', 'diff')
         )
         AND NOT EXISTS (
           SELECT 1 FROM users WHERE warehouse_id = ? AND is_active = 1
         )`,
    ).bind(now, id, id, id, id, id, id),
    // ผู้ใช้ที่เคยสลับมาใช้คลังนี้ล่าสุด → เคลียร์ค่ากลับเป็นคลังหลัก เฉพาะเมื่อปิดคลังสำเร็จจริง
    c.env.DB.prepare(
      `UPDATE users
       SET last_warehouse_id = warehouse_id, updated_at = ?
       WHERE last_warehouse_id = ?
         AND EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 0 AND updated_at = ?)`,
    ).bind(now, id, id, now),
  ]);

  if ((batchRes[0].meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่สามารถปิดใช้งานคลังได้ ข้อมูลคลังมีการเปลี่ยนแปลง กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }

  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'ปิดใช้งานคลัง', ?)`,
  )
    .bind(`AU-${crypto.randomUUID().slice(0, 10)}`, now, user.id, user.name, user.role, `${existing.name} (${existing.id})`)
    .run();

  return c.json({ ok: true });
});

warehouseRoutes.post('/:id/reactivate', requireAuth, requireRole('admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');

  const [existing, allTypes] = await Promise.all([
    c.env.DB.prepare('SELECT id, name, is_active FROM warehouses WHERE id = ?')
      .bind(id)
      .first<{ id: string; name: string; is_active: number }>(),
    c.env.DB.prepare('SELECT id FROM basket_types').all<{ id: string }>(),
  ]);
  if (!existing) return c.json({ error: 'ไม่พบคลังสินค้า' }, 404);
  if (existing.is_active === 1) return c.json({ error: 'คลังนี้เปิดใช้งานอยู่แล้ว' }, 409);

  const now = Date.now();
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare('UPDATE warehouses SET is_active = 1, version = version + 1, updated_at = ? WHERE id = ? AND is_active = 0').bind(
      now,
      id,
    ),
  ];
  for (const bt of allTypes.results || []) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO warehouse_basket_stocks
         (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
         VALUES (?, ?, 0, 0, 0, 0, 1, ?)`,
      ).bind(id, bt.id, now),
    );
  }
  const res = await c.env.DB.batch(stmts);
  if ((res[0].meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่สามารถเปิดใช้งานคลังได้ กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }

  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'เปิดใช้งานคลัง', ?)`,
  )
    .bind(`AU-${crypto.randomUUID().slice(0, 10)}`, now, user.id, user.name, user.role, `${existing.name} (${existing.id})`)
    .run();

  const updated = await c.env.DB.prepare('SELECT * FROM warehouses WHERE id = ?').bind(id).first<WarehouseRow>();
  const [warehouse] = updated ? await hydrateWarehousesWithTypes(c.env.DB, [updated]) : [null];
  return c.json({ ok: true, warehouse });
});

async function resolveDuplicateBucketMove(
  db: D1Database,
  idempotencyKey: string,
  warehouseId: string,
): Promise<
  | { status: 'match'; warehouse: Awaited<ReturnType<typeof hydrateWarehousesWithTypes>>[number] | null }
  | { status: 'conflict' }
  | { status: 'none' }
> {
  const dup = await db
    .prepare('SELECT id, from_warehouse_id, type FROM movements WHERE idempotency_key = ?')
    .bind(idempotencyKey)
    .first<{ id: string; from_warehouse_id: string; type: string }>();
  if (!dup) return { status: 'none' };
  if (dup.from_warehouse_id === warehouseId && dup.type === 'ย้ายสถานะ') {
    const currentWh = await db.prepare('SELECT * FROM warehouses WHERE id = ?').bind(warehouseId).first<WarehouseRow>();
    const [warehouse] = currentWh ? await hydrateWarehousesWithTypes(db, [currentWh]) : [null];
    return { status: 'match', warehouse };
  }
  return { status: 'conflict' };
}

warehouseRoutes.post('/:id/bucket-move', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const scopedWh = getScopedWarehouseId(user);
  if (scopedWh && id !== scopedWh) {
    return c.json({ error: 'ไม่มีสิทธิ์ย้ายสถานะของคลังอื่น' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = bucketMoveSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || 'ข้อมูลไม่ถูกต้อง' }, 400);

  const btId = parsed.data.basketTypeId || DEFAULT_BASKET_TYPE_ID;

  if (parsed.data.idempotencyKey) {
    const dupRes = await resolveDuplicateBucketMove(c.env.DB, parsed.data.idempotencyKey, id);
    if (dupRes.status === 'match') {
      return c.json({ warehouse: dupRes.warehouse, deduplicated: true });
    }
    if (dupRes.status === 'conflict') {
      return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
  }

  const [whExists, btRow, settings] = await Promise.all([
    c.env.DB.prepare('SELECT id, name FROM warehouses WHERE id = ? AND is_active = 1')
      .bind(id)
      .first<{ id: string; name: string }>(),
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
    getSystemSettings(c.env.DB, c.env),
  ]);
  if (!whExists) return c.json({ error: 'ไม่พบคลังสินค้าหรือคลังถูกปิดใช้งาน' }, 404);
  if (!btRow) return c.json({ error: 'ไม่พบประเภทที่เลือก หรือประเภทนี้ถูกปิดใช้งาน' }, 404);

  const bucketLabels = resolveTypeBucketLabels(extractRowBucketLabels(btRow), settings.bucketLabels);
  const fromCol = BUCKET_COL[parsed.data.fromBucket];
  const toCol = BUCKET_COL[parsed.data.toBucket];
  const now = Date.now();
  const mvId = `MV-${crypto.randomUUID().slice(0, 10)}`;
  const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;
  const noteText =
    `ย้ายจากสถานะ${bucketLabels[parsed.data.fromBucket]}เป็นสถานะ${bucketLabels[parsed.data.toBucket]} (ประเภท${btRow.name})` +
    (parsed.data.note ? ` — ${parsed.data.note}` : '');

  let results: D1Result[];
  try {
    results = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, actor_id, actor_name, note, idempotency_key)
         SELECT ?, ?, 'ย้ายสถานะ', ?, ?, ?, ?, ?, ?, ?, ?
         FROM warehouse_basket_stocks s
         JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
         WHERE s.warehouse_id = ? AND s.basket_type_id = ? AND s.${fromCol} >= ? AND w.${fromCol} >= ?`,
      ).bind(
        mvId,
        now,
        id,
        id,
        parsed.data.qty,
        btId,
        user.id,
        user.name,
        noteText,
        parsed.data.idempotencyKey || null,
        id,
        btId,
        parsed.data.qty,
        parsed.data.qty,
      ),
      c.env.DB.prepare(
        `UPDATE warehouse_basket_stocks
         SET ${fromCol} = ${fromCol} - ?, ${toCol} = ${toCol} + ?, version = version + 1, updated_at = ?
         WHERE warehouse_id = ? AND basket_type_id = ? AND ${fromCol} >= ? AND EXISTS (SELECT 1 FROM movements WHERE id = ?)`,
      ).bind(parsed.data.qty, parsed.data.qty, now, id, btId, parsed.data.qty, mvId),
      c.env.DB.prepare(
        `UPDATE warehouses
         SET ${fromCol} = ${fromCol} - ?, ${toCol} = ${toCol} + ?, version = version + 1, updated_at = ?
         WHERE id = ? AND is_active = 1 AND ${fromCol} >= ? AND EXISTS (SELECT 1 FROM movements WHERE id = ?)`,
      ).bind(parsed.data.qty, parsed.data.qty, now, id, parsed.data.qty, mvId),
      c.env.DB.prepare(
        `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
         SELECT ?, ?, ?, ?, ?, 'ย้ายสถานะ', ?
         WHERE EXISTS (SELECT 1 FROM movements WHERE id = ?)`,
      ).bind(auId, now, user.id, user.name, user.role, `${whExists.name}: จำนวน ${parsed.data.qty} หน่วย (${noteText})`, mvId),
      c.env.DB.prepare('SELECT * FROM warehouses WHERE id = ?').bind(id),
    ]);
  } catch (err) {
    if (parsed.data.idempotencyKey && err instanceof Error && err.message.includes('UNIQUE')) {
      const dupRes = await resolveDuplicateBucketMove(c.env.DB, parsed.data.idempotencyKey, id);
      if (dupRes.status === 'match') {
        return c.json({ warehouse: dupRes.warehouse, deduplicated: true });
      }
      if (dupRes.status === 'conflict') {
        return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
      }
    }
    throw err;
  }

  if ((results[0].meta?.changes ?? 0) !== 1 || (results[1].meta?.changes ?? 0) !== 1 || (results[2].meta?.changes ?? 0) !== 1) {
    if (parsed.data.idempotencyKey) {
      const dupRes = await resolveDuplicateBucketMove(c.env.DB, parsed.data.idempotencyKey, id);
      if (dupRes.status === 'match') {
        return c.json({ warehouse: dupRes.warehouse, deduplicated: true });
      }
      if (dupRes.status === 'conflict') {
        return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
      }
    }
    return c.json({ error: `จำนวน${bucketLabels[parsed.data.fromBucket]} (${btRow.name}) ในคลังไม่เพียงพอ` }, 409);
  }

  const updated = (results[4].results?.[0] as WarehouseRow | undefined) ?? null;
  const [warehouse] = updated ? await hydrateWarehousesWithTypes(c.env.DB, [updated]) : [null];
  return c.json({ warehouse });
});

warehouseRoutes.post('/:id/adjustments', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const scopedWh = getScopedWarehouseId(user);
  if (scopedWh && id !== scopedWh) {
    return c.json({ error: 'ไม่มีสิทธิ์ปรับยอดของคลังอื่น' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = adjustWarehouseSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'ข้อมูลการปรับยอดไม่ถูกต้อง' }, 400);

  const btId = parsed.data.basketTypeId || DEFAULT_BASKET_TYPE_ID;

  if (parsed.data.idempotencyKey) {
    const dup = await c.env.DB.prepare(
      'SELECT id FROM adjustment_reports WHERE idempotency_key = ? AND warehouse_id = ? AND basket_type_id = ?',
    )
      .bind(parsed.data.idempotencyKey, id, btId)
      .first<{ id: string }>();
    if (dup) {
      return c.json({ reportId: dup.id, deduplicated: true });
    }
  }

  const [wh, btRow, settings] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM warehouses WHERE id = ? AND is_active = 1').bind(id).first<WarehouseRow>(),
    c.env.DB.prepare(
      'SELECT id, name, is_active, label_in_use, label_empty, label_damaged, label_destroy FROM basket_types WHERE id = ?',
    )
      .bind(btId)
      .first<{
        id: string;
        name: string;
        is_active: number;
        label_in_use: string | null;
        label_empty: string | null;
        label_damaged: string | null;
        label_destroy: string | null;
      }>(),
    getSystemSettings(c.env.DB, c.env),
  ]);
  if (!wh) return c.json({ error: 'ไม่พบคลังสินค้า' }, 404);
  if (!btRow) return c.json({ error: 'ไม่พบประเภท' }, 404);

  const bucketLabels = resolveTypeBucketLabels(extractRowBucketLabels(btRow), settings.bucketLabels);
  const now = Date.now();

  await c.env.DB.prepare(
    `INSERT OR IGNORE INTO warehouse_basket_stocks
     (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
     VALUES (?, ?, 0, 0, 0, 0, 1, ?)`,
  )
    .bind(id, btId, now)
    .run();

  const stockRow = await c.env.DB.prepare(
    'SELECT * FROM warehouse_basket_stocks WHERE warehouse_id = ? AND basket_type_id = ?',
  )
    .bind(id, btId)
    .first<{
      warehouse_id: string;
      basket_type_id: string;
      in_use: number;
      empty: number;
      damaged: number;
      destroy: number;
      version: number;
    }>();
  if (!stockRow) return c.json({ error: 'ไม่พบข้อมูลสต็อกประเภท' }, 404);

  if (parsed.data.expectedVersion !== undefined && stockRow.version !== parsed.data.expectedVersion) {
    return c.json({ error: 'ข้อมูลสต็อกในคลังนี้ถูกอัปเดตโดยผู้อื่น กรุณารีเฟรชยอดล่าสุดก่อนบันทึก' }, 409);
  }

  const rowMap = new Map(parsed.data.rows.map((r) => [r.bucket, r]));
  if (rowMap.size !== 4) return c.json({ error: 'ต้องระบุครบทั้ง 4 สถานะ' }, 400);

  const current: Record<Bucket, number> = {
    inUse: stockRow.in_use,
    empty: stockRow.empty,
    damaged: stockRow.damaged,
    destroy: stockRow.destroy,
  };
  let changedCount = 0;
  let totalBefore = 0;
  let totalAfter = 0;
  let totalLost = 0;
  let totalAdded = 0;

  const normalizedRows = BUCKETS.map((bucket) => {
    const r = rowMap.get(bucket)!;
    const before = current[bucket];
    const after = r.after;
    const diff = after - before;
    if (diff !== 0) changedCount++;
    totalBefore += before;
    totalAfter += after;
    if (diff < 0) totalLost += -diff;
    if (diff > 0) totalAdded += diff;
    return { bucket, before, after, diff, note: r.note || '' };
  });

  if (changedCount === 0) {
    return c.json({ error: 'กรุณาปรับอย่างน้อย 1 ช่องก่อนบันทึก' }, 400);
  }
  if (totalAfter !== totalBefore) {
    const hasReasonNote = normalizedRows.some((r) => r.diff !== 0 && r.note.trim().length > 0);
    if (!hasReasonNote) {
      return c.json({ error: 'ยอดรวมคลังเปลี่ยนแปลง กรุณาระบุหมายเหตุ/เหตุผลในช่องที่ปรับยอดก่อนบันทึก' }, 400);
    }
  }
  if (btRow.is_active === 0 && totalAfter > totalBefore) {
    return c.json({ error: 'ประเภทนี้ถูกปิดใช้งาน ไม่สามารถเพิ่มสต็อกได้' }, 409);
  }

  const reportId = `ADJ-${crypto.randomUUID().slice(0, 10)}`;
  const afterMap = Object.fromEntries(normalizedRows.map((x) => [x.bucket, x.after])) as Record<Bucket, number>;
  const deltaInUse = afterMap.inUse - current.inUse;
  const deltaEmpty = afterMap.empty - current.empty;
  const deltaDamaged = afterMap.damaged - current.damaged;
  const deltaDestroy = afterMap.destroy - current.destroy;

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO adjustment_reports
       (id, warehouse_id, basket_type_id, actor_id, actor_name, total_before, total_after, total_lost, total_added, idempotency_key, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       FROM warehouse_basket_stocks s
       JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
       WHERE s.warehouse_id = ? AND s.basket_type_id = ? AND s.version = ?
         AND w.in_use + ? >= 0 AND w.empty + ? >= 0 AND w.damaged + ? >= 0 AND w.destroy + ? >= 0`,
    ).bind(
      reportId,
      id,
      btId,
      user.id,
      user.name,
      totalBefore,
      totalAfter,
      totalLost,
      totalAdded,
      parsed.data.idempotencyKey || null,
      now,
      id,
      btId,
      stockRow.version,
      deltaInUse,
      deltaEmpty,
      deltaDamaged,
      deltaDestroy,
    ),
    c.env.DB.prepare(
      `UPDATE warehouse_basket_stocks
       SET in_use = ?, empty = ?, damaged = ?, destroy = ?, version = version + 1, updated_at = ?
       WHERE warehouse_id = ? AND basket_type_id = ? AND version = ? AND EXISTS (SELECT 1 FROM adjustment_reports WHERE id = ?)`,
    ).bind(afterMap.inUse, afterMap.empty, afterMap.damaged, afterMap.destroy, now, id, btId, stockRow.version, reportId),
    c.env.DB.prepare(
      `UPDATE warehouses
       SET in_use = in_use + ?, empty = empty + ?, damaged = damaged + ?, destroy = destroy + ?, version = version + 1, updated_at = ?
       WHERE id = ? AND EXISTS (SELECT 1 FROM adjustment_reports WHERE id = ?)`,
    ).bind(deltaInUse, deltaEmpty, deltaDamaged, deltaDestroy, now, id, reportId),
  ];

  for (const r of normalizedRows) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO adjustment_report_rows (id, report_id, bucket, qty_before, qty_after, note)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM adjustment_reports WHERE id = ?)`,
      ).bind(`ADJR-${crypto.randomUUID().slice(0, 10)}`, reportId, r.bucket, r.before, r.after, r.note, reportId),
    );
    if (r.diff !== 0) {
      const msg = `${bucketLabels[r.bucket]} (ประเภท${btRow.name}): ปรับจาก ${r.before} เป็น ${r.after}${r.note ? ` — ${r.note}` : ''}`;
      stmts.push(
        c.env.DB.prepare(
          `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, report_id, actor_id, actor_name, note)
           SELECT ?, ?, 'ปรับยอด', ?, ?, ?, ?, ?, ?, ?, ?
           WHERE EXISTS (SELECT 1 FROM adjustment_reports WHERE id = ?)`,
        ).bind(`MV-${crypto.randomUUID().slice(0, 10)}`, now, id, id, r.diff, btId, reportId, user.id, user.name, msg, reportId),
        c.env.DB.prepare(
          `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
           SELECT ?, ?, ?, ?, ?, 'ปรับยอด', ?
           WHERE EXISTS (SELECT 1 FROM adjustment_reports WHERE id = ?)`,
        ).bind(
          `AU-${crypto.randomUUID().slice(0, 10)}`,
          now,
          user.id,
          user.name,
          user.role,
          `${wh.name} (ประเภท${btRow.name}) สถานะ${bucketLabels[r.bucket]}: ปรับจาก ${r.before} เป็น ${r.after} (${r.diff > 0 ? '+' : ''}${r.diff})${r.note ? ` หมายเหตุ: ${r.note}` : ''}`,
          reportId,
        ),
      );
    }
  }

  let batchRes: D1Result[];
  try {
    batchRes = await c.env.DB.batch(stmts);
  } catch (err) {
    if (parsed.data.idempotencyKey && err instanceof Error && err.message.includes('UNIQUE')) {
      const dup = await c.env.DB.prepare(
        'SELECT id, warehouse_id, basket_type_id FROM adjustment_reports WHERE idempotency_key = ?',
      )
        .bind(parsed.data.idempotencyKey)
        .first<{ id: string; warehouse_id: string; basket_type_id: string }>();
      if (dup && dup.warehouse_id === id && dup.basket_type_id === btId) {
        return c.json({ reportId: dup.id, deduplicated: true });
      }
      if (dup) {
        return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
      }
    }
    throw err;
  }

  if ((batchRes[0].meta?.changes ?? 0) !== 1 || (batchRes[1].meta?.changes ?? 0) !== 1 || (batchRes[2].meta?.changes ?? 0) !== 1) {
    if (parsed.data.idempotencyKey) {
      const dup = await c.env.DB.prepare(
        'SELECT id, warehouse_id, basket_type_id FROM adjustment_reports WHERE idempotency_key = ?',
      )
        .bind(parsed.data.idempotencyKey)
        .first<{ id: string; warehouse_id: string; basket_type_id: string }>();
      if (dup && dup.warehouse_id === id && dup.basket_type_id === btId) {
        return c.json({ reportId: dup.id, deduplicated: true });
      }
    }
    return c.json({ error: 'มียอดคลังเปลี่ยนแปลงระหว่างทำรายการ กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }
  return c.json({ reportId }, 201);
});

warehouseRoutes.get('/:id/adjustment-reports', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const whId = c.req.param('id');
  const btParam = c.req.query('basketTypeId');
  const btFilter = btParam && btParam !== 'all' ? btParam : null;
  const scopedWh = getScopedWarehouseId(user);
  if (scopedWh && whId !== scopedWh) {
    return c.json({ error: 'ไม่มีสิทธิ์ดูประวัติการปรับยอดของคลังอื่น' }, 403);
  }

  const [whMap, btMap, reports, rows] = await Promise.all([
    getWarehouseMap(c.env.DB),
    getBasketTypeMap(c.env.DB),
    btFilter
      ? c.env.DB.prepare(
          'SELECT * FROM adjustment_reports WHERE warehouse_id = ? AND basket_type_id = ? ORDER BY created_at DESC',
        )
          .bind(whId, btFilter)
          .all<{
            id: string;
            warehouse_id: string;
            basket_type_id: string;
            actor_name: string;
            total_before: number;
            total_after: number;
            total_lost: number;
            total_added: number;
            created_at: number;
          }>()
      : c.env.DB.prepare('SELECT * FROM adjustment_reports WHERE warehouse_id = ? ORDER BY created_at DESC')
          .bind(whId)
          .all<{
            id: string;
            warehouse_id: string;
            basket_type_id: string;
            actor_name: string;
            total_before: number;
            total_after: number;
            total_lost: number;
            total_added: number;
            created_at: number;
          }>(),
    btFilter
      ? c.env.DB.prepare(
          `SELECT r.* FROM adjustment_report_rows r
           WHERE r.report_id IN (
             SELECT id FROM adjustment_reports WHERE warehouse_id = ? AND basket_type_id = ?
           )`,
        )
          .bind(whId, btFilter)
          .all<{ report_id: string; bucket: Bucket; qty_before: number; qty_after: number; note: string }>()
      : c.env.DB.prepare(
          `SELECT r.* FROM adjustment_report_rows r
           WHERE r.report_id IN (
             SELECT id FROM adjustment_reports WHERE warehouse_id = ?
           )`,
        )
          .bind(whId)
          .all<{ report_id: string; bucket: Bucket; qty_before: number; qty_after: number; note: string }>(),
  ]);

  const rowMap = new Map<string, { bucket: Bucket; before: number; after: number; note: string }[]>();
  for (const r of rows.results || []) {
    const list = rowMap.get(r.report_id) ?? [];
    list.push({ bucket: r.bucket, before: r.qty_before, after: r.qty_after, note: r.note });
    rowMap.set(r.report_id, list);
  }

  const out = (reports.results || []).map((rep) => {
    const btId = rep.basket_type_id || DEFAULT_BASKET_TYPE_ID;
    return {
      id: rep.id,
      warehouseId: rep.warehouse_id,
      warehouseName: whMap.get(rep.warehouse_id) ?? rep.warehouse_id,
      basketTypeId: btId,
      basketTypeName: btMap.get(btId)?.name ?? btId,
      actorName: rep.actor_name,
      totalBefore: rep.total_before,
      totalAfter: rep.total_after,
      totalLost: rep.total_lost,
      totalAdded: rep.total_added,
      createdAt: rep.created_at,
      rows: rowMap.get(rep.id) ?? [],
    };
  });
  return c.json({ reports: out });
});
