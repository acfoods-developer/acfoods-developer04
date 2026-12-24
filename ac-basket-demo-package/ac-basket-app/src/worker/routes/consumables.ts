import { Hono } from 'hono';
import {
  computeConsumableLineCalc,
  type ConsumableDto,
  type ConsumableRequisitionDto,
  type ConsumableRequisitionItemDto,
  type ConsumableStockLogDto,
  getConsumableStockTolerance,
  parseBangkokDateRange,
  type PhotoKind,
  type PhotoRefDto,
  type Role,
  roundConsumableCost,
  roundConsumableMoney,
  roundConsumableQty,
} from '../../shared/types';
import {
  adjustConsumableStockSchema,
  adminDeleteReasonSchema,
  cancelConsumableRequisitionSchema,
  createConsumableRequisitionSchema,
  createConsumableSchema,
  updateConsumableSchema,
} from '../../shared/validation';
import { buildXlsxBytes, type XlsxCell, type XlsxSheetInput } from '../../shared/xlsx';
import type { HonoEnv } from '../lib/types';
import { getScopedWarehouseId, getSystemSettings, invalidateSettingsCache, requireAuth, requireRole } from '../lib/auth';
import { sha256Hex } from '../lib/crypto';
import { bangkokDateParts, chunkArray, getWarehouseMap } from '../lib/db-helpers';
import { deleteManyFromR2 } from '../lib/gdrive';

export const consumableRoutes = new Hono<HonoEnv>();

interface ConsumableRow {
  id: string;
  code: string;
  name: string;
  unit: string;
  unit_price: number;
  pieces_per_unit: number | null;
  piece_unit: string | null;
  stock_qty: number | null;
  min_stock: number | null;
  enforce_stock: number;
  note: string | null;
  is_active: number;
  sort_order: number | null;
  created_at: number;
  updated_at: number;
  warehouse_qty?: number | null;
}

interface ConsumableRequisitionRow {
  id: string;
  warehouse_id: string;
  vehicle_id: string | null;
  vehicle_label: string | null;
  actor_id: string;
  actor_name: string;
  actor_role: Role;
  total_qty: number | null;
  total_amount: number;
  note: string | null;
  status: 'completed' | 'cancelled';
  cancel_reason: string | null;
  cancelled_by_name: string | null;
  cancelled_at: number | null;
  created_at: number;
}

