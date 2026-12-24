import { Hono } from 'hono';
import { BASKET_TYPE_PALETTE } from '../../shared/types';
import { adminDeleteReasonSchema, createBasketTypeSchema, updateBasketTypeSchema } from '../../shared/validation';
import type { HonoEnv } from '../lib/types';
import { getScopedWarehouseId, invalidateSettingsCache, requireAuth, requireRole } from '../lib/auth';
import { type BasketTypeRow, mapBasketType } from '../lib/db-helpers';
import { deleteManyFromR2 } from '../lib/gdrive';

export const basketTypeRoutes = new Hono<HonoEnv>();

basketTypeRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');
  const includeAll =
    c.req.query('all') === '1' &&
    (user.role === 'admin' || (user.role === 'manager' && !getScopedWarehouseId(user)));
  const includeTotals =
    c.req.query('includeTotals') === '1' && (user.role === 'admin' || user.role === 'manager');

  const rows = await c.env.DB.prepare(
    includeAll
      ? 'SELECT * FROM basket_types ORDER BY sort_order ASC, created_at ASC'
      : 'SELECT * FROM basket_types WHERE is_active = 1 ORDER BY sort_order ASC, created_at ASC',
  ).all<BasketTypeRow>();

  const list = (rows.results || []).map(mapBasketType);
  if (!includeTotals || list.length === 0) {
    return c.json({ basketTypes: list });
  }

  const scopedWh = getScopedWarehouseId(user);
  const [whSums, trSums] = await Promise.all([
    scopedWh
      ? c.env.DB.prepare(
          `SELECT s.basket_type_id,
                  COALESCE(SUM(s.in_use + s.empty + s.damaged + s.destroy), 0) AS qty
           FROM warehouse_basket_stocks s
           JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
           WHERE s.warehouse_id = ?
           GROUP BY s.basket_type_id`,
        )
          .bind(scopedWh)
          .all<{ basket_type_id: string; qty: number }>()
      : c.env.DB.prepare(
          `SELECT s.basket_type_id,
                  COALESCE(SUM(s.in_use + s.empty + s.damaged + s.destroy), 0) AS qty
           FROM warehouse_basket_stocks s
           JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
           GROUP BY s.basket_type_id`,
        ).all<{ basket_type_id: string; qty: number }>(),
    scopedWh
      ? c.env.DB.prepare(
          `SELECT basket_type_id,
                  COALESCE(SUM(CASE WHEN (status = 'transit' AND (from_warehouse_id = ? OR to_warehouse_id = ? OR to_warehouse_id IS NULL))
                                    OR (status = 'mgr' AND (from_warehouse_id = ? OR to_warehouse_id = ?)) THEN pick_qty
                                    WHEN status = 'diff' AND to_warehouse_id = ? THEN pick_qty - COALESCE(recv_qty, 0)
                                    ELSE 0 END), 0) AS qty
           FROM transfers
           WHERE status IN ('transit', 'mgr', 'diff')
           GROUP BY basket_type_id`,
        )
          .bind(scopedWh, scopedWh, scopedWh, scopedWh, scopedWh)
          .all<{ basket_type_id: string; qty: number }>()
      : c.env.DB.prepare(
          `SELECT basket_type_id,
                  COALESCE(SUM(CASE WHEN status IN ('transit', 'mgr') THEN pick_qty
                                    WHEN status = 'diff' THEN pick_qty - COALESCE(recv_qty, 0)
                                    ELSE 0 END), 0) AS qty
           FROM transfers
           WHERE status IN ('transit', 'mgr', 'diff')
           GROUP BY basket_type_id`,
        ).all<{ basket_type_id: string; qty: number }>(),
  ]);

  const totalsMap = new Map<string, number>();
  for (const r of whSums.results || []) {
    totalsMap.set(r.basket_type_id, (totalsMap.get(r.basket_type_id) ?? 0) + Number(r.qty ?? 0));
  }
  for (const r of trSums.results || []) {
    totalsMap.set(r.basket_type_id, (totalsMap.get(r.basket_type_id) ?? 0) + Number(r.qty ?? 0));
  }

  return c.json({
    basketTypes: list.map((bt) => ({ ...bt, totalInSystem: totalsMap.get(bt.id) ?? 0 })),
  });
});