function mapConsumable(r: ConsumableRow): ConsumableDto {
  const unitPrice = roundConsumableMoney(r.unit_price);
  const piecesPerUnit = Math.max(1, Math.floor(Number(r.pieces_per_unit ?? 1) || 1));
  const pieceUnit = (r.piece_unit || 'ชิ้น').trim() || 'ชิ้น';
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    unit: r.unit,
    unitPrice,
    piecesPerUnit,
    pieceUnit,
    avgCostPerPiece: roundConsumableCost(unitPrice / piecesPerUnit),
    stockQty: roundConsumableQty(r.stock_qty ?? 0),
    minStock: Number(r.min_stock ?? 0),
    enforceStock: r.enforce_stock === 1,
    note: r.note || '',
    isActive: r.is_active === 1,
    sortOrder: Number(r.sort_order ?? 0),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function maskConsumablePrices(dto: ConsumableDto): ConsumableDto {
  return { ...dto, unitPrice: 0, avgCostPerPiece: 0 };
}

function maskRequisitionPrices(req: ConsumableRequisitionDto): ConsumableRequisitionDto {
  return {
    ...req,
    totalAmount: 0,
    items: req.items.map((it) => ({ ...it, unitPrice: 0, lineTotal: 0 })),
  };
}

function maskForRole(req: ConsumableRequisitionDto, isMgrOrAdmin: boolean): ConsumableRequisitionDto {
  return !isMgrOrAdmin ? maskRequisitionPrices(req) : req;
}

async function resolveDuplicateRequisition(
  db: D1Database,
  idempotencyKey: string,
  userId: string,
  warehouseId: string,
  isMgrOrAdmin: boolean,
): Promise<{ status: 'match'; requisition: ConsumableRequisitionDto } | { status: 'conflict' } | { status: 'none' }> {
  const dup = await db
    .prepare('SELECT * FROM consumable_requisitions WHERE idempotency_key = ?')
    .bind(idempotencyKey)
    .first<ConsumableRequisitionRow>();
  if (!dup) return { status: 'none' };
  if (dup.actor_id === userId && dup.warehouse_id === warehouseId) {
    const [requisition] = await hydrateRequisitions(db, [dup]);
    return { status: 'match', requisition: requisition ? maskForRole(requisition, isMgrOrAdmin) : requisition };
  }
  return { status: 'conflict' };
}

function parseDateRange(from?: string, to?: string): { fromMs: number | null; toMs: number | null } {
  return parseBangkokDateRange(from, to);
}

function formatThaiDateTime(ms: number): string {
  return new Date(ms).toLocaleString('th-TH', {
    timeZone: 'Asia/Bangkok',
    day: 'numeric',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

async function nextConsumableReqId(db: D1Database): Promise<string> {
  await db.prepare("INSERT OR IGNORE INTO sequences (name, val) VALUES ('consumable_req', 1)").run();
  const res = await db
    .prepare("UPDATE sequences SET val = val + 1 WHERE name = 'consumable_req' RETURNING val")
    .first<{ val: number }>();
  const n = (res?.val ?? Date.now() % 100000) - 1;
  return `CR-${String(Math.max(1, n)).padStart(4, '0')}`;
}

async function hydrateRequisitions(db: D1Database, rows: ConsumableRequisitionRow[]): Promise<ConsumableRequisitionDto[]> {
  if (rows.length === 0) return [];
  const whMap = await getWarehouseMap(db);
  const reqIds = rows.map((r) => r.id);
  const chunks = chunkArray(reqIds, 75);
  const itemMap = new Map<string, ConsumableRequisitionItemDto[]>();
  const photoMap = new Map<string, PhotoRefDto[]>();

  const stmts: D1PreparedStatement[] = [
    ...chunks.map((ch) => {
      const ph = ch.map(() => '?').join(',');
      return db
        .prepare(`SELECT * FROM consumable_requisition_items WHERE requisition_id IN (${ph}) ORDER BY rowid ASC`)
        .bind(...ch);
    }),
    ...chunks.map((ch) => {
      const ph = ch.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT id, consumable_req_id, kind, storage_provider, taken_at
           FROM photos
           WHERE consumable_req_id IN (${ph})
           ORDER BY taken_at ASC`,
        )
        .bind(...ch);
    }),
  ];

  if (stmts.length > 0) {
    const batchRes = await db.batch(stmts);
    for (let i = 0; i < chunks.length; i++) {
      for (const raw of (batchRes[i].results || []) as {
        id: string;
        requisition_id: string;
        consumable_id: string;
        consumable_code: string;
        consumable_name: string;
        unit: string;
        qty: number;
        base_qty: number | null;
        unit_price: number;
        line_total: number;
      }[]) {
        const list = itemMap.get(raw.requisition_id) ?? [];
        list.push({
          id: raw.id,
          consumableId: raw.consumable_id,
          consumableCode: raw.consumable_code,
          consumableName: raw.consumable_name,
          unit: raw.unit,
          qty: Number(raw.qty),
          baseQty: roundConsumableQty(raw.base_qty && raw.base_qty > 0 ? raw.base_qty : raw.qty),
          unitPrice: roundConsumableCost(raw.unit_price),
          lineTotal: roundConsumableMoney(raw.line_total),
        });
        itemMap.set(raw.requisition_id, list);
      }
    }
    for (let i = 0; i < chunks.length; i++) {
      const photoRes = batchRes[chunks.length + i];
      for (const p of (photoRes.results || []) as {
        id: string;
        consumable_req_id: string;
        kind: PhotoKind;
        storage_provider: 'r2' | 'gdrive' | 'd1_pending';
        taken_at: number;
      }[]) {
        const list = photoMap.get(p.consumable_req_id) ?? [];
        list.push({
          id: p.id,
          kind: p.kind,
          url: `/api/photos/${encodeURIComponent(p.id)}`,
          storageProvider: p.storage_provider,
          takenAt: p.taken_at,
        });
        photoMap.set(p.consumable_req_id, list);
      }
    }
  }

  return rows.map((r) => ({
    id: r.id,
    warehouseId: r.warehouse_id,
    warehouseName: whMap.get(r.warehouse_id) ?? r.warehouse_id,
    vehicleId: r.vehicle_id,
    vehicleLabel: r.vehicle_label || '',
    actorId: r.actor_id,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    totalQty: Number(r.total_qty ?? 0),
    totalAmount: roundConsumableMoney(r.total_amount),
    note: r.note || '',
    status: r.status,
    cancelReason: r.cancel_reason || '',
    cancelledByName: r.cancelled_by_name ?? null,
    cancelledAt: r.cancelled_at ?? null,
    createdAt: r.created_at,
    items: itemMap.get(r.id) ?? [],
    photos: photoMap.get(r.id) ?? [],
  }));
}

async function queryRequisitionsList(
  db: D1Database,
  opts: {
    actorId?: string | null;
    warehouseId?: string | null;
    consumableId?: string | null;
    from?: string;
    to?: string;
    status?: string | null;
    search?: string;
    limit?: number;
    offset?: number;
  },
): Promise<ConsumableRequisitionDto[]> {
  const conds: string[] = [];
  const params: (string | number)[] = [];
  if (opts.actorId) {
    conds.push('r.actor_id = ?');
    params.push(opts.actorId);
  }
  if (opts.warehouseId && opts.warehouseId !== 'all') {
    conds.push('r.warehouse_id = ?');
    params.push(opts.warehouseId);
  }
  if (opts.status === 'completed' || opts.status === 'cancelled') {
    conds.push('r.status = ?');
    params.push(opts.status);
  }
  const { fromMs, toMs } = parseDateRange(opts.from, opts.to);
  if (fromMs !== null) {
    conds.push('r.created_at >= ?');
    params.push(fromMs);
  }
  if (toMs !== null) {
    conds.push('r.created_at <= ?');
    params.push(toMs);
  }
  if (opts.consumableId && opts.consumableId !== 'all') {
    conds.push(
      'EXISTS (SELECT 1 FROM consumable_requisition_items i WHERE i.requisition_id = r.id AND i.consumable_id = ?)',
    );
    params.push(opts.consumableId);
  }
  if (opts.search) {
    conds.push(
      `(instr(lower(r.id), lower(?)) > 0 OR EXISTS (SELECT 1 FROM consumable_requisition_items i WHERE i.requisition_id = r.id
      AND (instr(lower(i.consumable_name), lower(?)) > 0 OR instr(lower(i.consumable_code), lower(?)) > 0)))`,
    );
    params.push(opts.search, opts.search, opts.search);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const hasLimit = typeof opts.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0;
  const limit = hasLimit ? Math.trunc(opts.limit!) : null;
  const stmt = db.prepare(
    limit
      ? `SELECT r.* FROM consumable_requisitions r ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT ? OFFSET ?`
      : `SELECT r.* FROM consumable_requisitions r ${where} ORDER BY r.created_at DESC, r.id DESC`,
  );
  const bound = limit ? stmt.bind(...params, limit, opts.offset ?? 0) : params.length > 0 ? stmt.bind(...params) : stmt;
  const res = await bound.all<ConsumableRequisitionRow>();
  return hydrateRequisitions(db, res.results || []);
}

consumableRoutes.get('/', requireAuth, async (c) => {
  const user = c.get('user');
  const isMgrOrAdmin = user.role === 'manager' || user.role === 'admin';
  const includeAll = isMgrOrAdmin && c.req.query('all') === '1';
  const includeStats = isMgrOrAdmin && c.req.query('includeStats') === '1';

  const rows = await c.env.DB.prepare(
    includeAll
      ? 'SELECT * FROM consumables ORDER BY is_active DESC, sort_order ASC, created_at ASC'
      : 'SELECT * FROM consumables WHERE is_active = 1 ORDER BY sort_order ASC, created_at ASC',
  ).all<ConsumableRow>();

  const list = (rows.results || []).map(mapConsumable);
  if (!isMgrOrAdmin) {
    return c.json({ consumables: list.map(maskConsumablePrices) });
  }
  const scopedWh = getScopedWarehouseId(user);
  let branchQtyMap: Map<string, number> | null = null;
  if (scopedWh && list.length > 0) {
    const branchStockRes = await c.env.DB.prepare(
      'SELECT consumable_id, qty FROM consumable_warehouse_stocks WHERE warehouse_id = ?',
    )
      .bind(scopedWh)
      .all<{ consumable_id: string; qty: number }>();
    branchQtyMap = new Map(
      (branchStockRes.results || []).map((r) => [r.consumable_id, roundConsumableQty(r.qty ?? 0)]),
    );
  }
  if (!includeStats || list.length === 0) {
    return c.json({
      consumables: branchQtyMap ? list.map((item) => ({ ...item, stockQty: branchQtyMap.get(item.id) ?? 0 })) : list,
    });
  }

  const whParam = scopedWh || (c.req.query('warehouseId') !== 'all' ? c.req.query('warehouseId') : null);
  const { fromMs, toMs } = parseDateRange(c.req.query('from'), c.req.query('to'));
  const conds: string[] = ["r.status = 'completed'"];
  const params: (string | number)[] = [];
  if (whParam) {
    conds.push('r.warehouse_id = ?');
    params.push(whParam);
  }
  if (fromMs !== null) {
    conds.push('r.created_at >= ?');
    params.push(fromMs);
  }
  if (toMs !== null) {
    conds.push('r.created_at <= ?');
    params.push(toMs);
  }

  const [agg, historyRes] = await Promise.all([
    c.env.DB.prepare(
      `SELECT i.consumable_id,
              COALESCE(SUM(CASE WHEN i.base_qty > 0 THEN i.base_qty ELSE i.qty END), 0) AS used_qty,
              COALESCE(SUM(i.line_total), 0) AS used_amount
       FROM consumable_requisition_items i
       JOIN consumable_requisitions r ON r.id = i.requisition_id
       WHERE ${conds.join(' AND ')}
       GROUP BY i.consumable_id`,
    )
      .bind(...params)
      .all<{ consumable_id: string; used_qty: number; used_amount: number }>(),
    scopedWh
      ? c.env.DB.prepare(
          `SELECT DISTINCT i.consumable_id
           FROM consumable_requisition_items i
           JOIN consumable_requisitions r ON r.id = i.requisition_id
           WHERE r.warehouse_id = ?
           UNION
           SELECT DISTINCT consumable_id
           FROM consumable_stock_logs
           WHERE warehouse_id = ?`,
        )
          .bind(scopedWh, scopedWh)
          .all<{ consumable_id: string }>()
      : c.env.DB.prepare(
          `SELECT consumable_id FROM consumable_requisition_items
           UNION
           SELECT consumable_id FROM consumable_stock_logs`,
        ).all<{ consumable_id: string }>(),
  ]);

  const historySet = new Set((historyRes.results || []).map((h) => h.consumable_id));
  const statMap = new Map(
    (agg.results || []).map((a) => [
      a.consumable_id,
      { qty: roundConsumableQty(a.used_qty ?? 0), amount: roundConsumableMoney(a.used_amount) },
    ]),
  );

  return c.json({
    consumables: list.map((item) => {
      const st = statMap.get(item.id);
      return {
        ...item,
        stockQty: branchQtyMap ? branchQtyMap.get(item.id) ?? 0 : item.stockQty,
        totalUsedQty: st?.qty ?? 0,
        totalUsedAmount: st?.amount ?? 0,
        hasHistory: historySet.has(item.id),
      };
    }),
  });
});

consumableRoutes.post('/', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'ผู้จัดการสาขาไม่สามารถเพิ่มรายการวัสดุสิ้นเปลืองส่วนกลางได้' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = createConsumableSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกข้อมูลวัสดุสิ้นเปลืองให้ถูกต้อง' }, 400);
  }

  const countRow = await c.env.DB.prepare(
    'SELECT COUNT(*) AS cnt, COALESCE(MAX(sort_order), 0) AS max_ord FROM consumables',
  ).first<{ cnt: number; max_ord: number }>();
  const cnt = Number(countRow?.cnt ?? 0);
  const sortOrder = Number(countRow?.max_ord ?? 0) + 1;
  const suffix = crypto.randomUUID().slice(0, 6).toUpperCase();
  const id = `CON-${suffix}`;
  const code = parsed.data.code || `CON${String(cnt + 1).padStart(2, '0')}-${suffix.slice(0, 2)}`;
  const unitPrice = roundConsumableMoney(parsed.data.unitPrice);
  const piecesPerUnit = Math.max(1, parsed.data.piecesPerUnit ?? 1);
  const pieceUnit = (parsed.data.pieceUnit || 'ชิ้น').trim() || 'ชิ้น';
  const stockQty = roundConsumableQty(parsed.data.stockQty);
  const minStock = parsed.data.minStock;
  const enforceStock = parsed.data.enforceStock ? 1 : 0;
  const now = Date.now();

  const dup = await c.env.DB.prepare(
    'SELECT id FROM consumables WHERE LOWER(code) = LOWER(?) OR LOWER(name) = LOWER(?)',
  )
    .bind(code, parsed.data.name)
    .first();
  if (dup) {
    return c.json({ error: 'ชื่อหรือรหัสวัสดุสิ้นเปลืองนี้มีอยู่ในระบบแล้ว' }, 409);
  }

  const avgPieceTxt =
    piecesPerUnit > 1
      ? ` · ${piecesPerUnit} ${pieceUnit}/${parsed.data.unit} (เฉลี่ย ${roundConsumableCost(unitPrice / piecesPerUnit)} บ./${pieceUnit})`
      : '';
  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO consumables
       (id, code, name, unit, unit_price, pieces_per_unit, piece_unit, stock_qty, min_stock, enforce_stock, note, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    ).bind(
      id,
      code,
      parsed.data.name,
      parsed.data.unit,
      unitPrice,
      piecesPerUnit,
      pieceUnit,
      stockQty,
      minStock,
      enforceStock,
      parsed.data.note || '',
      sortOrder,
      now,
      now,
    ),
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, 'เพิ่มวัสดุสิ้นเปลือง', ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      `${parsed.data.name} (${code}) · ${unitPrice.toFixed(2)} บ./${parsed.data.unit}${avgPieceTxt} · สต็อกตั้งต้น ${stockQty}`,
    ),
  ];

  if (stockQty > 0) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO consumable_stock_logs
         (id, consumable_id, consumable_name, kind, qty_before, qty_delta, qty_after, unit_price, ref_id, actor_id, actor_name, note, created_at)
         VALUES (?, ?, ?, 'in', 0, ?, ?, ?, NULL, ?, ?, 'สต็อกตั้งต้น', ?)`,
      ).bind(
        `CSL-${crypto.randomUUID().slice(0, 10)}`,
        id,
        parsed.data.name,
        stockQty,
        stockQty,
        unitPrice,
        user.id,
        user.name,
        now,
      ),
    );
  }

  try {
    await c.env.DB.batch(stmts);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      return c.json({ error: 'ชื่อหรือรหัสวัสดุสิ้นเปลืองนี้มีอยู่ในระบบแล้ว' }, 409);
    }
    throw err;
  }

  const created = await c.env.DB.prepare('SELECT * FROM consumables WHERE id = ?')
    .bind(id)
    .first<ConsumableRow>();
  return c.json({ consumable: created ? mapConsumable(created) : null }, 201);
});

consumableRoutes.get('/warehouse-stocks', requireAuth, async (c) => {
  const user = c.get('user');
  let filterWhId: string | null = null;
  if (user.role === 'staff') {
    const settings = await getSystemSettings(c.env.DB, c.env);
    filterWhId = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    if (!filterWhId) {
      return c.json({ stocks: [], warehouses: [] });
    }
  } else if (user.role === 'manager') {
    filterWhId = getScopedWarehouseId(user);
  }

  const [stocks, warehouses] = await Promise.all([
    filterWhId
      ? c.env.DB.prepare(
          `SELECT ws.consumable_id AS consumableId, ws.warehouse_id AS warehouseId, ws.qty, ws.version
           FROM consumable_warehouse_stocks ws
           JOIN warehouses w ON w.id = ws.warehouse_id AND w.is_active = 1
           WHERE ws.warehouse_id = ?`,
        )
          .bind(filterWhId)
          .all<{ consumableId: string; warehouseId: string; qty: number; version: number }>()
      : c.env.DB.prepare(
          `SELECT ws.consumable_id AS consumableId, ws.warehouse_id AS warehouseId, ws.qty, ws.version
           FROM consumable_warehouse_stocks ws
           JOIN warehouses w ON w.id = ws.warehouse_id AND w.is_active = 1`,
        ).all<{ consumableId: string; warehouseId: string; qty: number; version: number }>(),
    filterWhId
      ? c.env.DB.prepare('SELECT id, name, color_hex AS colorHex FROM warehouses WHERE id = ? AND is_active = 1')
          .bind(filterWhId)
          .all<{ id: string; name: string; colorHex: string }>()
      : c.env.DB.prepare(
          'SELECT id, name, color_hex AS colorHex FROM warehouses WHERE is_active = 1 ORDER BY created_at, id',
        ).all<{ id: string; name: string; colorHex: string }>(),
  ]);
  return c.json({ stocks: stocks.results, warehouses: warehouses.results });
});

consumableRoutes.post('/:id/warehouse-stock', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const warehouseId = typeof body?.warehouseId === 'string' ? body.warehouseId : '';
  const requestKey = body?.idempotencyKey;
  if (requestKey !== undefined && (typeof requestKey !== 'string' || !requestKey.trim() || requestKey.length > 128)) {
    return c.json({ error: 'รหัสคำขอบันทึกสต็อกไม่ถูกต้อง' }, 400);
  }
  const action = body?.action;
  const qty = typeof body?.qty === 'number' ? roundConsumableQty(body.qty) : NaN;
  const version = body?.version;
  const note = typeof body?.note === 'string' ? body.note.trim().slice(0, 500) : '';

  if (
    !warehouseId ||
    !['in', 'adjust', 'missing', 'allocate'].includes(action) ||
    !Number.isFinite(qty) ||
    qty < 0 ||
    (action !== 'adjust' && qty === 0) ||
    (action === 'adjust' && (!Number.isInteger(version) || version < 0)) ||
    (action === 'missing' && !note)
  ) {
    return c.json({ error: 'กรุณาระบุคลัง วัสดุ และจำนวนให้ถูกต้อง วัสดุหายต้องมีหมายเหตุ' }, 400);
  }

  const scoped = getScopedWarehouseId(user);
  if ((scoped && scoped !== warehouseId) || (action === 'allocate' && scoped)) {
    return c.json({ error: 'ไม่มีสิทธิ์ปรับสต็อกคลังนี้' }, 403);
  }

  const fingerprint = requestKey
    ? await sha256Hex(JSON.stringify([id, warehouseId, action, qty, action === 'adjust' ? version : null, note]))
    : null;
  const logId = `CSL-${crypto.randomUUID()}`;
  const now = Date.now();

  const result = await c.env.DB.batch([
    c.env.DB.prepare(
      `WITH input AS (SELECT ? AS action, ? AS qty, ? AS version),
        current_stock AS (
          SELECT c.id, c.name, c.unit_price, c.stock_qty, w.id AS warehouse_id,
                 COALESCE(s.qty, 0) AS before_qty, COALESCE(s.version, 0) AS version,
                 COALESCE((SELECT SUM(qty) FROM consumable_warehouse_stocks WHERE consumable_id = c.id), 0) AS allocated
          FROM consumables c JOIN warehouses w ON w.id = ? AND w.is_active = 1
          LEFT JOIN consumable_warehouse_stocks s ON s.consumable_id = c.id AND s.warehouse_id = w.id
          WHERE c.id = ? AND c.is_active = 1
        ), movement AS (
          SELECT c.*, i.action,
            CASE i.action WHEN 'adjust' THEN ROUND(i.qty - c.before_qty, 4) WHEN 'missing' THEN -i.qty ELSE i.qty END AS delta
          FROM current_stock c CROSS JOIN input i
          WHERE (i.action != 'adjust' OR i.version = c.version)
            AND (i.action != 'missing' OR i.qty <= c.before_qty)
            AND (i.action != 'allocate' OR i.qty <= ROUND(c.stock_qty - c.allocated, 4))
        )
        INSERT INTO consumable_stock_logs
          (id, consumable_id, consumable_name, kind, qty_before, qty_delta, qty_after, unit_price, actor_id, actor_name, note, created_at, warehouse_id, warehouse_action, idempotency_key, request_fingerprint)
        SELECT ?, id, name, CASE WHEN action = 'in' THEN 'in' ELSE 'adjust' END,
          before_qty, delta, ROUND(before_qty + delta, 4), unit_price, ?, ?, ?, ?, warehouse_id, action, ?, ?
        FROM movement WHERE 1
        ON CONFLICT(actor_id, idempotency_key) DO NOTHING`,
    ).bind(action, qty, version ?? 0, warehouseId, id, logId, user.id, user.name, note, now, requestKey ?? null, fingerprint),
    c.env.DB.prepare(
      `INSERT INTO consumable_warehouse_stocks (consumable_id, warehouse_id, qty)
       SELECT consumable_id, warehouse_id, qty_after FROM consumable_stock_logs WHERE id = ?
       ON CONFLICT(consumable_id, warehouse_id) DO UPDATE SET qty = excluded.qty, version = version + 1`,
    ).bind(logId),
    c.env.DB.prepare(
      `UPDATE consumables SET stock_qty = ROUND(stock_qty + (
         SELECT CASE WHEN warehouse_action = 'allocate' THEN 0 ELSE qty_delta END FROM consumable_stock_logs WHERE id = ?
       ), 4), updated_at = ? WHERE id = ? AND EXISTS (SELECT 1 FROM consumable_stock_logs WHERE id = ?)`,
    ).bind(logId, now, id, logId),
  ]);

  if (result[0].meta.changes === 1) return c.json({ ok: true }, 201);
  if (requestKey) {
    const previous = await c.env.DB.prepare(
      'SELECT request_fingerprint FROM consumable_stock_logs WHERE actor_id = ? AND idempotency_key = ?',
    )
      .bind(user.id, requestKey)
      .first<{ request_fingerprint: string | null }>();
    if (previous) {
      if (previous.request_fingerprint === fingerprint) return c.json({ ok: true, deduplicated: true }, 200);
      return c.json({ error: 'รหัสคำขอซ้ำกับรายการสต็อกอื่น' }, 409);
    }
  }
  return c.json({ error: 'สต็อกเปลี่ยนแปลง ยอดไม่พอ หรือคลังหรือวัสดุถูกปิดใช้งาน' }, 409);
});

consumableRoutes.get('/stock-logs', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const branchScope = getScopedWarehouseId(user);
  const qWh = c.req.query('warehouseId');
  if (branchScope && qWh && qWh !== 'all' && qWh !== branchScope) {
    return c.json({ error: 'ไม่มีสิทธิ์ดูประวัติสต็อกของคลังอื่น' }, 403);
  }
  const scopedWh = branchScope || qWh;
  const conId = c.req.query('consumableId');
  const rawLimitParam = c.req.query('limit');
  const wantAllLogs = c.req.query('all') === '1' || rawLimitParam === 'all' || !rawLimitParam;
  const parsedLogLimit = rawLimitParam && rawLimitParam !== 'all' ? Number(rawLimitParam) : NaN;
  const limit = wantAllLogs
    ? null
    : Math.max(Number.isFinite(parsedLogLimit) && parsedLogLimit > 0 ? Math.trunc(parsedLogLimit) : 100, 1);
  const offset = Math.max(0, Math.trunc(Number(c.req.query('offset'))) || 0);
  const kind = c.req.query('kind');
  const search = c.req.query('search')?.trim().slice(0, 150);
  const actorId = c.req.query('actorId');
  const { fromMs, toMs } = parseDateRange(c.req.query('from'), c.req.query('to'));

  const conds: string[] = [];
  const params: (string | number)[] = [];
  if (conId && conId !== 'all') {
    conds.push('consumable_id = ?');
    params.push(conId);
  }
  if (fromMs !== null) {
    conds.push('created_at >= ?');
    params.push(fromMs);
  }
  if (toMs !== null) {
    conds.push('created_at <= ?');
    params.push(toMs);
  }
  if (actorId && actorId !== 'all') {
    conds.push('actor_id = ?');
    params.push(actorId);
  }
  if (search) {
    conds.push(
      `(instr(lower(consumable_name), lower(?)) > 0 OR instr(lower(COALESCE(ref_id, '')), lower(?)) > 0 OR consumable_id IN (
      SELECT id FROM consumables WHERE instr(lower(code), lower(?)) > 0))`,
    );
    params.push(search, search, search);
  }
  if (kind === 'non-requisition') conds.push("kind != 'requisition'");
  else if (kind && ['in', 'adjust', 'missing', 'cancel', 'allocate'].includes(kind)) {
    conds.push('COALESCE(warehouse_action, kind) = ?');
    params.push(kind);
  }
  if (scopedWh && scopedWh !== 'all') {
    conds.push(
      '(warehouse_id = ? OR (warehouse_id IS NULL AND ref_id IN (SELECT id FROM consumable_requisitions WHERE warehouse_id = ?)))',
    );
    params.push(scopedWh, scopedWh);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const logSql = limit
    ? `SELECT l.*, COALESCE(l.warehouse_id, (SELECT warehouse_id FROM consumable_requisitions WHERE id = l.ref_id)) AS resolved_warehouse_id
       FROM consumable_stock_logs l ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`
    : `SELECT l.*, COALESCE(l.warehouse_id, (SELECT warehouse_id FROM consumable_requisitions WHERE id = l.ref_id)) AS resolved_warehouse_id
       FROM consumable_stock_logs l ${where} ORDER BY created_at DESC, id DESC`;
  const logStmt = c.env.DB.prepare(logSql);
  const logBound = limit
    ? logStmt.bind(...params, limit + 1, offset)
    : params.length > 0
      ? logStmt.bind(...params)
      : logStmt;
  const res = await logBound.all<{
      id: string;
      consumable_id: string;
      consumable_name: string;
      kind: ConsumableStockLogDto['kind'];
      qty_before: number;
      qty_delta: number;
      qty_after: number;
      unit_price: number;
      ref_id: string | null;
      actor_name: string;
      resolved_warehouse_id: string | null;
      warehouse_action: ConsumableStockLogDto['warehouseAction'];
      note: string | null;
      created_at: number;
    }>();

  const rawRows = res.results || [];
  const slicedRows = limit ? rawRows.slice(0, limit) : rawRows;
  const logs: ConsumableStockLogDto[] = slicedRows.map((r) => ({
    id: r.id,
    consumableId: r.consumable_id,
    consumableName: r.consumable_name,
    kind: r.kind,
    qtyBefore: roundConsumableQty(r.qty_before),
    qtyDelta: roundConsumableQty(r.qty_delta),
    qtyAfter: roundConsumableQty(r.qty_after),
    unitPrice: roundConsumableMoney(r.unit_price),
    refId: r.ref_id,
    actorName: r.actor_name,
    warehouseId: r.resolved_warehouse_id,
    warehouseAction: r.warehouse_action,
    note: r.note || '',
    createdAt: r.created_at,
  }));
  return c.json({ logs, hasMore: limit ? rawRows.length > limit : false });
});

consumableRoutes.get('/requisitions', requireAuth, async (c) => {
  const user = c.get('user');
  let actorId: string | null = null;
  let warehouseId = c.req.query('warehouseId') || 'all';
  const consumableId = c.req.query('consumableId') || 'all';
  const from = c.req.query('from');
  const to = c.req.query('to');
  const status = c.req.query('status');
  const rawReqLimitParam = c.req.query('limit');
  const wantAllReqs = c.req.query('all') === '1' || rawReqLimitParam === 'all' || !rawReqLimitParam;
  const parsedReqLimit = rawReqLimitParam && rawReqLimitParam !== 'all' ? Number(rawReqLimitParam) : NaN;
  const limit = wantAllReqs
    ? null
    : Math.max(Number.isFinite(parsedReqLimit) && parsedReqLimit > 0 ? Math.trunc(parsedReqLimit) : 200, 1);
  const offset = Math.max(0, Math.trunc(Number(c.req.query('offset'))) || 0);

  if (user.role === 'driver' || user.role === 'staff') {
    actorId = user.id;
  } else {
    const scopedWh = getScopedWarehouseId(user);
    if (scopedWh) {
      if (warehouseId !== 'all' && warehouseId !== scopedWh) {
        return c.json({ error: 'ไม่มีสิทธิ์ดูประวัติการเบิกของคลังอื่น' }, 403);
      }
      warehouseId = scopedWh;
    }
  }

  const isMgrOrAdmin = user.role === 'manager' || user.role === 'admin';
  if (isMgrOrAdmin) {
    const qActorId = c.req.query('actorId');
    if (qActorId && qActorId !== 'all') actorId = qActorId;
  }
  const search = c.req.query('search')?.trim().slice(0, 150) || '';
  const { fromMs, toMs } = parseDateRange(from, to);

  const buildSummaryAggPromise = async () => {
    if (!isMgrOrAdmin) return null;
    const conds: string[] = [status === 'cancelled' ? '1 = 0' : "r.status = 'completed'"];
    const params: (string | number)[] = [];
    if (warehouseId && warehouseId !== 'all') {
      conds.push('r.warehouse_id = ?');
      params.push(warehouseId);
    }
    if (fromMs !== null) {
      conds.push('r.created_at >= ?');
      params.push(fromMs);
    }
    if (toMs !== null) {
      conds.push('r.created_at <= ?');
      params.push(toMs);
    }
    if (consumableId && consumableId !== 'all') {
      conds.push('i.consumable_id = ?');
      params.push(consumableId);
    }
    if (actorId) {
      conds.push('r.actor_id = ?');
      params.push(actorId);
    }
    if (search) {
      conds.push(
        '(instr(lower(r.id), lower(?)) > 0 OR instr(lower(i.consumable_name), lower(?)) > 0 OR instr(lower(i.consumable_code), lower(?)) > 0)',
      );
      params.push(search, search, search);
    }
    return c.env.DB.prepare(
      `SELECT COUNT(DISTINCT r.id) AS req_cnt,
              COALESCE(SUM(CASE WHEN i.base_qty > 0 THEN i.base_qty ELSE i.qty END), 0) AS used_qty,
              COALESCE(SUM(i.line_total), 0) AS used_amt
       FROM consumable_requisition_items i
       JOIN consumable_requisitions r ON r.id = i.requisition_id
       WHERE ${conds.join(' AND ')}`,
    )
      .bind(...params)
      .first<{ req_cnt: number; used_qty: number; used_amt: number }>();
  };

  const [requisitions, allCons, aggRow] = await Promise.all([
    queryRequisitionsList(c.env.DB, {
      actorId,
      warehouseId,
      consumableId,
      from,
      to,
      status,
      search,
      limit: limit ? limit + 1 : undefined,
      offset: limit ? offset : 0,
    }),
    isMgrOrAdmin
      ? c.env.DB.prepare('SELECT * FROM consumables WHERE is_active = 1').all<ConsumableRow>()
      : Promise.resolve({ results: [] as ConsumableRow[] }),
    buildSummaryAggPromise(),
  ]);

  let summary = null;
  if (isMgrOrAdmin) {
    const activeItems = allCons.results || [];
    let totalStockValue = 0;
    let lowStockCount = 0;
    const countLowStock = (qty: number, item: ConsumableRow) => {
      const min = Number(item.min_stock ?? 0);
      if (qty > 0 && min > 0 && qty <= min) lowStockCount++;
    };
    if (warehouseId && warehouseId !== 'all') {
      const wsRes = await c.env.DB.prepare(
        'SELECT consumable_id, qty FROM consumable_warehouse_stocks WHERE warehouse_id = ?',
      )
        .bind(warehouseId)
        .all<{ consumable_id: string; qty: number }>();
      const wsMap = new Map((wsRes.results || []).map((r) => [r.consumable_id, roundConsumableQty(r.qty ?? 0)]));
      for (const item of activeItems) {
        const qty = wsMap.get(item.id) ?? 0;
        const unitPrice = roundConsumableMoney(item.unit_price ?? 0);
        if (qty > 0) {
          totalStockValue = roundConsumableMoney(totalStockValue + roundConsumableMoney(qty * unitPrice));
        }
        countLowStock(qty, item);
      }
    } else {
      const allWsRes = await c.env.DB.prepare(
        `SELECT ws.consumable_id, ws.qty
         FROM consumable_warehouse_stocks ws
         JOIN warehouses w ON w.id = ws.warehouse_id AND w.is_active = 1`,
      ).all<{ consumable_id: string; qty: number }>();
      const byConWh = new Map<string, number[]>();
      for (const row of allWsRes.results || []) {
        const cleanWhQty = roundConsumableQty(row.qty ?? 0);
        if (cleanWhQty <= 0) continue;
        const list = byConWh.get(row.consumable_id) ?? [];
        list.push(cleanWhQty);
        byConWh.set(row.consumable_id, list);
      }
      for (const item of activeItems) {
        const globalQty = roundConsumableQty(item.stock_qty ?? 0);
        const unitPrice = roundConsumableMoney(item.unit_price ?? 0);
        const whQtys = byConWh.get(item.id) ?? [];
        let allocated = 0;
        for (const wq of whQtys) {
          allocated = roundConsumableQty(allocated + wq);
          totalStockValue = roundConsumableMoney(totalStockValue + roundConsumableMoney(wq * unitPrice));
        }
        const unalloc = Math.max(0, roundConsumableQty(globalQty - allocated));
        if (unalloc > 0) {
          totalStockValue = roundConsumableMoney(totalStockValue + roundConsumableMoney(unalloc * unitPrice));
        }
        countLowStock(globalQty, item);
      }
    }
    summary = {
      activeItemsCount: activeItems.length,
      lowStockCount,
      totalStockValue: roundConsumableMoney(totalStockValue),
      requisitionsCount: Number(aggRow?.req_cnt ?? 0),
      totalUsedQty: roundConsumableQty(aggRow?.used_qty ?? 0),
      totalUsedAmount: roundConsumableMoney(aggRow?.used_amt ?? 0),
    };
  }

  const slicedReqs = limit ? requisitions.slice(0, limit) : requisitions;
  const visibleReqs = isMgrOrAdmin ? slicedReqs : slicedReqs.map(maskRequisitionPrices);
  return c.json({ requisitions: visibleReqs, summary, hasMore: limit ? requisitions.length > limit : false });
});

consumableRoutes.post('/requisitions', requireAuth, async (c) => {
  const user = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = createConsumableRequisitionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกข้อมูลการเบิกวัสดุสิ้นเปลืองให้ครบถ้วน' }, 400);
  }

  const { warehouseId, vehicleId, items, note, photoIds, idempotencyKey } = parsed.data;
  const isMgrOrAdmin = user.role === 'manager' || user.role === 'admin';
  if (user.role === 'staff') {
    const settings = await getSystemSettings(c.env.DB, c.env);
    const activeWh = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    if (!activeWh || warehouseId !== activeWh) {
      return c.json({ error: 'ไม่มีสิทธิ์เบิกวัสดุสิ้นเปลืองจากคลังอื่น' }, 403);
    }
  } else {
    const scopedWh = getScopedWarehouseId(user);
    if (scopedWh && warehouseId !== scopedWh) {
      return c.json({ error: 'ไม่มีสิทธิ์เบิกวัสดุสิ้นเปลืองจากคลังอื่น' }, 403);
    }
  }

  if (idempotencyKey) {
    const dupRes = await resolveDuplicateRequisition(c.env.DB, idempotencyKey, user.id, warehouseId, isMgrOrAdmin);
    if (dupRes.status === 'match') {
      return c.json({ requisition: dupRes.requisition, deduplicated: true });
    }
    if (dupRes.status === 'conflict') {
      return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
  }

  const uniqueIds = Array.from(new Set(items.map((it) => it.consumableId)));
  const idPh = uniqueIds.map(() => '?').join(',');

  const [whRow, vehRow, consRes, validPhotosRes] = await Promise.all([
    c.env.DB.prepare('SELECT id, name FROM warehouses WHERE id = ? AND is_active = 1')
      .bind(warehouseId)
      .first<{ id: string; name: string }>(),
    vehicleId
      ? c.env.DB.prepare('SELECT id, label FROM vehicles WHERE id = ? AND is_active = 1')
          .bind(vehicleId)
          .first<{ id: string; label: string }>()
      : Promise.resolve(null),
    c.env.DB.prepare(
      `SELECT c.*, COALESCE(ws.qty, 0) AS warehouse_qty FROM consumables c LEFT JOIN consumable_warehouse_stocks ws ON ws.consumable_id = c.id AND ws.warehouse_id = ? WHERE c.id IN (${idPh}) AND c.is_active = 1`,
    )
      .bind(warehouseId, ...uniqueIds)
      .all<ConsumableRow>(),
    photoIds.length > 0
      ? c.env.DB.prepare(
          `SELECT id FROM photos
           WHERE id IN (${photoIds.map(() => '?').join(',')})
             AND kind = 'pick' AND taken_by_id = ?
             AND transfer_id IS NULL AND movement_id IS NULL AND consumable_req_id IS NULL`,
        )
          .bind(...photoIds, user.id)
          .all<{ id: string }>()
      : Promise.resolve({ results: [] as { id: string }[] }),
  ]);

  if (!whRow) return c.json({ error: 'ไม่พบคลังสินค้าที่เลือก' }, 404);
  if (vehicleId && !vehRow) return c.json({ error: 'ไม่พบรถขนส่งที่เลือก' }, 404);
  if (photoIds.length > 0 && (validPhotosRes.results?.length ?? 0) !== photoIds.length) {
    return c.json({ error: 'รูปหลักฐานไม่ถูกต้องหรือถูกใช้งานแล้ว' }, 400);
  }

  const consMap = new Map((consRes.results || []).map((r) => [r.id, r]));
  if (consMap.size !== uniqueIds.length) {
    return c.json({ error: 'พบรายการวัสดุสิ้นเปลืองที่ไม่ได้เปิดใช้งานหรือไม่มีในระบบ' }, 404);
  }

  const mergedLines = new Map<string, { con: ConsumableRow; dto: ConsumableDto; qty: number; usePieceUnit: boolean }>();
  for (const it of items) {
    const con = consMap.get(it.consumableId)!;
    const piecesPerUnit = Math.max(1, Math.floor(Number(con.pieces_per_unit ?? 1) || 1));
    const pieceUnit = (con.piece_unit || 'ชิ้น').trim() || 'ชิ้น';
    const requestedUnit = (it.withdrawUnit || '').trim();
    const allowPieceUnit = piecesPerUnit > 1 && pieceUnit !== con.unit;
    if (requestedUnit && requestedUnit !== con.unit && (!allowPieceUnit || requestedUnit !== pieceUnit)) {
      return c.json({ error: `หน่วยเบิก "${requestedUnit}" ไม่ตรงกับรายการ "${con.name}"` }, 400);
    }
    const usePieceUnit = allowPieceUnit && requestedUnit === pieceUnit;
    const key = `${con.id}::${usePieceUnit ? 'piece' : 'base'}`;
    const prev = mergedLines.get(key);
    if (prev) prev.qty += it.qty;
    else mergedLines.set(key, { con, dto: mapConsumable(con), qty: it.qty, usePieceUnit });
  }

  let totalQty = 0;
  let totalAmount = 0;
  const linePlan: {
    con: ConsumableRow;
    qty: number;
    unit: string;
    baseQty: number;
    unitPrice: number;
    lineTotal: number;
  }[] = [];
  const baseQtyByCon = new Map<string, number>();

  for (const entry of mergedLines.values()) {
    const { con, dto, qty, usePieceUnit } = entry;
    const calc = computeConsumableLineCalc(dto, qty, usePieceUnit ? dto.pieceUnit : dto.unit);
    totalQty = roundConsumableQty(totalQty + calc.baseQty);
    totalAmount = roundConsumableMoney(totalAmount + calc.lineTotal);
    linePlan.push({
      con,
      qty,
      unit: calc.unit,
      baseQty: calc.baseQty,
      unitPrice: calc.unitPrice,
      lineTotal: calc.lineTotal,
    });
    baseQtyByCon.set(con.id, roundConsumableQty((baseQtyByCon.get(con.id) ?? 0) + calc.baseQty));
  }

  const stockPlan: { con: ConsumableRow; deductBase: number; tol: number }[] = [];
  for (const [conId, deductBase] of baseQtyByCon.entries()) {
    const con = consMap.get(conId)!;
    const qtyBefore = roundConsumableQty(con.warehouse_qty ?? 0);
    const tol = getConsumableStockTolerance(con.pieces_per_unit);
    if (qtyBefore <= 0 || qtyBefore + tol < deductBase) {
      return c.json(
        { error: `สต็อก "${con.name}" คงเหลือ ${qtyBefore} ${con.unit} ไม่พอเบิก (ต้องการ ${deductBase} ${con.unit})` },
        409,
      );
    }
    stockPlan.push({ con, deductBase, tol });
  }

  const reqId = await nextConsumableReqId(c.env.DB);
  const now = Date.now();
  const enforcedItems = stockPlan;
  const stmts: D1PreparedStatement[] = [];

  const allActiveGuardSql = `AND (SELECT COUNT(*) FROM consumables WHERE id IN (${uniqueIds.map(() => '?').join(',')}) AND is_active = 1) = ?`;
  const allActiveGuardBinds = [...uniqueIds, uniqueIds.length];
  const vehGuardSql = vehRow ? 'AND EXISTS (SELECT 1 FROM vehicles WHERE id = ? AND is_active = 1)' : '';
  const vehGuardBinds = vehRow ? [vehRow.id] : [];
  const enforceGuardSql =
    enforcedItems.length > 0
      ? `AND (SELECT COUNT(*) FROM json_each(?) j JOIN consumables c ON c.id = json_extract(j.value, '$.id') JOIN consumable_warehouse_stocks ws ON ws.consumable_id = c.id AND ws.warehouse_id = ? WHERE c.is_active = 1 AND ws.qty > 0 AND ws.qty + json_extract(j.value, '$.tol') >= json_extract(j.value, '$.qty')) = ?`
      : '';
  const enforceGuardBinds =
    enforcedItems.length > 0
      ? [
          JSON.stringify(enforcedItems.map((x) => ({ id: x.con.id, qty: x.deductBase, tol: x.tol }))),
          warehouseId,
          enforcedItems.length,
        ]
      : [];
  const photoGuardSql =
    photoIds.length > 0
      ? `AND (SELECT COUNT(*) FROM photos WHERE id IN (${photoIds.map(() => '?').join(',')}) AND kind = 'pick' AND taken_by_id = ? AND transfer_id IS NULL AND movement_id IS NULL AND consumable_req_id IS NULL) = ?`
      : '';
  const photoGuardBinds = photoIds.length > 0 ? [...photoIds, user.id, photoIds.length] : [];

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO consumable_requisitions
       (id, warehouse_id, vehicle_id, vehicle_label, actor_id, actor_name, actor_role, total_qty, total_amount, note, status, idempotency_key, created_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?
       WHERE EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)
         ${allActiveGuardSql} ${vehGuardSql} ${enforceGuardSql} ${photoGuardSql}`,
    ).bind(
      reqId,
      whRow.id,
      vehRow?.id ?? null,
      vehRow?.label ?? '',
      user.id,
      user.name,
      user.role,
      totalQty,
      totalAmount,
      note || '',
      idempotencyKey || null,
      now,
      whRow.id,
      ...allActiveGuardBinds,
      ...vehGuardBinds,
      ...enforceGuardBinds,
      ...photoGuardBinds,
    ),
  );

  for (const x of linePlan) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO consumable_requisition_items
         (id, requisition_id, consumable_id, consumable_code, consumable_name, unit, qty, base_qty, unit_price, line_total)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ?)`,
      ).bind(
        `CRI-${crypto.randomUUID().slice(0, 10)}`,
        reqId,
        x.con.id,
        x.con.code,
        x.con.name,
        x.unit,
        x.qty,
        x.baseQty,
        x.unitPrice,
        x.lineTotal,
        reqId,
      ),
    );
  }

  for (const sp of stockPlan) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO consumable_stock_logs
         (id, consumable_id, consumable_name, kind, qty_before, qty_delta, qty_after, unit_price, ref_id, actor_id, actor_name, note, created_at, warehouse_id, warehouse_action)
         SELECT ?, c.id, c.name, 'requisition', ROUND(ws.qty, 4),
                -ROUND(CASE WHEN ROUND(ws.qty - ?, 4) <= ? THEN ws.qty ELSE ? END, 4),
                ROUND(CASE WHEN ROUND(ws.qty - ?, 4) <= ? THEN 0 ELSE ws.qty - ? END, 4),
                ROUND(c.unit_price, 2), ?, ?, ?, ?, ?, ?, 'requisition'
         FROM consumables c JOIN consumable_warehouse_stocks ws ON ws.consumable_id = c.id AND ws.warehouse_id = ?
         WHERE c.id = ? AND EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ?)`,
      ).bind(
        `CSL-${crypto.randomUUID().slice(0, 10)}`,
        sp.deductBase,
        sp.tol,
        sp.deductBase,
        sp.deductBase,
        sp.tol,
        sp.deductBase,
        reqId,
        user.id,
        user.name,
        `${whRow.name}${vehRow ? ` (${vehRow.label})` : ''}${note ? ` – ${note}` : ''}`,
        now,
        warehouseId,
        warehouseId,
        sp.con.id,
        reqId,
      ),
    );
    stmts.push(
      c.env.DB.prepare(
        `UPDATE consumable_warehouse_stocks
         SET qty = MAX(0, ROUND(qty + COALESCE((
           SELECT qty_delta FROM consumable_stock_logs WHERE ref_id = ? AND consumable_id = ? AND warehouse_id = ? AND kind = 'requisition'
         ), 0), 4)), version = version + 1
         WHERE warehouse_id = ? AND consumable_id = ? AND EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ?)`,
      ).bind(reqId, sp.con.id, warehouseId, warehouseId, sp.con.id, reqId),
      c.env.DB.prepare(
        `UPDATE consumables SET stock_qty = ROUND(stock_qty + COALESCE((
           SELECT qty_delta FROM consumable_stock_logs WHERE ref_id = ? AND consumable_id = ? AND kind = 'requisition'
         ), 0), 4), updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ?)`,
      ).bind(reqId, sp.con.id, now, sp.con.id, reqId),
    );
  }

  if (photoIds.length > 0) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE photos SET consumable_req_id = ?
         WHERE id IN (${photoIds.map(() => '?').join(',')})
           AND consumable_req_id IS NULL
           AND transfer_id IS NULL
           AND movement_id IS NULL
           AND taken_by_id = ?
           AND EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ?)`,
      ).bind(reqId, ...photoIds, user.id, reqId),
    );
  }

  const itemSummary = linePlan.map((x) => `${x.con.name} x${x.qty} ${x.unit}`).join(', ');
  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       SELECT ?, ?, ?, ?, ?, 'เบิกวัสดุสิ้นเปลือง', ?
       WHERE EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      `${reqId} · ${whRow.name}${vehRow ? ` (${vehRow.label})` : ''}: ${itemSummary} · รวม ${totalAmount.toFixed(2)} บ.`,
      reqId,
    ),
  );

  let batchRes: D1Result[];
  try {
    batchRes = await c.env.DB.batch(stmts);
  } catch (err) {
    if (idempotencyKey && err instanceof Error && err.message.includes('UNIQUE')) {
      const dupRes = await resolveDuplicateRequisition(c.env.DB, idempotencyKey, user.id, warehouseId, isMgrOrAdmin);
      if (dupRes.status === 'match') return c.json({ requisition: dupRes.requisition, deduplicated: true });
      if (dupRes.status === 'conflict') return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
    throw err;
  }

  if ((batchRes[0].meta?.changes ?? 0) !== 1) {
    if (idempotencyKey) {
      const dupRes = await resolveDuplicateRequisition(c.env.DB, idempotencyKey, user.id, warehouseId, isMgrOrAdmin);
      if (dupRes.status === 'match') return c.json({ requisition: dupRes.requisition, deduplicated: true });
      if (dupRes.status === 'conflict') return c.json({ error: 'รหัสคำขอซ้ำกับรายการอื่น' }, 409);
    }
    return c.json({ error: 'สต็อกวัสดุสิ้นเปลืองไม่พอ หรือข้อมูล/รูปหลักฐานเปลี่ยนแปลงระหว่างทำรายการ' }, 409);
  }

  const saved = await c.env.DB.prepare('SELECT * FROM consumable_requisitions WHERE id = ?')
    .bind(reqId)
    .first<ConsumableRequisitionRow>();
  const [requisition] = saved ? await hydrateRequisitions(c.env.DB, [saved]) : [null];
  return c.json(
    { requisition: requisition ? maskForRole(requisition, isMgrOrAdmin) : requisition },
    201,
  );
});

async function planRequisitionStockRestoration(
  db: D1Database,
  requisitionId: string,
): Promise<{
  totalRestoredQty: number;
  restorePlan: { conId: string; restoreQty: number; fallbackName: string; fallbackPrice: number }[];
}> {
  const [itemsRes, deductedLogsRes] = await Promise.all([
    db
      .prepare('SELECT * FROM consumable_requisition_items WHERE requisition_id = ?')
      .bind(requisitionId)
      .all<{
        consumable_id: string;
        consumable_name: string;
        qty: number;
        base_qty: number | null;
        unit_price: number;
      }>(),
    db
      .prepare("SELECT consumable_id, qty_delta FROM consumable_stock_logs WHERE ref_id = ? AND kind = 'requisition'")
      .bind(requisitionId)
      .all<{ consumable_id: string; qty_delta: number }>(),
  ]);

  const items = itemsRes.results || [];
  const deductedMap = new Map<string, number>();
  for (const lg of deductedLogsRes.results || []) {
    deductedMap.set(lg.consumable_id, (deductedMap.get(lg.consumable_id) ?? 0) + Math.abs(Number(lg.qty_delta ?? 0)));
  }

  const uniqueConIds = Array.from(new Set(items.map((it) => it.consumable_id)));
  const currentStockMap = new Map<string, { stockQty: number; name: string; unitPrice: number }>();
  if (uniqueConIds.length > 0) {
    const curRes = await db
      .prepare(`SELECT id, name, unit_price, stock_qty FROM consumables WHERE id IN (${uniqueConIds.map(() => '?').join(',')})`)
      .bind(...uniqueConIds)
      .all<{ id: string; name: string; unit_price: number; stock_qty: number | null }>();
    for (const row of curRes.results || []) {
      currentStockMap.set(row.id, {
        stockQty: roundConsumableQty(row.stock_qty ?? 0),
        name: row.name,
        unitPrice: roundConsumableMoney(row.unit_price),
      });
    }
  }

  const fallbackBaseByCon = new Map<string, { qty: number; name: string; unitPrice: number }>();
  for (const it of items) {
    const bq = roundConsumableQty(it.base_qty && it.base_qty > 0 ? it.base_qty : it.qty);
    const prev = fallbackBaseByCon.get(it.consumable_id);
    if (prev) prev.qty = roundConsumableQty(prev.qty + bq);
    else fallbackBaseByCon.set(it.consumable_id, { qty: bq, name: it.consumable_name, unitPrice: roundConsumableMoney(it.unit_price) });
  }

  let totalRestoredQty = 0;
  const restorePlan: { conId: string; restoreQty: number; fallbackName: string; fallbackPrice: number }[] = [];

  for (const conId of uniqueConIds) {
    const fb = fallbackBaseByCon.get(conId)!;
    const cur = currentStockMap.get(conId);
    const loggedDeducted = deductedMap.get(conId);
    const restoreQty =
      loggedDeducted !== undefined ? roundConsumableQty(Math.min(fb.qty, Math.max(0, loggedDeducted))) : 0;
    totalRestoredQty = roundConsumableQty(totalRestoredQty + restoreQty);
    if (restoreQty > 0) {
      restorePlan.push({
        conId,
        restoreQty,
        fallbackName: cur?.name || fb.name,
        fallbackPrice: cur?.unitPrice ?? fb.unitPrice,
      });
    }
  }

  return { totalRestoredQty, restorePlan };
}