basketTypeRoutes.post('/', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'เฉพาะผู้จัดการสำนักงานใหญ่และ Admin เท่านั้นที่เพิ่มประเภทได้' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = createBasketTypeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกชื่อประเภทให้ถูกต้อง' }, 400);
  }

  const countRow = await c.env.DB.prepare(
    'SELECT COUNT(*) AS cnt, COALESCE(MAX(sort_order), 0) AS max_ord FROM basket_types',
  ).first<{ cnt: number; max_ord: number }>();
  const cnt = Number(countRow?.cnt ?? 0);
  const sortOrder = Number(countRow?.max_ord ?? 0) + 1;
  const suffix = crypto.randomUUID().slice(0, 6).toUpperCase();
  const id = `BT-${suffix}`;
  const code = parsed.data.code || `BT${String(cnt + 1).padStart(2, '0')}-${suffix.slice(0, 2)}`;
  const colorHex = parsed.data.colorHex || BASKET_TYPE_PALETTE[cnt % BASKET_TYPE_PALETTE.length];
  const now = Date.now();

  const dup = await c.env.DB.prepare(
    'SELECT id FROM basket_types WHERE LOWER(code) = LOWER(?) OR LOWER(name) = LOWER(?)',
  )
    .bind(code, parsed.data.name)
    .first<{ id: string }>();
  if (dup) {
    return c.json({ error: 'ชื่อหรือรหัสประเภทนี้มีอยู่ในระบบแล้ว' }, 409);
  }

  const warehouses = await c.env.DB.prepare('SELECT id FROM warehouses').all<{ id: string }>();
  const normLabel = (v?: string | null): string | null => {
    const t = v?.trim();
    return t ? t : null;
  };
  const bl = parsed.data.bucketLabels;
  const labelInUse = bl ? normLabel(bl.inUse) : null;
  const labelEmpty = bl ? normLabel(bl.empty) : null;
  const labelDamaged = bl ? normLabel(bl.damaged) : null;
  const labelDestroy = bl ? normLabel(bl.destroy) : null;

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO basket_types
       (id, code, name, color_hex, sort_order, is_active, label_in_use, label_empty, label_damaged, label_destroy, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id,
      code,
      parsed.data.name,
      colorHex,
      sortOrder,
      labelInUse,
      labelEmpty,
      labelDamaged,
      labelDestroy,
      now,
      now,
    ),
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, 'เพิ่มประเภท', ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      `${parsed.data.name} (${code})`,
    ),
  ];

  for (const w of warehouses.results || []) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR IGNORE INTO warehouse_basket_stocks
         (warehouse_id, basket_type_id, in_use, empty, damaged, destroy, version, updated_at)
         VALUES (?, ?, 0, 0, 0, 0, 1, ?)`,
      ).bind(w.id, id, now),
    );
  }

  try {
    await c.env.DB.batch(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      return c.json({ error: 'ชื่อหรือรหัสประเภทนี้มีอยู่ในระบบแล้ว' }, 409);
    }
    throw err;
  }

  const created = await c.env.DB.prepare('SELECT * FROM basket_types WHERE id = ?')
    .bind(id)
    .first<BasketTypeRow>();
  return c.json({ basketType: created ? { ...mapBasketType(created), totalInSystem: 0 } : null }, 201);
});

basketTypeRoutes.patch('/:id', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'เฉพาะผู้จัดการสำนักงานใหญ่และ Admin เท่านั้นที่แก้ไขประเภทได้' }, 403);
  }
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = updateBasketTypeSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'ข้อมูลประเภทไม่ถูกต้อง' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM basket_types WHERE id = ?')
    .bind(id)
    .first<BasketTypeRow>();
  if (!existing) return c.json({ error: 'ไม่พบประเภท' }, 404);

  const nextName = parsed.data.name ?? existing.name;
  const nextCode = parsed.data.code ?? existing.code;
  const nextColor = parsed.data.colorHex ?? existing.color_hex;
  const nextSort = parsed.data.sortOrder ?? existing.sort_order;
  const nextActive = parsed.data.isActive !== undefined ? (parsed.data.isActive ? 1 : 0) : existing.is_active;

  const dup = await c.env.DB.prepare(
    'SELECT id FROM basket_types WHERE id != ? AND (LOWER(code) = LOWER(?) OR LOWER(name) = LOWER(?))',
  )
    .bind(id, nextCode, nextName)
    .first<{ id: string }>();
  if (dup) {
    return c.json({ error: 'ชื่อหรือรหัสประเภทซ้ำกับรายการอื่น' }, 409);
  }

  if (existing.is_active === 1 && nextActive === 0) {
    const [activeCnt, stockSum, openTr] = await Promise.all([
      c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM basket_types WHERE is_active = 1').first<{ cnt: number }>(),
      c.env.DB.prepare(
        `SELECT COALESCE(SUM(s.in_use + s.empty + s.damaged + s.destroy), 0) AS qty
         FROM warehouse_basket_stocks s
         JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
         WHERE s.basket_type_id = ?`,
      )
        .bind(id)
        .first<{ qty: number }>(),
      c.env.DB.prepare(
        `SELECT COUNT(*) AS cnt FROM transfers WHERE basket_type_id = ? AND status IN ('transit', 'mgr', 'diff')`,
      )
        .bind(id)
        .first<{ cnt: number }>(),
    ]);
    if (Number(activeCnt?.cnt ?? 0) <= 1) {
      return c.json({ error: 'ต้องมีประเภทที่เปิดใช้งานอย่างน้อย 1 ประเภทในระบบ' }, 409);
    }
    const remainingStock = Number(stockSum?.qty ?? 0);
    const remainingTr = Number(openTr?.cnt ?? 0);
    if (remainingStock > 0 || remainingTr > 0) {
      return c.json(
        {
          error: `ไม่สามารถปิดใช้งานประเภทนี้ได้ เนื่องจากยังมีสต็อกคงค้าง ${remainingStock}${remainingTr > 0 ? ` และงานค้าง ${remainingTr} งาน` : ''} กรุณาปรับยอดเป็น 0 ก่อน`,
        },
        409,
      );
    }
  }

  const normLabel = (v?: string | null): string | null => {
    const t = v?.trim();
    return t ? t : null;
  };
  let nextLabelInUse: string | null = existing.label_in_use ?? null;
  let nextLabelEmpty: string | null = existing.label_empty ?? null;
  let nextLabelDamaged: string | null = existing.label_damaged ?? null;
  let nextLabelDestroy: string | null = existing.label_destroy ?? null;
  let labelsChanged = false;
  if (parsed.data.bucketLabels === null) {
    nextLabelInUse = null;
    nextLabelEmpty = null;
    nextLabelDamaged = null;
    nextLabelDestroy = null;
    labelsChanged = true;
  } else if (parsed.data.bucketLabels !== undefined) {
    const bl = parsed.data.bucketLabels;
    if (bl.inUse !== undefined) nextLabelInUse = normLabel(bl.inUse);
    if (bl.empty !== undefined) nextLabelEmpty = normLabel(bl.empty);
    if (bl.damaged !== undefined) nextLabelDamaged = normLabel(bl.damaged);
    if (bl.destroy !== undefined) nextLabelDestroy = normLabel(bl.destroy);
    labelsChanged = true;
  }

  const now = Date.now();
  const action =
    existing.is_active === 1 && nextActive === 0
      ? 'ปิดใช้งานประเภท'
      : existing.is_active === 0 && nextActive === 1
        ? 'เปิดใช้งานประเภท'
        : labelsChanged &&
            nextName === existing.name &&
            nextCode === existing.code &&
            nextColor === existing.color_hex
          ? 'เปลี่ยนชื่อสถานะแยกตามประเภท'
          : 'แก้ไขประเภท';

  const labelSummary = labelsChanged
    ? ` · ชื่อสถานะ: ${
        nextLabelInUse || nextLabelEmpty || nextLabelDamaged || nextLabelDestroy
          ? [
              nextLabelInUse || '(ค่ากลาง)',
              nextLabelEmpty || '(ค่ากลาง)',
              nextLabelDamaged || '(ค่ากลาง)',
              nextLabelDestroy || '(ค่ากลาง)',
            ].join(' / ')
          : 'ใช้ค่ากลาง'
      }`
    : '';

  const isDeactivating = existing.is_active === 1 && nextActive === 0;
  let updRes: D1Result;
  try {
    updRes = await c.env.DB.prepare(
      `UPDATE basket_types
       SET name = ?, code = ?, color_hex = ?, sort_order = ?, is_active = ?,
           label_in_use = ?, label_empty = ?, label_damaged = ?, label_destroy = ?, updated_at = ?
       WHERE id = ?
         AND (
           ? = 0
           OR (
             (SELECT COUNT(*) FROM basket_types WHERE is_active = 1) > 1
             AND NOT EXISTS (
               SELECT 1 FROM warehouse_basket_stocks s
               JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
               WHERE s.basket_type_id = ? AND (s.in_use + s.empty + s.damaged + s.destroy) > 0
             )
             AND NOT EXISTS (
               SELECT 1 FROM transfers WHERE basket_type_id = ? AND status IN ('transit', 'mgr', 'diff')
             )
           )
         )`,
    )
      .bind(
        nextName,
        nextCode,
        nextColor,
        nextSort,
        nextActive,
        nextLabelInUse,
        nextLabelEmpty,
        nextLabelDamaged,
        nextLabelDestroy,
        now,
        id,
        isDeactivating ? 1 : 0,
        id,
        id,
      )
      .run();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      return c.json({ error: 'ชื่อหรือรหัสประเภทซ้ำกับรายการอื่น' }, 409);
    }
    throw err;
  }

  if ((updRes.meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่สามารถแก้ไขหรือปิดใช้งานประเภทได้ ข้อมูลมีการเปลี่ยนแปลง กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }

  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      action,
      `${existing.name} (${existing.code}) → ${nextName} (${nextCode})${labelSummary}`,
    )
    .run();

  const updated = await c.env.DB.prepare('SELECT * FROM basket_types WHERE id = ?')
    .bind(id)
    .first<BasketTypeRow>();
  return c.json({ basketType: updated ? mapBasketType(updated) : null });
});

basketTypeRoutes.delete('/:id', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'เฉพาะผู้จัดการสำนักงานใหญ่และ Admin เท่านั้นที่ลบประเภทได้' }, 403);
  }
  const id = c.req.param('id');
  const existing = await c.env.DB.prepare('SELECT * FROM basket_types WHERE id = ?')
    .bind(id)
    .first<BasketTypeRow>();
  if (!existing) return c.json({ error: 'ไม่พบประเภท' }, 404);

  const [activeCnt, stockSum, customStockSum, openTrCnt, trCnt, mvCnt, adjCnt] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM basket_types WHERE is_active = 1').first<{ cnt: number }>(),
    c.env.DB.prepare(
      'SELECT COALESCE(SUM(in_use + empty + damaged + destroy), 0) AS qty FROM warehouse_basket_stocks WHERE basket_type_id = ?',
    )
      .bind(id)
      .first<{ qty: number }>(),
    c.env.DB.prepare(
      'SELECT COALESCE(SUM(qty), 0) AS qty FROM warehouse_basket_stock_custom WHERE basket_type_id = ?',
    )
      .bind(id)
      .first<{ qty: number }>(),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM transfers WHERE basket_type_id = ? AND status IN ('transit', 'mgr', 'diff')",
    )
      .bind(id)
      .first<{ cnt: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM transfers WHERE basket_type_id = ?')
      .bind(id)
      .first<{ cnt: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM movements WHERE basket_type_id = ?')
      .bind(id)
      .first<{ cnt: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM adjustment_reports WHERE basket_type_id = ?')
      .bind(id)
      .first<{ cnt: number }>(),
  ]);

  if (existing.is_active === 1 && Number(activeCnt?.cnt ?? 0) <= 1) {
    return c.json({ error: 'ไม่สามารถลบประเภทสุดท้ายที่ใช้งานอยู่ได้' }, 409);
  }
  const totalRemainingStock = Number(stockSum?.qty ?? 0) + Number(customStockSum?.qty ?? 0);
  if (totalRemainingStock > 0) {
    return c.json({ error: `ยังมีสต็อกคงเหลือ ${totalRemainingStock} ไม่สามารถลบได้ กรุณาปรับยอดเป็น 0 ก่อน` }, 409);
  }
  if (Number(openTrCnt?.cnt ?? 0) > 0) {
    return c.json({ error: `ยังมีงานขนส่ง/รอตรวจสอบของประเภทนี้อยู่ ${openTrCnt?.cnt} งาน กรุณาปิดงานก่อนลบ` }, 409);
  }
  const historyRefs = Number(trCnt?.cnt ?? 0) + Number(mvCnt?.cnt ?? 0) + Number(adjCnt?.cnt ?? 0);
  const now = Date.now();
  if (historyRefs > 0) {
    if (user.role !== 'admin') {
      return c.json(
        { error: 'ประเภทนี้มีประวัติรายการย้อนหลังในระบบแล้ว เฉพาะ Admin เท่านั้นที่ลบถาวรได้ (หรือกด “ปิดใช้งาน” แทน)' },
        409,
      );
    }
    const body = await c.req.json().catch(() => null);
    const parsedReason = adminDeleteReasonSchema.safeParse(body);
    if (!parsedReason.success) {
      return c.json(
        { error: parsedReason.error.issues[0]?.message || 'กรุณาระบุเหตุผลในการลบประเภทวัสดุที่มีประวัติแล้ว' },
        400,
      );
    }

    const photoRows = await c.env.DB.prepare(
      `SELECT file_key, storage_provider FROM photos
       WHERE transfer_id IN (SELECT id FROM transfers WHERE basket_type_id = ?)
          OR movement_id IN (
            SELECT id FROM movements
            WHERE basket_type_id = ?
               OR report_id IN (SELECT id FROM adjustment_reports WHERE basket_type_id = ?)
               OR transfer_id IN (SELECT id FROM transfers WHERE basket_type_id = ?)
          )`,
    )
      .bind(id, id, id, id)
      .all<{ file_key: string; storage_provider: string }>();

    const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;
    const forceRes = await c.env.DB.batch([
      c.env.DB.prepare(
        `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
         SELECT ?, ?, ?, ?, ?, 'ลบประเภท', ?
         WHERE EXISTS (SELECT 1 FROM basket_types WHERE id = ?)
           AND NOT (EXISTS (SELECT 1 FROM basket_types WHERE id = ? AND is_active = 1)
             AND (SELECT COUNT(*) FROM basket_types WHERE is_active = 1) <= 1)
           AND COALESCE((SELECT SUM(in_use + empty + damaged + destroy) FROM warehouse_basket_stocks WHERE basket_type_id = ?), 0) = 0
           AND COALESCE((SELECT SUM(qty) FROM warehouse_basket_stock_custom WHERE basket_type_id = ?), 0) = 0
           AND NOT EXISTS (SELECT 1 FROM transfers WHERE basket_type_id = ? AND status IN ('transit', 'mgr', 'diff'))`,
      ).bind(
        auId,
        now,
        user.id,
        user.name,
        user.role,
        `${existing.name} (${existing.code}) · ล้างประวัติ ${historyRefs} รายการ เหตุผล: ${parsedReason.data.reason}`,
        id,
        id,
        id,
        id,
        id,
      ),
      c.env.DB.prepare(
        `DELETE FROM photos
         WHERE (transfer_id IN (SELECT id FROM transfers WHERE basket_type_id = ?)
             OR movement_id IN (
               SELECT id FROM movements
               WHERE basket_type_id = ?
                  OR report_id IN (SELECT id FROM adjustment_reports WHERE basket_type_id = ?)
                  OR transfer_id IN (SELECT id FROM transfers WHERE basket_type_id = ?)
             ))
           AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(id, id, id, id, auId),
      c.env.DB.prepare(
        `DELETE FROM movements
         WHERE (basket_type_id = ?
             OR report_id IN (SELECT id FROM adjustment_reports WHERE basket_type_id = ?)
             OR transfer_id IN (SELECT id FROM transfers WHERE basket_type_id = ?))
           AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(id, id, id, auId),
      c.env.DB.prepare(
        `DELETE FROM adjustment_report_rows
         WHERE report_id IN (SELECT id FROM adjustment_reports WHERE basket_type_id = ?)
           AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(id, auId),
      c.env.DB.prepare(
        'DELETE FROM adjustment_reports WHERE basket_type_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
      c.env.DB.prepare(
        'DELETE FROM transfers WHERE basket_type_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
      c.env.DB.prepare(
        'DELETE FROM warehouse_basket_stock_custom WHERE basket_type_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
      c.env.DB.prepare(
        'DELETE FROM warehouse_basket_stocks WHERE basket_type_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
      c.env.DB.prepare(
        'DELETE FROM basket_types WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
    ]);

    if ((forceRes[0].meta?.changes ?? 0) !== 1 || (forceRes[forceRes.length - 1].meta?.changes ?? 0) !== 1) {
      return c.json({ error: 'ไม่สามารถลบประเภทได้ ข้อมูลมีการเปลี่ยนแปลง กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
    }

    const r2Keys = (photoRows.results || []).filter((p) => p.storage_provider === 'r2').map((p) => p.file_key);
    await deleteManyFromR2(c.env, r2Keys);
    if ((photoRows.results || []).some((p) => p.storage_provider === 'd1_pending')) {
      await invalidateSettingsCache(c.env.DB, c.env);
    }
    return c.json({ ok: true });
  }
  const delRes = await c.env.DB.batch([
    c.env.DB.prepare(
      `DELETE FROM warehouse_basket_stocks
       WHERE basket_type_id = ?
         AND (in_use + empty + damaged + destroy) = 0
         AND NOT EXISTS (
           SELECT 1 FROM warehouse_basket_stocks s2
           WHERE s2.basket_type_id = ? AND (s2.in_use + s2.empty + s2.damaged + s2.destroy) > 0
         )
         AND NOT EXISTS (
           SELECT 1 FROM basket_types bt
           WHERE bt.id = ? AND bt.is_active = 1 AND (SELECT COUNT(*) FROM basket_types WHERE is_active = 1) <= 1
         )
         AND NOT EXISTS (SELECT 1 FROM transfers WHERE basket_type_id = ?)
         AND NOT EXISTS (SELECT 1 FROM movements WHERE basket_type_id = ?)
         AND NOT EXISTS (SELECT 1 FROM adjustment_reports WHERE basket_type_id = ?)`,
    ).bind(id, id, id, id, id, id),
    c.env.DB.prepare(
      `DELETE FROM basket_types
       WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM warehouse_basket_stocks WHERE basket_type_id = ?)
         AND NOT (is_active = 1 AND (SELECT COUNT(*) FROM basket_types WHERE is_active = 1) <= 1)
         AND NOT EXISTS (SELECT 1 FROM transfers WHERE basket_type_id = ?)
         AND NOT EXISTS (SELECT 1 FROM movements WHERE basket_type_id = ?)
         AND NOT EXISTS (SELECT 1 FROM adjustment_reports WHERE basket_type_id = ?)`,
    ).bind(id, id, id, id, id),
  ]);
  if ((delRes[1].meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่สามารถลบประเภทได้ ข้อมูลมีการเปลี่ยนแปลง กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }

  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'ลบประเภท', ?)`,
  )
    .bind(`AU-${crypto.randomUUID().slice(0, 10)}`, now, user.id, user.name, user.role, `${existing.name} (${existing.code})`)
    .run();

  return c.json({ ok: true });
});