consumableRoutes.post('/requisitions/:id/cancel', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = cancelConsumableRequisitionSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณาระบุเหตุผลในการยกเลิก' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM consumable_requisitions WHERE id = ?')
    .bind(id)
    .first<ConsumableRequisitionRow>();
  if (!existing) return c.json({ error: 'ไม่พบใบเบิกวัสดุสิ้นเปลือง' }, 404);

  const scopedWh = getScopedWarehouseId(user);
  if (scopedWh && existing.warehouse_id !== scopedWh) {
    return c.json({ error: 'ไม่มีสิทธิ์ยกเลิกใบเบิกของคลังอื่น' }, 403);
  }
  if (existing.status === 'cancelled') {
    return c.json({ error: 'ใบเบิกนี้ถูกยกเลิกไปแล้ว' }, 409);
  }

  const { totalRestoredQty, restorePlan } = await planRequisitionStockRestoration(c.env.DB, id);
  const now = Date.now();
  const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;

  const stmts: D1PreparedStatement[] = [
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       SELECT ?, ?, ?, ?, ?, 'ยกเลิกใบเบิกวัสดุสิ้นเปลือง', ?
       WHERE EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ? AND status = 'completed')
         AND (EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)
           OR NOT EXISTS (
             SELECT 1 FROM consumable_stock_logs
             WHERE ref_id = ? AND warehouse_id = ? AND kind = 'requisition' AND qty_delta < 0
           ))`,
    ).bind(
      auId,
      now,
      user.id,
      user.name,
      user.role,
      `${id} (คืนสต็อก ${totalRestoredQty} หน่วย · มูลค่า ${roundConsumableMoney(existing.total_amount).toFixed(2)} บ.) เหตุผล: ${parsed.data.reason}`,
      id,
      existing.warehouse_id,
      id,
      existing.warehouse_id,
    ),
    c.env.DB.prepare(
      `UPDATE consumable_requisitions
       SET status = 'cancelled', cancel_reason = ?, cancelled_by_name = ?, cancelled_at = ?
       WHERE id = ? AND status = 'completed' AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
    ).bind(parsed.data.reason, user.name, now, id, auId),
  ];

  for (const rp of restorePlan) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO consumable_stock_logs
         (id, consumable_id, consumable_name, kind, qty_before, qty_delta, qty_after, unit_price, ref_id, actor_id, actor_name, note, created_at, warehouse_id, warehouse_action)
         SELECT ?, c.id, c.name, 'cancel', ROUND(ws.qty, 4), ?, ROUND(ws.qty + ?, 4),
                ROUND(c.unit_price, 2), ?, ?, ?, ?, ?, ?, 'cancel'
         FROM consumables c
         JOIN consumable_warehouse_stocks ws ON ws.consumable_id = c.id AND ws.warehouse_id = ?
         WHERE c.id = ?
           AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)
           AND EXISTS (SELECT 1 FROM consumable_stock_logs rl WHERE rl.ref_id = ? AND rl.consumable_id = c.id AND rl.kind = 'requisition' AND rl.warehouse_id = ?)`,
      ).bind(
        `CSL-${crypto.randomUUID().slice(0, 10)}`,
        rp.restoreQty,
        rp.restoreQty,
        id,
        user.id,
        user.name,
        `ยกเลิกใบเบิก ${id}: ${parsed.data.reason}`,
        now,
        existing.warehouse_id,
        existing.warehouse_id,
        rp.conId,
        auId,
        id,
        existing.warehouse_id,
      ),
    );
    stmts.push(
      c.env.DB.prepare(
        `UPDATE consumable_warehouse_stocks SET qty = ROUND(qty + ?, 4), version = version + 1
         WHERE warehouse_id = ? AND consumable_id = ?
           AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)
           AND EXISTS (SELECT 1 FROM consumable_stock_logs WHERE ref_id = ? AND consumable_id = ? AND kind = 'requisition' AND warehouse_id = ?)`,
      ).bind(rp.restoreQty, existing.warehouse_id, rp.conId, auId, id, rp.conId, existing.warehouse_id),
    );
    stmts.push(
      c.env.DB.prepare(
        `UPDATE consumables SET stock_qty = ROUND(stock_qty + ?, 4), updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(rp.restoreQty, now, rp.conId, auId),
    );
  }

  const res = await c.env.DB.batch(stmts);
  if ((res[0].meta?.changes ?? 0) !== 1 || (res[1].meta?.changes ?? 0) !== 1) {
    return c.json(
      { error: 'ไม่สามารถยกเลิกใบเบิกได้ คลังอาจถูกปิดใช้งานหรือข้อมูลเปลี่ยนแปลง กรุณารีเฟรชแล้วตรวจสอบสถานะคลัง' },
      409,
    );
  }

  const updated = await c.env.DB.prepare('SELECT * FROM consumable_requisitions WHERE id = ?')
    .bind(id)
    .first<ConsumableRequisitionRow>();
  const [requisition] = updated ? await hydrateRequisitions(c.env.DB, [updated]) : [null];
  return c.json({ requisition });
});

consumableRoutes.get('/warehouse-usage', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const branchScope = getScopedWarehouseId(c.get('user'));
  const qWh = c.req.query('warehouseId');
  if (branchScope && qWh && qWh !== 'all' && qWh !== branchScope) {
    return c.json({ error: 'ไม่มีสิทธิ์ดูรายงานการใช้วัสดุของคลังอื่น' }, 403);
  }
  const scope = branchScope || qWh;
  const groupBy = c.req.query('groupBy');
  const item = c.req.query('consumableId');
  const actorId = c.req.query('actorId');
  const status = c.req.query('status') || 'all';
  const search = c.req.query('search')?.trim().slice(0, 150) || '';
  const { fromMs, toMs } = parseDateRange(c.req.query('from'), c.req.query('to'));

  const where: string[] = [];
  const binds: (string | number)[] = [];
  if (scope && scope !== 'all') {
    where.push('warehouse_id = ?');
    binds.push(scope);
  }
  if (item && item !== 'all') {
    where.push('consumable_id = ?');
    binds.push(item);
  }
  if (actorId && actorId !== 'all') {
    where.push('actor_id = ?');
    binds.push(actorId);
  }
  if (fromMs !== null) {
    where.push('at >= ?');
    binds.push(fromMs);
  }
  if (toMs !== null) {
    where.push('at <= ?');
    binds.push(toMs);
  }
  if (search) {
    where.push(
      "(instr(lower(material), lower(?)) > 0 OR instr(lower(code), lower(?)) > 0 OR instr(lower(COALESCE(ref_id, '')), lower(?)) > 0)",
    );
    binds.push(search, search, search);
  }

  const month = "strftime('%Y-%m', f.at / 1000, 'unixepoch', '+7 hours')";
  const groupKey =
    groupBy === 'month'
      ? month
      : groupBy === 'item'
        ? 'f.consumable_id'
        : groupBy === 'actor'
          ? "COALESCE(f.actor_id, '')"
          : "COALESCE(f.warehouse_id, '')";
  const label =
    groupBy === 'month'
      ? month
      : groupBy === 'item'
        ? 'COALESCE(c.name, MAX(f.material))'
        : groupBy === 'actor'
          ? "COALESCE(u.name, MAX(f.actor_name), 'ไม่ระบุผู้เบิก')"
          : "COALESCE(w.name, 'สต๊อกกลาง (รอจัดเข้าคลัง)')";

  const hasWhScope = Boolean(scope && scope !== 'all');
  const actorBinds = hasWhScope ? [scope, scope] : [];

  const [result, actorRes] = await Promise.all([
    c.env.DB.prepare(
      `WITH movements AS (
        SELECT r.warehouse_id, r.actor_id, r.actor_name, i.consumable_id, i.consumable_name AS material,
               i.consumable_code AS code, r.id AS ref_id, r.created_at AS at,
               CASE WHEN i.base_qty > 0 THEN i.base_qty ELSE i.qty END AS used, i.line_total AS amount,
               0 AS received, 0 AS adjusted
        FROM consumable_requisition_items i JOIN consumable_requisitions r ON r.id = i.requisition_id
        WHERE ${status === 'cancelled' ? '1 = 0' : "r.status = 'completed'"}
        UNION ALL
        SELECT l.warehouse_id, l.actor_id, l.actor_name, l.consumable_id, l.consumable_name,
               COALESCE(cm.code, ''), l.ref_id, l.created_at, 0, 0,
               CASE WHEN l.kind = 'in' THEN l.qty_delta ELSE 0 END,
               CASE WHEN l.kind = 'adjust' AND COALESCE(l.warehouse_action, '') != 'allocate' THEN l.qty_delta ELSE 0 END
        FROM consumable_stock_logs l
        LEFT JOIN consumables cm ON cm.id = l.consumable_id
        WHERE l.kind IN ('in', 'adjust')
      ), filtered AS (SELECT * FROM movements ${where.length ? 'WHERE ' + where.join(' AND ') : ''})
      SELECT ${groupKey} AS "groupKey", ${label} AS label, ROUND(SUM(used), 4) AS used, ROUND(SUM(amount), 2) AS amount,
        ROUND(SUM(received), 4) AS received, ROUND(SUM(adjusted), 4) AS adjusted
      FROM filtered f LEFT JOIN warehouses w ON w.id = f.warehouse_id
      LEFT JOIN consumables c ON c.id = f.consumable_id
      LEFT JOIN users u ON u.id = f.actor_id
      GROUP BY 1 ORDER BY label, "groupKey"`,
    )
      .bind(...binds)
      .all(),
    c.env.DB.prepare(
      `SELECT a.id, COALESCE(u.name, MAX(a.actor_name)) AS name
       FROM (
         SELECT r.actor_id AS id, MAX(r.actor_name) AS actor_name
         FROM consumable_requisitions r
         WHERE r.status = 'completed' ${hasWhScope ? 'AND r.warehouse_id = ?' : ''}
         GROUP BY r.actor_id
         UNION ALL
         SELECT l.actor_id AS id, MAX(l.actor_name) AS actor_name
         FROM consumable_stock_logs l
         WHERE l.kind IN ('in', 'adjust') ${hasWhScope ? 'AND l.warehouse_id = ?' : ''}
         GROUP BY l.actor_id
       ) a
       LEFT JOIN users u ON u.id = a.id
       WHERE a.id IS NOT NULL AND a.id != ''
       GROUP BY a.id
       ORDER BY name, a.id`,
    )
      .bind(...actorBinds)
      .all<{ id: string; name: string }>(),
  ]);
  return c.json({ rows: result.results, actors: actorRes.results || [] });
});

consumableRoutes.get('/report', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const scopedWh = getScopedWarehouseId(user);
  let warehouseId = c.req.query('warehouseId') || 'all';
  if (scopedWh) {
    if (warehouseId !== 'all' && warehouseId !== scopedWh) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูรายงานวัสดุสิ้นเปลืองของคลังอื่น' }, 403);
    }
    warehouseId = scopedWh;
  }
  const consumableId = c.req.query('consumableId') || 'all';
  const rawActorId = c.req.query('actorId');
  const actorId = rawActorId && rawActorId !== 'all' ? rawActorId : undefined;
  const statusParam = c.req.query('status');
  const status = statusParam === 'completed' || statusParam === 'cancelled' ? statusParam : undefined;
  const from = c.req.query('from');
  const to = c.req.query('to');
  const isBw = c.req.query('bw') === '1';

  const { fromMs, toMs } = parseDateRange(from, to);
  const aggConds: string[] = ["r.status = 'completed'"];
  const aggParams: (string | number)[] = [];
  if (warehouseId && warehouseId !== 'all') {
    aggConds.push('r.warehouse_id = ?');
    aggParams.push(warehouseId);
  }
  if (actorId) {
    aggConds.push('r.actor_id = ?');
    aggParams.push(actorId);
  }
  if (fromMs !== null) {
    aggConds.push('r.created_at >= ?');
    aggParams.push(fromMs);
  }
  if (toMs !== null) {
    aggConds.push('r.created_at <= ?');
    aggParams.push(toMs);
  }
  if (consumableId && consumableId !== 'all') {
    aggConds.push('i.consumable_id = ?');
    aggParams.push(consumableId);
  }

  const [consRes, reqs, whMap, usedAggRes, branchStocksRes, actorRow] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM consumables ORDER BY is_active DESC, sort_order ASC, created_at ASC').all<ConsumableRow>(),
    queryRequisitionsList(c.env.DB, { actorId, warehouseId, consumableId, from, to, status }),
    getWarehouseMap(c.env.DB),
    c.env.DB.prepare(
      `SELECT i.consumable_id,
              COALESCE(SUM(CASE WHEN i.base_qty > 0 THEN i.base_qty ELSE i.qty END), 0) AS used_qty,
              COALESCE(SUM(i.line_total), 0) AS used_amt
       FROM consumable_requisition_items i
       JOIN consumable_requisitions r ON r.id = i.requisition_id
       WHERE ${aggConds.join(' AND ')}
       GROUP BY i.consumable_id`,
    )
      .bind(...aggParams)
      .all<{ consumable_id: string; used_qty: number; used_amt: number }>(),
    warehouseId && warehouseId !== 'all'
      ? c.env.DB.prepare('SELECT consumable_id, qty FROM consumable_warehouse_stocks WHERE warehouse_id = ?')
          .bind(warehouseId)
          .all<{ consumable_id: string; qty: number }>()
      : Promise.resolve({ results: [] as { consumable_id: string; qty: number }[] }),
    actorId
      ? c.env.DB.prepare('SELECT name FROM users WHERE id = ?').bind(actorId).first<{ name: string }>()
      : Promise.resolve(null),
  ]);

  const branchQtyMap =
    warehouseId && warehouseId !== 'all'
      ? new Map((branchStocksRes.results || []).map((r) => [r.consumable_id, roundConsumableQty(r.qty ?? 0)]))
      : null;
  const allItems = (consRes.results || []).map((row) => {
    const mapped = mapConsumable(row);
    return branchQtyMap ? { ...mapped, stockQty: branchQtyMap.get(mapped.id) ?? 0 } : mapped;
  });
  const usedByCon = new Map(
    (usedAggRes.results || []).map((u) => [
      u.consumable_id,
      { qty: roundConsumableQty(u.used_qty ?? 0), amount: roundConsumableMoney(u.used_amt) },
    ]),
  );

  const scopeWhLabel = warehouseId === 'all' ? 'ทุกคลังสินค้า' : whMap.get(warehouseId) || warehouseId;
  const scopeActorPart = actorId ? ` · ผู้เบิก: ${actorRow?.name || reqs[0]?.actorName || actorId}` : '';
  const datePart = from || to ? `ช่วงวันที่ ${from || '...'} ถึง ${to || '...'}` : 'ข้อมูลทั้งหมด';
  const dateThai = new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Bangkok' });
  const stamp = bangkokDateParts().date;

  const summaryRows: XlsxCell[][] = [];
  const merges: { s: { r: number; c: number }; e: { r: number; c: number } }[] = [];
  const rowHeights: Record<number, number> = { 0: 34, 1: 24, 2: 24, 3: 10, 4: 28 };
  const span10 = (val: string, style: XlsxCell['style']) => {
    const r = summaryRows.length;
    summaryRows.push(Array.from({ length: 10 }, (_, i) => ({ value: i === 0 ? val : '', style })));
    merges.push({ s: { r, c: 0 }, e: { r, c: 9 } });
  };
  const blank10 = () => summaryRows.push(Array.from({ length: 10 }, () => ({ value: '', style: 'signature' })));

  span10('A&C Foods Supply · รายงานสรุปวัสดุสิ้นเปลืองและต้นทุน', 'titleBlue');
  span10(`ขอบเขต: ${scopeWhLabel}${scopeActorPart} · ${datePart}`, 'subtitleBar');
  span10(
    `เลขที่เอกสาร: DOC-CON-${stamp.replace(/-/g, '')} · วันที่ออกรายงาน: ${dateThai} · ผู้จัดทำ: ${user.name}`,
    'dateOrange',
  );
  blank10();

  summaryRows.push([
    { value: 'รหัส', style: 'headerBlue' },
    { value: 'รายการวัสดุสิ้นเปลือง', style: 'headerBlue' },
    { value: 'ราคา/หน่วย (บาท)', style: 'headerBlue' },
    { value: 'หน่วย', style: 'headerBlue' },
    { value: 'จำนวนชิ้น', style: 'headerBlue' },
    { value: 'ต้นทุนเฉลี่ย/ชิ้น', style: 'headerBlue' },
    { value: 'สต็อกคงเหลือ', style: 'headerBlue' },
    { value: 'มูลค่าสต็อก (บาท)', style: 'headerBlue' },
    { value: 'ยอดเบิกในช่วง', style: 'headerBlue' },
    { value: 'มูลค่าเบิก (บาท)', style: 'headerBlue' },
  ]);

  const baseVisibleItems = (
    consumableId && consumableId !== 'all' ? allItems.filter((x) => x.id === consumableId) : allItems
  ).filter((it) => it.isActive || (usedByCon.get(it.id)?.qty ?? 0) > 0);
  const firstDataRow = summaryRows.length + 1;
  let sumStockVal = 0;
  let sumRemainQty = 0;
  let sumUsedQty = 0;
  let sumUsedAmt = 0;

  baseVisibleItems.forEach((it, idx) => {
    const rNum = firstDataRow + idx;
    const u = usedByCon.get(it.id) || { qty: 0, amount: 0 };
    const activeStockQty = it.isActive ? it.stockQty : 0;
    const stVal = roundConsumableMoney(activeStockQty * it.unitPrice);
    sumRemainQty = roundConsumableQty(sumRemainQty + activeStockQty);
    sumStockVal = roundConsumableMoney(sumStockVal + stVal);
    sumUsedQty = roundConsumableQty(sumUsedQty + u.qty);
    sumUsedAmt = roundConsumableMoney(sumUsedAmt + u.amount);
    summaryRows.push([
      { value: it.code, style: 'center' },
      { value: `${it.name}${it.isActive ? '' : ' (ปิดใช้งาน)'}`, style: 'bold' },
      { value: it.unitPrice, style: 'currencyRight' },
      { value: it.unit, style: 'center' },
      { value: it.piecesPerUnit, style: 'numCenter' },
      { value: it.avgCostPerPiece, formula: `IF(E${rNum}>0,C${rNum}/E${rNum},C${rNum})`, style: 'unitCostRight' },
      { value: activeStockQty, style: 'qtyDecCenter' },
      { value: stVal, formula: `C${rNum}*G${rNum}`, style: 'currencyRight' },
      { value: u.qty, style: 'qtyDecCenter' },
      { value: u.amount, style: 'currencyRight' },
    ]);
  });

  const lastDataRow = firstDataRow + Math.max(0, baseVisibleItems.length - 1);
  rowHeights[summaryRows.length] = 28;
  summaryRows.push([
    { value: 'รวมทั้งหมด', style: 'totalGreen' },
    { value: `${baseVisibleItems.length} รายการ`, style: 'totalGreen' },
    { value: '', style: 'totalGreen' },
    { value: '', style: 'totalGreen' },
    { value: '', style: 'totalGreen' },
    { value: '', style: 'totalGreen' },
    {
      value: sumRemainQty,
      formula: baseVisibleItems.length ? `SUM(G${firstDataRow}:G${lastDataRow})` : undefined,
      style: 'totalGreenQtyDec',
    },
    {
      value: sumStockVal,
      formula: baseVisibleItems.length ? `SUM(H${firstDataRow}:H${lastDataRow})` : undefined,
      style: 'totalGreenCur',
    },
    {
      value: roundConsumableQty(sumUsedQty),
      formula: baseVisibleItems.length ? `SUM(I${firstDataRow}:I${lastDataRow})` : undefined,
      style: 'totalGreenQtyDec',
    },
    {
      value: sumUsedAmt,
      formula: baseVisibleItems.length ? `SUM(J${firstDataRow}:J${lastDataRow})` : undefined,
      style: 'totalGreenCur',
    },
  ]);

  blank10();
  blank10();
  const sigTitleRow = summaryRows.length;
  rowHeights[sigTitleRow] = 24;
  summaryRows.push([
    { value: 'ผู้จัดทำรายงาน', style: 'signatureBold' },
    { value: '', style: 'signatureBold' },
    { value: '', style: 'signatureBold' },
    { value: 'ผู้ตรวจสอบ', style: 'signatureBold' },
    { value: '', style: 'signatureBold' },
    { value: '', style: 'signatureBold' },
    { value: 'ผู้อนุมัติ (ผู้จัดการ)', style: 'signatureBold' },
    { value: '', style: 'signatureBold' },
    { value: '', style: 'signatureBold' },
    { value: '', style: 'signatureBold' },
  ]);
  merges.push(
    { s: { r: sigTitleRow, c: 0 }, e: { r: sigTitleRow, c: 2 } },
    { s: { r: sigTitleRow, c: 3 }, e: { r: sigTitleRow, c: 5 } },
    { s: { r: sigTitleRow, c: 6 }, e: { r: sigTitleRow, c: 9 } },
  );
  blank10();
  const sigLineRow = summaryRows.length;
  summaryRows.push([
    { value: 'ลงชื่อ ........................................', style: 'signature' },
    { value: '', style: 'signature' },
    { value: '', style: 'signature' },
    { value: 'ลงชื่อ ........................................', style: 'signature' },
    { value: '', style: 'signature' },
    { value: '', style: 'signature' },
    { value: 'ลงชื่อ ........................................', style: 'signature' },
    { value: '', style: 'signature' },
    { value: '', style: 'signature' },
    { value: '', style: 'signature' },
  ]);
  merges.push(
    { s: { r: sigLineRow, c: 0 }, e: { r: sigLineRow, c: 2 } },
    { s: { r: sigLineRow, c: 3 }, e: { r: sigLineRow, c: 5 } },
    { s: { r: sigLineRow, c: 6 }, e: { r: sigLineRow, c: 9 } },
  );

  const histRows: XlsxCell[][] = [
    Array.from({ length: 10 }, (_, i) => ({
      value: i === 0 ? `A&C Foods Supply · ประวัติการเบิกวัสดุสิ้นเปลือง (${scopeWhLabel})` : '',
      style: 'titleBlue',
    })),
    Array.from({ length: 10 }, (_, i) => ({
      value:
        i === 0
          ? `วันที่ออกรายงาน: ${dateThai} · ${datePart} · ทั้งหมด ${reqs.length} ใบเบิก (สำเร็จ ${reqs.filter((r) => r.status === 'completed').length} ใบ)`
          : '',
      style: 'subtitleBar',
    })),
    [
      { value: 'อัปเดตล่าสุด', style: 'headerBlue' },
      { value: 'เลขใบเบิก', style: 'headerBlue' },
      { value: 'คลังสินค้า', style: 'headerBlue' },
      { value: 'ผู้ที่เบิก / รถ', style: 'headerBlue' },
      { value: 'รายการวัสดุสิ้นเปลือง', style: 'headerBlue' },
      { value: 'จำนวนที่เบิก', style: 'headerBlue' },
      { value: 'หน่วยที่เบิก', style: 'headerBlue' },
      { value: 'ราคา/หน่วย (บาท)', style: 'headerBlue' },
      { value: 'รวมเป็นเงิน (บาท)', style: 'headerBlue' },
      { value: 'สถานะ / หมายเหตุ', style: 'headerBlue' },
    ],
  ];

  for (const r of reqs) {
    const lineItems = consumableId && consumableId !== 'all' ? r.items.filter((it) => it.consumableId === consumableId) : r.items;
    for (const it of lineItems) {
      histRows.push([
        { value: formatThaiDateTime(r.createdAt), style: 'center' },
        { value: r.id, style: 'center' },
        { value: r.warehouseName },
        { value: `${r.actorName}${r.vehicleLabel ? ` (${r.vehicleLabel})` : ''}` },
        { value: `${it.consumableName} (${it.consumableCode})`, style: 'bold' },
        { value: it.qty, style: 'qtyDecCenter' },
        { value: it.unit, style: 'center' },
        { value: it.unitPrice, style: 'unitCostRight' },
        { value: it.lineTotal, style: 'currencyRight' },
        { value: r.status === 'cancelled' ? `ยกเลิก: ${r.cancelReason}` : r.note || '' },
      ]);
    }
  }

  const sheets: XlsxSheetInput[] = [
    {
      name: 'สรุปวัสดุสิ้นเปลือง',
      colWidths: [11, 26, 13, 9, 10, 14, 12, 15, 12, 15],
      rowHeights,
      rows: summaryRows,
      merges,
      pageSetup: { orientation: 'landscape', printTitleRows: 5 },
    },
    {
      name: 'ประวัติการเบิก',
      colWidths: [18, 11, 18, 22, 24, 10, 10, 14, 15, 24],
      rowHeights: { 0: 32, 1: 23, 2: 26 },
      rows: histRows,
      merges: [
        { s: { r: 0, c: 0 }, e: { r: 0, c: 9 } },
        { s: { r: 1, c: 0 }, e: { r: 1, c: 9 } },
      ],
      pageSetup: { orientation: 'landscape', printTitleRows: 3 },
    },
  ];

  const xlsx = buildXlsxBytes(sheets, { monochrome: isBw });
  return new Response(xlsx as unknown as BodyInit, {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="ac-consumables-report${isBw ? '-BW' : ''}-${stamp}.xlsx"`,
    },
  });
});

consumableRoutes.patch('/:id', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'ผู้จัดการสาขาไม่สามารถแก้ไขข้อมูลหรือราคาวัสดุสิ้นเปลืองส่วนกลางได้' }, 403);
  }
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = updateConsumableSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'ข้อมูลวัสดุสิ้นเปลืองไม่ถูกต้อง' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM consumables WHERE id = ?')
    .bind(id)
    .first<ConsumableRow>();
  if (!existing) return c.json({ error: 'ไม่พบรายการวัสดุสิ้นเปลือง' }, 404);

  const nextName = parsed.data.name ?? existing.name;
  const nextCode = parsed.data.code ?? existing.code;
  const nextUnit = parsed.data.unit ?? existing.unit;
  const nextPrice =
    parsed.data.unitPrice !== undefined ? roundConsumableMoney(parsed.data.unitPrice) : roundConsumableMoney(existing.unit_price);
  const nextPieces =
    parsed.data.piecesPerUnit !== undefined
      ? Math.max(1, parsed.data.piecesPerUnit)
      : Math.max(1, Number(existing.pieces_per_unit ?? 1));
  const nextPieceUnit =
    parsed.data.pieceUnit !== undefined
      ? parsed.data.pieceUnit.trim() || 'ชิ้น'
      : (existing.piece_unit || 'ชิ้น').trim() || 'ชิ้น';
  const nextMin = parsed.data.minStock ?? existing.min_stock;
  const nextEnforce =
    parsed.data.enforceStock !== undefined ? (parsed.data.enforceStock ? 1 : 0) : existing.enforce_stock;
  const nextNote = parsed.data.note !== undefined ? parsed.data.note : existing.note;
  const nextActive = parsed.data.isActive !== undefined ? (parsed.data.isActive ? 1 : 0) : existing.is_active;
  const nextSort = parsed.data.sortOrder ?? existing.sort_order;

  if (nextPieces > 1 && nextPieceUnit === nextUnit) {
    return c.json({ error: 'หน่วยย่อยต้องแตกต่างจากหน่วยหลักเมื่อกำหนดจำนวนชิ้นต่อหน่วยมากกว่า 1' }, 400);
  }

  const dup = await c.env.DB.prepare(
    'SELECT id FROM consumables WHERE id != ? AND (LOWER(code) = LOWER(?) OR LOWER(name) = LOWER(?))',
  )
    .bind(id, nextCode, nextName)
    .first();
  if (dup) {
    return c.json({ error: 'ชื่อหรือรหัสวัสดุสิ้นเปลืองซ้ำกับรายการอื่น' }, 409);
  }

  const now = Date.now();
  const action =
    existing.is_active === 1 && nextActive === 0
      ? 'ปิดใช้งานวัสดุสิ้นเปลือง'
      : existing.is_active === 0 && nextActive === 1
        ? 'เปิดใช้งานวัสดุสิ้นเปลือง'
        : 'แก้ไขวัสดุสิ้นเปลือง';

  try {
    await c.env.DB.batch([
      c.env.DB.prepare(
        `UPDATE consumables
         SET name = ?, code = ?, unit = ?, unit_price = ?, pieces_per_unit = ?, piece_unit = ?, min_stock = ?, enforce_stock = ?, note = ?, is_active = ?, sort_order = ?, updated_at = ?
         WHERE id = ?`,
      ).bind(
        nextName,
        nextCode,
        nextUnit,
        nextPrice,
        nextPieces,
        nextPieceUnit,
        nextMin,
        nextEnforce,
        nextNote,
        nextActive,
        nextSort,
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
        `${nextName} (${nextCode}) · ${nextPrice.toFixed(2)} บ./${nextUnit}${nextPieces > 1 ? ` · ${nextPieces} ${nextPieceUnit}/${nextUnit}` : ''}`,
      ),
    ]);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('UNIQUE')) {
      return c.json({ error: 'ชื่อหรือรหัสวัสดุสิ้นเปลืองซ้ำกับรายการอื่น' }, 409);
    }
    throw err;
  }

  const updated = await c.env.DB.prepare('SELECT * FROM consumables WHERE id = ?')
    .bind(id)
    .first<ConsumableRow>();
  return c.json({ consumable: updated ? mapConsumable(updated) : null });
});

consumableRoutes.post('/:id/stock', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'ผู้จัดการสาขาไม่สามารถรับเข้าหรือปรับสต็อกกลางได้' }, 403);
  }
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = adjustConsumableStockSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณาระบุจำนวนสต็อกให้ถูกต้อง' }, 400);
  }

  const existing = await c.env.DB.prepare('SELECT * FROM consumables WHERE id = ?')
    .bind(id)
    .first<ConsumableRow>();
  if (!existing) return c.json({ error: 'ไม่พบรายการวัสดุสิ้นเปลือง' }, 404);

  const { mode, qty, unitPrice, note, expectedUpdatedAt } = parsed.data;
  const cleanQty = roundConsumableQty(qty);
  if (mode === 'in' && cleanQty <= 0) {
    return c.json({ error: 'จำนวนที่รับเข้าต้องมากกว่า 0' }, 400);
  }
  if (mode === 'set' && expectedUpdatedAt !== undefined && existing.updated_at !== expectedUpdatedAt) {
    return c.json({ error: 'สต็อกรายการนี้มีการเปลี่ยนแปลง กรุณารีเฟรชยอดก่อนบันทึก' }, 409);
  }

  const nextPrice =
    unitPrice !== undefined ? roundConsumableMoney(unitPrice) : roundConsumableMoney(existing.unit_price);
  const now = Date.now();
  const action = mode === 'in' ? 'รับเข้าวัสดุสิ้นเปลือง' : 'ปรับสต็อกวัสดุสิ้นเปลือง';
  const logNote = note || (mode === 'in' ? 'รับเข้าสต็อก' : 'ปรับยอดสต็อก');
  const setVersionCond =
    mode === 'set'
      ? ` AND ? >= COALESCE((SELECT SUM(qty) FROM consumable_warehouse_stocks WHERE consumable_id = consumables.id), 0)
        ${expectedUpdatedAt !== undefined ? 'AND updated_at = ?' : ''}`
      : '';
  const setVersionBinds = expectedUpdatedAt === undefined ? [cleanQty] : [cleanQty, expectedUpdatedAt];
  const logId = `CSL-${crypto.randomUUID().slice(0, 10)}`;

  const stockBatchRes = await c.env.DB.batch([
    mode === 'in'
      ? c.env.DB.prepare(
          `INSERT INTO consumable_stock_logs
           (id, consumable_id, consumable_name, kind, qty_before, qty_delta, qty_after, unit_price, ref_id, actor_id, actor_name, note, created_at)
           SELECT ?, id, name, 'in', ROUND(stock_qty, 4), ?, ROUND(stock_qty + ?, 4), ?, NULL, ?, ?, ?, ?
           FROM consumables WHERE id = ?`,
        ).bind(logId, cleanQty, cleanQty, nextPrice, user.id, user.name, logNote, now, id)
      : c.env.DB.prepare(
          `INSERT INTO consumable_stock_logs
           (id, consumable_id, consumable_name, kind, qty_before, qty_delta, qty_after, unit_price, ref_id, actor_id, actor_name, note, created_at)
           SELECT ?, id, name, 'adjust', ROUND(stock_qty, 4), ROUND(? - stock_qty, 4), ?, ?, NULL, ?, ?, ?, ?
           FROM consumables WHERE id = ? ${setVersionCond}`,
        ).bind(logId, cleanQty, cleanQty, nextPrice, user.id, user.name, logNote, now, id, ...setVersionBinds),
    mode === 'in'
      ? c.env.DB.prepare('UPDATE consumables SET stock_qty = ROUND(stock_qty + ?, 4), unit_price = ?, updated_at = ? WHERE id = ?').bind(
          cleanQty,
          nextPrice,
          now,
          id,
        )
      : c.env.DB.prepare(
          `UPDATE consumables SET stock_qty = ?, unit_price = ?, updated_at = ? WHERE id = ? ${setVersionCond}`,
        ).bind(cleanQty, nextPrice, now, id, ...setVersionBinds),
  ]);

  if ((stockBatchRes[1].meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'สต็อกรายการนี้มีการเปลี่ยนแปลงหรือถูกลบ กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }

  const logged = await c.env.DB.prepare('SELECT qty_before, qty_delta, qty_after FROM consumable_stock_logs WHERE id = ?')
    .bind(logId)
    .first<{ qty_before: number; qty_delta: number; qty_after: number }>();
  const beforeSnap = roundConsumableQty(logged?.qty_before ?? existing.stock_qty ?? 0);
  const afterSnap = roundConsumableQty(logged?.qty_after ?? cleanQty);
  const deltaSnap = roundConsumableQty(logged?.qty_delta ?? afterSnap - beforeSnap);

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
      `${existing.name}: ${beforeSnap} → ${afterSnap} (${deltaSnap >= 0 ? `+${deltaSnap}` : deltaSnap} ${existing.unit}) · ${nextPrice.toFixed(2)} บ.${note ? ` – ${note}` : ''}`,
    )
    .run();

  const updated = await c.env.DB.prepare('SELECT * FROM consumables WHERE id = ?')
    .bind(id)
    .first<ConsumableRow>();
  return c.json({ consumable: updated ? mapConsumable(updated) : null });
});

consumableRoutes.delete('/:id', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  if (getScopedWarehouseId(user)) {
    return c.json({ error: 'ผู้จัดการสาขาไม่สามารถลบรายการวัสดุสิ้นเปลืองส่วนกลางได้' }, 403);
  }
  const id = c.req.param('id');
  const existing = await c.env.DB.prepare('SELECT * FROM consumables WHERE id = ?')
    .bind(id)
    .first<ConsumableRow>();
  if (!existing) return c.json({ error: 'ไม่พบรายการวัสดุสิ้นเปลือง' }, 404);

  const [reqCntRow, logCntRow, whStockRow] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM consumable_requisition_items WHERE consumable_id = ?')
      .bind(id)
      .first<{ cnt: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM consumable_stock_logs WHERE consumable_id = ?')
      .bind(id)
      .first<{ cnt: number }>(),
    c.env.DB.prepare('SELECT COALESCE(SUM(qty), 0) AS qty FROM consumable_warehouse_stocks WHERE consumable_id = ?')
      .bind(id)
      .first<{ qty: number }>(),
  ]);

  const totalRemaining = roundConsumableQty(existing.stock_qty ?? 0) + roundConsumableQty(whStockRow?.qty ?? 0);
  if (totalRemaining > 0) {
    return c.json({ error: 'ยังมีสต็อกคงเหลือไม่สามารถลบได้ กรุณาปรับยอดคงเหลือเป็น 0 ก่อน' }, 409);
  }

  const historyCnt = Number(reqCntRow?.cnt ?? 0) + Number(logCntRow?.cnt ?? 0);
  const now = Date.now();

  if (historyCnt > 0) {
    if (user.role !== 'admin') {
      return c.json(
        { error: 'รายการนี้มีประวัติสต็อก/การเบิกแล้ว เฉพาะ Admin เท่านั้นที่ลบถาวรได้ (หรือใช้การปิดใช้งาน)' },
        409,
      );
    }
    const body = await c.req.json().catch(() => null);
    const parsedReason = adminDeleteReasonSchema.safeParse(body);
    if (!parsedReason.success) {
      return c.json(
        { error: parsedReason.error.issues[0]?.message || 'กรุณาระบุเหตุผลในการลบวัสดุที่มีประวัติแล้ว' },
        400,
      );
    }

    const orphanReqPhotos = await c.env.DB.prepare(
      `SELECT p.file_key, p.storage_provider
       FROM photos p
       WHERE p.consumable_req_id IN (
         SELECT r.id FROM consumable_requisitions r
         WHERE EXISTS (SELECT 1 FROM consumable_requisition_items i1 WHERE i1.requisition_id = r.id AND i1.consumable_id = ?)
           AND NOT EXISTS (SELECT 1 FROM consumable_requisition_items i2 WHERE i2.requisition_id = r.id AND i2.consumable_id != ?)
       )`,
    )
      .bind(id, id)
      .all<{ file_key: string; storage_provider: string }>();

    const affectedReqs = await c.env.DB.prepare(
      'SELECT DISTINCT requisition_id FROM consumable_requisition_items WHERE consumable_id = ?',
    )
      .bind(id)
      .all<{ requisition_id: string }>();
    const affectedReqIds = (affectedReqs.results || []).map((r) => r.requisition_id);

    const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;
    const stmts: D1PreparedStatement[] = [
      c.env.DB.prepare(
        `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
         SELECT ?, ?, ?, ?, ?, 'ลบวัสดุสิ้นเปลือง', ?
         WHERE EXISTS (SELECT 1 FROM consumables WHERE id = ? AND COALESCE(stock_qty, 0) = 0)
           AND NOT EXISTS (SELECT 1 FROM consumable_warehouse_stocks WHERE consumable_id = ? AND qty > 0)`,
      ).bind(
        auId,
        now,
        user.id,
        user.name,
        user.role,
        `${existing.name} (${existing.code}) · ล้างประวัติ ${historyCnt} รายการ เหตุผล: ${parsedReason.data.reason}`,
        id,
        id,
      ),
      c.env.DB.prepare(
        `DELETE FROM photos
         WHERE consumable_req_id IN (
           SELECT r.id FROM consumable_requisitions r
           WHERE EXISTS (SELECT 1 FROM consumable_requisition_items i1 WHERE i1.requisition_id = r.id AND i1.consumable_id = ?)
             AND NOT EXISTS (SELECT 1 FROM consumable_requisition_items i2 WHERE i2.requisition_id = r.id AND i2.consumable_id != ?)
         ) AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(id, id, auId),
      c.env.DB.prepare(
        'DELETE FROM consumable_requisition_items WHERE consumable_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
      c.env.DB.prepare(
        `DELETE FROM consumable_requisitions
         WHERE NOT EXISTS (SELECT 1 FROM consumable_requisition_items WHERE requisition_id = consumable_requisitions.id)
           AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(auId),
      ...chunkArray(affectedReqIds, 70).map((chunk) =>
        c.env.DB.prepare(
          `UPDATE consumable_requisitions
           SET total_qty = ROUND(COALESCE((SELECT SUM(CASE WHEN base_qty > 0 THEN base_qty ELSE qty END) FROM consumable_requisition_items WHERE requisition_id = consumable_requisitions.id), 0), 4),
               total_amount = ROUND(COALESCE((SELECT SUM(line_total) FROM consumable_requisition_items WHERE requisition_id = consumable_requisitions.id), 0), 2)
           WHERE id IN (${chunk.map(() => '?').join(',')}) AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
        ).bind(...chunk, auId),
      ),
      c.env.DB.prepare(
        'DELETE FROM consumable_stock_logs WHERE consumable_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
      c.env.DB.prepare(
        'DELETE FROM consumable_warehouse_stocks WHERE consumable_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
      c.env.DB.prepare(
        'DELETE FROM consumables WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
      ).bind(id, auId),
    ];

    const res = await c.env.DB.batch(stmts);
    if ((res[0].meta?.changes ?? 0) !== 1 || (res[res.length - 1].meta?.changes ?? 0) !== 1) {
      return c.json({ error: 'ไม่สามารถลบวัสดุได้ สต็อกหรือข้อมูลเปลี่ยนแปลง กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
    }

    const r2Keys = (orphanReqPhotos.results || [])
      .filter((p) => p.storage_provider === 'r2')
      .map((p) => p.file_key);
    await deleteManyFromR2(c.env, r2Keys);
    if ((orphanReqPhotos.results || []).some((p) => p.storage_provider === 'd1_pending')) {
      await invalidateSettingsCache(c.env.DB, c.env);
    }
    return c.json({ ok: true });
  }

  const deleted = await c.env.DB.prepare(
    `DELETE FROM consumables WHERE id = ? AND COALESCE(stock_qty, 0) = 0
      AND NOT EXISTS (SELECT 1 FROM consumable_warehouse_stocks WHERE consumable_id = ? AND qty > 0)
      AND NOT EXISTS (SELECT 1 FROM consumable_requisition_items WHERE consumable_id = ?)
      AND NOT EXISTS (SELECT 1 FROM consumable_stock_logs WHERE consumable_id = ?)`,
  )
    .bind(id, id, id, id)
    .run();
  if ((deleted.meta?.changes ?? 0) !== 1) {
    return c.json(
      { error: 'ลบวัสดุไม่ได้หากยังมียอดคงเหลือหรือมีประวัติสต็อก กรุณาใช้การปิดใช้งานเพื่อเก็บข้อมูล' },
      409,
    );
  }

  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'ลบวัสดุสิ้นเปลือง', ?)`,
  )
    .bind(`AU-${crypto.randomUUID().slice(0, 10)}`, now, user.id, user.name, user.role, `${existing.name} (${existing.code})`)
    .run();

  return c.json({ ok: true });
});

consumableRoutes.delete('/requisitions/:id', requireAuth, requireRole('admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = adminDeleteReasonSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณาระบุเหตุผลในการลบใบเบิก' }, 400);
  }
  const reason = parsed.data.reason;

  const [existing, photoRows] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM consumable_requisitions WHERE id = ?')
      .bind(id)
      .first<ConsumableRequisitionRow>(),
    c.env.DB.prepare('SELECT file_key, storage_provider FROM photos WHERE consumable_req_id = ?')
      .bind(id)
      .all<{ file_key: string; storage_provider: string }>(),
  ]);
  if (!existing) return c.json({ error: 'ไม่พบใบเบิกวัสดุสิ้นเปลือง' }, 404);

  const isCompleted = existing.status === 'completed';
  const { totalRestoredQty, restorePlan } = isCompleted
    ? await planRequisitionStockRestoration(c.env.DB, id)
    : { totalRestoredQty: 0, restorePlan: [] };

  const now = Date.now();
  const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;
  const detail = `${id} (สถานะเดิม: ${existing.status}, ผู้เบิก: ${existing.actor_name}${
    isCompleted ? `, คืนสต็อก ${totalRestoredQty} หน่วย` : ', ยกเลิกไว้แล้วไม่ปรับสต็อกซ้ำ'
  } · ${roundConsumableMoney(existing.total_amount).toFixed(2)} บ.) เหตุผล: ${reason}`;

  const anchorStmt = isCompleted
    ? c.env.DB.prepare(
        `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
         SELECT ?, ?, ?, ?, ?, 'ลบใบเบิกวัสดุสิ้นเปลือง', ?
         WHERE EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ? AND status = 'completed')
           AND (EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)
             OR NOT EXISTS (
               SELECT 1 FROM consumable_stock_logs
               WHERE ref_id = ? AND warehouse_id = ? AND kind = 'requisition' AND qty_delta < 0
             ))`,
      ).bind(
        auId,
        now,
        user.id,
        user.name,
        user.role,
        detail,
        id,
        existing.warehouse_id,
        id,
        existing.warehouse_id,
      )
    : c.env.DB.prepare(
        `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
         SELECT ?, ?, ?, ?, ?, 'ลบใบเบิกวัสดุสิ้นเปลือง', ?
         WHERE EXISTS (SELECT 1 FROM consumable_requisitions WHERE id = ? AND status = 'cancelled')`,
      ).bind(auId, now, user.id, user.name, user.role, detail, id);

  const stmts: D1PreparedStatement[] = [anchorStmt];
  for (const rp of restorePlan) {
    stmts.push(
      c.env.DB.prepare(
        `UPDATE consumable_warehouse_stocks
         SET qty = ROUND(qty + ?, 4), version = version + 1
         WHERE warehouse_id = ? AND consumable_id = ?
           AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)
           AND EXISTS (SELECT 1 FROM consumable_stock_logs WHERE ref_id = ? AND consumable_id = ? AND kind = 'requisition' AND warehouse_id = ?)`,
      ).bind(rp.restoreQty, existing.warehouse_id, rp.conId, auId, id, rp.conId, existing.warehouse_id),
      c.env.DB.prepare(
        `UPDATE consumables
         SET stock_qty = ROUND(stock_qty + ?, 4), updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(rp.restoreQty, now, rp.conId, auId),
    );
  }

  stmts.push(
    c.env.DB.prepare('DELETE FROM photos WHERE consumable_req_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)').bind(
      id,
      auId,
    ),
    c.env.DB.prepare('DELETE FROM consumable_stock_logs WHERE ref_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)').bind(
      id,
      auId,
    ),
    c.env.DB.prepare(
      'DELETE FROM consumable_requisition_items WHERE requisition_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
    ).bind(id, auId),
    c.env.DB.prepare('DELETE FROM consumable_requisitions WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)').bind(
      id,
      auId,
    ),
  );

  const res = await c.env.DB.batch(stmts);
  if ((res[0].meta?.changes ?? 0) !== 1 || (res[res.length - 1].meta?.changes ?? 0) !== 1) {
    return c.json(
      { error: 'ไม่สามารถลบใบเบิกได้ คลังอาจถูกปิดใช้งานหรือสถานะใบเบิกเปลี่ยนแปลง' },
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

consumableRoutes.delete('/stock-logs/:id', requireAuth, requireRole('admin'), async (c) => {
  const user = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = adminDeleteReasonSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณาระบุเหตุผลในการลบรายการสต็อก' }, 400);
  }
  const reason = parsed.data.reason;

  const log = await c.env.DB.prepare('SELECT * FROM consumable_stock_logs WHERE id = ?')
    .bind(id)
    .first<{
      id: string;
      consumable_id: string;
      consumable_name: string;
      kind: ConsumableStockLogDto['kind'];
      qty_before: number;
      qty_delta: number;
      qty_after: number;
      warehouse_id: string | null;
      warehouse_action: ConsumableStockLogDto['warehouseAction'];
      note: string | null;
    }>();
  if (!log) return c.json({ error: 'ไม่พบประวัติการปรับสต็อก' }, 404);
  if (log.kind === 'requisition' || log.kind === 'cancel') {
    return c.json({ error: 'รายการเบิก/ยกเลิกต้องลบผ่านเมนู “ลบใบเบิก” เท่านั้น' }, 409);
  }

  const delta = roundConsumableQty(log.qty_delta ?? 0);
  const isAllocate = log.warehouse_action === 'allocate';
  const hasWh = Boolean(log.warehouse_id);
  const now = Date.now();
  const auId = `AU-${crypto.randomUUID().slice(0, 10)}`;

  const whLabelMap = hasWh ? await getWarehouseMap(c.env.DB) : null;
  const whPart = hasWh && whLabelMap ? ` · คลัง ${whLabelMap.get(log.warehouse_id!) || log.warehouse_id}` : ' · ส่วนกลาง';
  const actionLabel = log.warehouse_action || log.kind;
  const detail = `${log.consumable_name} (${actionLabel}${whPart}, delta ${delta >= 0 ? `+${delta}` : delta}) เหตุผล: ${reason}`;

  const guardConds: string[] = [
    'EXISTS (SELECT 1 FROM consumable_stock_logs WHERE id = ?)',
    'EXISTS (SELECT 1 FROM consumables WHERE id = ?)',
  ];
  const guardBinds: (string | number)[] = [id, log.consumable_id];
  const updateStmts: D1PreparedStatement[] = [];

  if (isAllocate && log.warehouse_id) {
    guardConds.push(
      'EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)',
      'EXISTS (SELECT 1 FROM consumable_warehouse_stocks WHERE warehouse_id = ? AND consumable_id = ? AND ROUND(qty - ?, 4) >= 0)',
    );
    guardBinds.push(log.warehouse_id, log.warehouse_id, log.consumable_id, delta);
    updateStmts.push(
      c.env.DB.prepare(
        `UPDATE consumable_warehouse_stocks
         SET qty = ROUND(qty - ?, 4), version = version + 1
         WHERE warehouse_id = ? AND consumable_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(delta, log.warehouse_id, log.consumable_id, auId),
    );
  } else if (hasWh && log.warehouse_id) {
    guardConds.push(
      'EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)',
      'EXISTS (SELECT 1 FROM consumable_warehouse_stocks WHERE warehouse_id = ? AND consumable_id = ? AND ROUND(qty - ?, 4) >= 0)',
      'EXISTS (SELECT 1 FROM consumables WHERE id = ? AND ROUND(stock_qty - ?, 4) >= 0)',
    );
    guardBinds.push(log.warehouse_id, log.warehouse_id, log.consumable_id, delta, log.consumable_id, delta);
    updateStmts.push(
      c.env.DB.prepare(
        `UPDATE consumable_warehouse_stocks
         SET qty = ROUND(qty - ?, 4), version = version + 1
         WHERE warehouse_id = ? AND consumable_id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(delta, log.warehouse_id, log.consumable_id, auId),
      c.env.DB.prepare(
        `UPDATE consumables
         SET stock_qty = ROUND(stock_qty - ?, 4), updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(delta, now, log.consumable_id, auId),
    );
  } else {
    guardConds.push(
      `EXISTS (
         SELECT 1 FROM consumables
         WHERE id = ?
           AND ROUND(stock_qty - ?, 4) >= 0
           AND ROUND(stock_qty - ?, 4) >= ROUND(COALESCE((SELECT SUM(qty) FROM consumable_warehouse_stocks WHERE consumable_id = ?), 0), 4)
       )`,
    );
    guardBinds.push(log.consumable_id, delta, delta, log.consumable_id);
    updateStmts.push(
      c.env.DB.prepare(
        `UPDATE consumables
         SET stock_qty = ROUND(stock_qty - ?, 4), updated_at = ?
         WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)`,
      ).bind(delta, now, log.consumable_id, auId),
    );
  }

  const res = await c.env.DB.batch([
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       SELECT ?, ?, ?, ?, ?, 'ลบประวัติสต็อกวัสดุสิ้นเปลือง', ?
       WHERE ${guardConds.join(' AND ')}`,
    ).bind(auId, now, user.id, user.name, user.role, detail, ...guardBinds),
    ...updateStmts,
    c.env.DB.prepare(
      'DELETE FROM consumable_stock_logs WHERE id = ? AND EXISTS (SELECT 1 FROM audit_logs WHERE id = ?)',
    ).bind(id, auId),
  ]);

  if ((res[0].meta?.changes ?? 0) !== 1 || (res[res.length - 1].meta?.changes ?? 0) !== 1) {
    return c.json(
      { error: 'ไม่สามารถลบรายการสต็อกนี้ได้ คลังอาจถูกปิดใช้งาน หรือยอดคงเหลือปัจจุบันถูกเบิกใช้/จัดสรรไปแล้ว' },
      409,
    );
  }

  return c.json({ ok: true });
});
