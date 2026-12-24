import { Hono } from 'hono';
import {
  DEFAULT_BASKET_TYPE_ID,
  MOVEMENT_TAB_LABELS,
  parseBangkokDateRange,
  type MovementDto,
  type MovementTabFilter,
  type PhotoKind,
  type PhotoRefDto,
  resolveTypeBucketLabels,
  type StockCardPerTypeRow,
} from '../../shared/types';
import { buildXlsxBytes, type XlsxCell, type XlsxSheetInput } from '../../shared/xlsx';
import type { HonoEnv } from '../lib/types';
import { getScopedWarehouseId, getSystemSettings, requireAuth, requireRole } from '../lib/auth';
import {
  bangkokDateParts,
  chunkArray,
  computeTotals,
  getActiveBasketTypes,
  getBasketTypeMap,
  getWarehouseMap,
  hydrateWarehousesWithTypes,
  type WarehouseRow,
} from '../lib/db-helpers';

export const reportRoutes = new Hono<HonoEnv>();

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

function parseDateRange(from?: string, to?: string): { fromMs: number | null; toMs: number | null } {
  return parseBangkokDateRange(from, to);
}

interface MovementRow {
  id: string;
  at: number;
  type: string;
  from_warehouse_id: string | null;
  to_warehouse_id: string | null;
  qty: number;
  basket_type_id: string | null;
  transfer_id: string | null;
  report_id: string | null;
  actor_name: string;
  note: string | null;
}

async function queryMovements(
  db: D1Database,
  opts: {
    warehouseId?: string;
    basketTypeId?: string;
    actorName?: string;
    tab?: string;
    from?: string;
    to?: string;
    limit?: number;
    staffActiveWh?: string | null;
  },
): Promise<MovementDto[]> {
  const conds: string[] = [];
  const params: (string | number)[] = [];

  if (opts.warehouseId && opts.warehouseId !== 'all') {
    conds.push('(from_warehouse_id = ? OR to_warehouse_id = ?)');
    params.push(opts.warehouseId, opts.warehouseId);
  }
  if (opts.basketTypeId && opts.basketTypeId !== 'all') {
    conds.push('basket_type_id = ?');
    params.push(opts.basketTypeId);
  }
  if (opts.actorName && opts.actorName !== 'all') {
    conds.push('actor_name = ?');
    params.push(opts.actorName);
  }
  const { fromMs, toMs } = parseDateRange(opts.from, opts.to);
  if (fromMs !== null) {
    conds.push('at >= ?');
    params.push(fromMs);
  }
  if (toMs !== null) {
    conds.push('at <= ?');
    params.push(toMs);
  }
  if (opts.tab === 'out') {
    conds.push("type = 'เบิกออก'");
    if (opts.warehouseId && opts.warehouseId !== 'all') {
      conds.push('from_warehouse_id = ?');
      params.push(opts.warehouseId);
    }
  } else if (opts.tab === 'in') {
    conds.push("type = 'รับเข้า'");
    if (opts.warehouseId && opts.warehouseId !== 'all') {
      conds.push('to_warehouse_id = ?');
      params.push(opts.warehouseId);
    }
  } else if (opts.tab === 'lost') {
    conds.push("type IN ('วัสดุหาย', 'แจ้งขนส่ง')");
  }

  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const hasLimit = typeof opts.limit === 'number' && Number.isFinite(opts.limit) && opts.limit > 0;
  const limit = hasLimit ? Math.trunc(opts.limit!) : null;
  const sql = limit
    ? `SELECT * FROM movements ${where} ORDER BY at DESC, id DESC LIMIT ?`
    : `SELECT * FROM movements ${where} ORDER BY at DESC, id DESC`;
  const stmt = db.prepare(sql);
  const boundStmt = limit ? stmt.bind(...params, limit) : params.length > 0 ? stmt.bind(...params) : stmt;

  const [mvRows, whMap, btMap] = await Promise.all([
    boundStmt.all<MovementRow>(),
    getWarehouseMap(db),
    getBasketTypeMap(db),
  ]);

  const list = mvRows.results || [];
  if (list.length === 0) return [];

  const mvIds = list.map((m) => m.id);
  const trIds = Array.from(new Set(list.map((m) => m.transfer_id).filter((x): x is string => Boolean(x))));
  const mvPhotoMap = new Map<string, PhotoRefDto[]>();
  const trPhotoMap = new Map<string, PhotoRefDto[]>();
  const trMetaMap = new Map<string, { from_warehouse_id: string; to_warehouse_id: string | null; status: string }>();

  const mvChunks = chunkArray(mvIds, 75);
  const trChunks = chunkArray(trIds, 75);
  const trMetaStmts = opts.staffActiveWh
    ? trChunks.map((chunk) => {
        const ph = chunk.map(() => '?').join(',');
        return db
          .prepare(`SELECT id, from_warehouse_id, to_warehouse_id, status FROM transfers WHERE id IN (${ph})`)
          .bind(...chunk);
      })
    : [];
  const photoStmts: D1PreparedStatement[] = [
    ...mvChunks.map((chunk) => {
      const ph = chunk.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT id, movement_id, NULL AS transfer_id, kind, storage_provider, taken_at
           FROM photos
           WHERE movement_id IN (${ph})`,
        )
        .bind(...chunk);
    }),
    ...trChunks.map((chunk) => {
      const ph = chunk.map(() => '?').join(',');
      return db
        .prepare(
          `SELECT id, NULL AS movement_id, transfer_id, kind, storage_provider, taken_at
           FROM photos
           WHERE transfer_id IN (${ph})
           ORDER BY taken_at ASC`,
        )
        .bind(...chunk);
    }),
  ];

  const batchInput = [...photoStmts, ...trMetaStmts];
  if (batchInput.length > 0) {
    const batchResults = await db.batch(batchInput);
    for (let i = 0; i < photoStmts.length; i++) {
      const res = batchResults[i];
      for (const p of (res.results || []) as {
        id: string;
        movement_id: string | null;
        transfer_id: string | null;
        kind: PhotoKind;
        storage_provider: 'r2' | 'gdrive' | 'd1_pending';
        taken_at: number;
      }[]) {
        const dto: PhotoRefDto = {
          id: p.id,
          kind: p.kind,
          url: `/api/photos/${encodeURIComponent(p.id)}`,
          storageProvider: p.storage_provider,
          takenAt: p.taken_at,
        };
        if (p.movement_id) {
          const arr = mvPhotoMap.get(p.movement_id) ?? [];
          arr.push(dto);
          mvPhotoMap.set(p.movement_id, arr);
        } else if (p.transfer_id) {
          const arr = trPhotoMap.get(p.transfer_id) ?? [];
          arr.push(dto);
          trPhotoMap.set(p.transfer_id, arr);
        }
      }
    }
    for (let i = photoStmts.length; i < batchResults.length; i++) {
      for (const t of (batchResults[i].results || []) as {
        id: string;
        from_warehouse_id: string;
        to_warehouse_id: string | null;
        status: string;
      }[]) {
        trMetaMap.set(t.id, t);
      }
    }
  }

  return list.map((m) => {
    let photos: PhotoRefDto[] = mvPhotoMap.get(m.id) ?? [];
    if (photos.length === 0 && m.transfer_id) {
      let allowTransferPhotos = true;
      if (opts.staffActiveWh) {
        const tm = trMetaMap.get(m.transfer_id);
        allowTransferPhotos =
          Boolean(tm) &&
          tm!.status !== 'cancelled' &&
          (tm!.from_warehouse_id === opts.staffActiveWh ||
            (tm!.to_warehouse_id === opts.staffActiveWh && tm!.status !== 'transit'));
      }
      if (allowTransferPhotos) {
        const tp = trPhotoMap.get(m.transfer_id) ?? [];
        if (m.type === 'เบิกออก') photos = tp.filter((p) => p.kind === 'pick');
        else if (m.type === 'แจ้งส่งมอบ') photos = tp.filter((p) => p.kind === 'deliver');
        else if (m.type === 'รับเข้า') {
          const recv = tp.filter((p) => p.kind === 'receive');
          photos = recv.length > 0 ? recv : tp.filter((p) => p.kind === 'deliver');
        } else if (m.type === 'วัสดุหาย') {
          photos = tp;
        }
      }
    }
    const btId = m.basket_type_id || DEFAULT_BASKET_TYPE_ID;
    const bt = btMap.get(btId);
    return {
      id: m.id,
      at: m.at,
      type: m.type,
      fromWarehouseId: m.from_warehouse_id,
      fromWarehouseName: m.from_warehouse_id ? whMap.get(m.from_warehouse_id) ?? m.from_warehouse_id : '-',
      toWarehouseId: m.to_warehouse_id,
      toWarehouseName: m.to_warehouse_id ? whMap.get(m.to_warehouse_id) ?? m.to_warehouse_id : null,
      qty: m.qty,
      basketTypeId: btId,
      basketTypeName: bt?.name ?? btId,
      basketTypeColor: bt?.colorHex ?? '#1d4ed8',
      transferId: m.transfer_id,
      reportId: m.report_id,
      actorName: m.actor_name,
      note: m.note || '',
      photos,
    };
  });
}

reportRoutes.get('/dashboard/summary', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const scopedWh = getScopedWarehouseId(user);
  const btParam = c.req.query('basketTypeId');
  const btFilter = btParam && btParam !== 'all' ? btParam : null;
  const [totals, whRows, basketTypes] = await Promise.all([
    computeTotals(c.env.DB, scopedWh, btFilter),
    scopedWh
      ? c.env.DB.prepare('SELECT * FROM warehouses WHERE id = ? AND is_active = 1').bind(scopedWh).all<WarehouseRow>()
      : c.env.DB.prepare('SELECT * FROM warehouses WHERE is_active = 1 ORDER BY created_at ASC').all<WarehouseRow>(),
    getActiveBasketTypes(c.env.DB),
  ]);
  const warehouses = await hydrateWarehousesWithTypes(c.env.DB, whRows.results || [], {
    basketTypeId: btFilter,
  });

  return c.json({
    totals,
    warehouses,
    basketTypes,
  });
});

reportRoutes.get('/movements', requireAuth, requireRole('staff', 'manager', 'admin'), async (c) => {
  const user = c.get('user');
  const settings = await getSystemSettings(c.env.DB, c.env);
  let warehouseId = c.req.query('warehouseId') || 'all';
  const basketTypeId = c.req.query('basketTypeId') || 'all';

  if (user.role === 'staff') {
    const activeWh = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    if (!activeWh) return c.json({ movements: [], actors: [] });
    if (warehouseId !== 'all' && warehouseId !== activeWh) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูประวัติของคลังอื่น' }, 403);
    }
    warehouseId = activeWh;
  } else {
    const scopedWh = getScopedWarehouseId(user);
    if (scopedWh) {
      if (warehouseId !== 'all' && warehouseId !== scopedWh) {
        return c.json({ error: 'ไม่มีสิทธิ์ดูประวัติของคลังอื่น' }, 403);
      }
      warehouseId = scopedWh;
    }
  }

  const rawLimitParam = c.req.query('limit');
  const parsedLimit =
    rawLimitParam && rawLimitParam !== 'all' ? Number(rawLimitParam) : NaN;
  const actorName = c.req.query('actorName') || 'all';
  const actorQuery =
    warehouseId && warehouseId !== 'all'
      ? c.env.DB.prepare(
          'SELECT DISTINCT actor_name FROM movements WHERE (from_warehouse_id = ? OR to_warehouse_id = ?) AND actor_name != \'\' ORDER BY actor_name ASC',
        ).bind(warehouseId, warehouseId)
      : c.env.DB.prepare(
          "SELECT DISTINCT actor_name FROM movements WHERE actor_name != '' ORDER BY actor_name ASC",
        );
  const [movements, actorRows] = await Promise.all([
    queryMovements(c.env.DB, {
      warehouseId,
      basketTypeId,
      actorName,
      tab: c.req.query('tab') || 'all',
      from: c.req.query('from'),
      to: c.req.query('to'),
      limit: Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.trunc(parsedLimit) : undefined,
      staffActiveWh: user.role === 'staff' ? warehouseId : null,
    }),
    actorQuery.all<{ actor_name: string }>(),
  ]);
  const actors = (actorRows.results || []).map((r) => r.actor_name).filter(Boolean);
  return c.json({ movements, actors });
});

reportRoutes.get('/reports/stock', requireAuth, requireRole('staff', 'manager', 'admin'), async (c) => {
  const user = c.get('user');
  const format = c.req.query('format') || 'json';
  const settings = await getSystemSettings(c.env.DB, c.env);
  let selectedWh = c.req.query('warehouse') || 'all';
  const btParam = c.req.query('basketTypeId') || 'all';
  const btFilter = btParam !== 'all' ? btParam : null;
  const scopedWh = getScopedWarehouseId(user);

  if (user.role === 'staff') {
    if (format === 'xlsx' || format === 'pdf') {
      return c.json({ error: 'พนักงานคลังส่งออกได้เฉพาะรูปภาพ (JPEG)' }, 403);
    }
    const activeWh = settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId;
    if (!activeWh) {
      return c.json({ cards: [], movements: [] });
    }
    if (selectedWh !== 'all' && selectedWh !== activeWh) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูรายงานของคลังอื่นที่ไม่ได้เลือกอยู่' }, 403);
    }
    selectedWh = activeWh;
  } else if (scopedWh) {
    if (selectedWh !== 'all' && selectedWh !== scopedWh) {
      return c.json({ error: 'ไม่มีสิทธิ์ดูรายงานของคลังอื่น' }, 403);
    }
    selectedWh = scopedWh;
  }

  const rawTab = c.req.query('tab') || 'all';
  const tab: MovementTabFilter = rawTab === 'out' || rawTab === 'in' || rawTab === 'lost' ? rawTab : 'all';
  const actorName = c.req.query('actorName') || 'all';
  const totalScopeWh = selectedWh !== 'all' ? selectedWh : scopedWh;

  const [totals, whRows, btMap, moves] = await Promise.all([
    computeTotals(c.env.DB, totalScopeWh, btFilter),
    c.env.DB.prepare('SELECT * FROM warehouses WHERE is_active = 1 ORDER BY created_at ASC').all<WarehouseRow>(),
    getBasketTypeMap(c.env.DB),
    queryMovements(c.env.DB, {
      warehouseId: selectedWh,
      basketTypeId: btParam,
      actorName,
      tab,
      from: c.req.query('from'),
      to: c.req.query('to'),
      staffActiveWh: user.role === 'staff' ? selectedWh : null,
    }),
  ]);

  const allWh = await hydrateWarehousesWithTypes(c.env.DB, whRows.results || [], {
    basketTypeId: btFilter,
  });
  const filteredWh = selectedWh === 'all' ? allWh : allWh.filter((w) => w.id === selectedWh);
  const activeTypes = Array.from(btMap.values()).filter((x) => x.isActive);
  const selectedBt = btFilter ? (btMap.get(btFilter) ?? null) : activeTypes.length === 1 ? activeTypes[0] : null;
  const btLabel = btFilter ? selectedBt?.name || btFilter : null;
  const bucketLabels = resolveTypeBucketLabels(selectedBt, settings.bucketLabels);
  const hasMultipleTypes = !btFilter && activeTypes.length > 1;
  const dateThai = new Date().toLocaleDateString('en-GB', { timeZone: 'Asia/Bangkok' });

  const cards: {
    name: string;
    date: string;
    rows: { label: string; value: number; key: string; unit?: string }[];
    perType?: StockCardPerTypeRow[];
  }[] = [];

  if (selectedWh === 'all') {
    const aggMap = new Map<string, StockCardPerTypeRow>();
    if (hasMultipleTypes) {
      for (const w of filteredWh) {
        for (const bt of w.byType || []) {
          const cur = aggMap.get(bt.basketTypeId) || {
            basketTypeId: bt.basketTypeId,
            basketTypeName: bt.basketTypeName,
            colorHex: bt.basketTypeColor,
            inUse: 0,
            empty: 0,
            damaged: 0,
            destroy: 0,
            total: 0,
            bucketLabels: bt.bucketLabels ?? null,
          };
          cur.inUse += bt.inUse;
          cur.empty += bt.empty;
          cur.damaged += bt.damaged;
          cur.destroy += bt.destroy;
          cur.total += bt.total;
          aggMap.set(bt.basketTypeId, cur);
        }
      }
    }

    cards.push({
      name: btLabel ? `ทุกคลัง (${btLabel})` : 'ทุกคลัง',
      date: dateThai,
      rows: [
        { label: 'วัสดุทั้งหมด', value: totals.total, key: 'total', unit: '' },
        { label: bucketLabels.inUse, value: totals.inUse, key: 'inUse' },
        { label: bucketLabels.empty, value: totals.empty, key: 'empty' },
        { label: bucketLabels.damaged, value: totals.damaged, key: 'damaged' },
        { label: bucketLabels.destroy, value: totals.destroy, key: 'destroy' },
        { label: 'ระหว่างขนส่ง', value: totals.transit, key: 'transit' },
        { label: 'รอตรวจสอบ (วัสดุหาย)', value: totals.review, key: 'review' },
      ],
      perType: hasMultipleTypes ? Array.from(aggMap.values()) : undefined,
    });
  }

  for (const w of filteredWh) {
    cards.push({
      name: btLabel ? `${w.name} (${btLabel})` : w.name,
      date: dateThai,
      rows: [
        { label: 'วัสดุทั้งหมด', value: w.total, key: 'total', unit: '' },
        { label: bucketLabels.inUse, value: w.inUse, key: 'inUse' },
        { label: bucketLabels.empty, value: w.empty, key: 'empty' },
        { label: bucketLabels.damaged, value: w.damaged, key: 'damaged' },
        { label: bucketLabels.destroy, value: w.destroy, key: 'destroy' },
      ],
      perType:
        hasMultipleTypes && w.byType
          ? w.byType.map((bt) => ({
              basketTypeId: bt.basketTypeId,
              basketTypeName: bt.basketTypeName,
              colorHex: bt.basketTypeColor,
              inUse: bt.inUse,
              empty: bt.empty,
              damaged: bt.damaged,
              destroy: bt.destroy,
              total: bt.total,
              bucketLabels: bt.bucketLabels ?? null,
            }))
          : undefined,
    });
  }

  if (format === 'xlsx') {
    const baseScope = selectedWh === 'all' ? 'ทุกคลังสินค้า' : filteredWh[0]?.name || selectedWh;
    const scopeLabel = btLabel ? `${baseScope} · ประเภท: ${btLabel}` : baseScope;
    const fromQ = c.req.query('from');
    const toQ = c.req.query('to');
    const datePart = fromQ || toQ ? `ช่วงวันที่ ${fromQ || '...'} ถึง ${toQ || '...'}` : 'ยอดคงเหลือ ณ ปัจจุบัน';
    const rangeLabel = tab !== 'all' ? `${datePart} · ${MOVEMENT_TAB_LABELS[tab]}` : datePart;
    const stamp = bangkokDateParts().date;

    const summaryRows: XlsxCell[][] = [];
    const merges: { s: { r: number; c: number }; e: { r: number; c: number } }[] = [];
    const rowHeights: Record<number, number> = { 0: 34, 1: 24, 2: 24, 3: 10, 4: 28 };
    const span7 = (val: string, style: XlsxCell['style']) => {
      const r = summaryRows.length;
      summaryRows.push(Array.from({ length: 7 }, (_, i) => ({ value: i === 0 ? val : '', style })));
      merges.push({ s: { r, c: 0 }, e: { r, c: 6 } });
    };
    const blank7 = () => summaryRows.push(Array.from({ length: 7 }, () => ({ value: '', style: 'signature' })));

    span7('A&C Foods Supply · รายงานสต็อกวัสดุหมุนเวียน', 'titleBlue');
    span7(`ขอบเขต: ${scopeLabel} · ${rangeLabel}`, 'subtitleBar');
    span7(
      `รหัสอ้างอิงรายงาน DOC-STK-${stamp.replace(/-/g, '')} · วันที่ออกรายงาน ${dateThai} · ผู้จัดทำ ${user.name}`,
      'dateOrange',
    );
    blank7();

    summaryRows.push([
      { value: 'คลังสินค้า / สถานะ', style: 'headerBlue' },
      { value: `${bucketLabels.inUse} (ใบ)`, style: 'headerBlue' },
      { value: `${bucketLabels.empty} (ใบ)`, style: 'headerBlue' },
      { value: `${bucketLabels.damaged} (ใบ)`, style: 'headerBlue' },
      { value: `${bucketLabels.destroy} (ใบ)`, style: 'headerBlue' },
      { value: 'รวมทั้งหมด (ใบ)', style: 'headerBlue' },
      { value: 'สัดส่วน (%)', style: 'headerBlue' },
    ]);

    const denom = selectedWh === 'all' ? totals.total || 1 : filteredWh[0]?.total || 1;
    const firstDataRow = summaryRows.length + 1;
    const lastWhRow = firstDataRow + Math.max(0, filteredWh.length - 1);
    const totalRowNum = selectedWh === 'all' ? firstDataRow + filteredWh.length + 2 : firstDataRow + filteredWh.length;

    filteredWh.forEach((w, idx) => {
      const rNum = firstDataRow + idx;
      const pctNum = w.total / denom;
      summaryRows.push([
        { value: w.name, style: 'bold' },
        { value: w.inUse, style: 'inUseOrange' },
        { value: w.empty, style: 'emptySky' },
        { value: w.damaged, style: 'damagedYellow' },
        { value: w.destroy, style: 'destroyGray' },
        { value: w.total, formula: `SUM(B${rNum}:E${rNum})`, style: 'numCenter' },
        {
          value: pctNum,
          formula: selectedWh === 'all' ? `IF($F$${totalRowNum}=0,0,F${rNum}/$F$${totalRowNum})` : `IF(F${rNum}=0,0,1)`,
          style: 'pctCenter',
        },
      ]);
    });

    if (selectedWh === 'all') {
      const transitRowNum = firstDataRow + filteredWh.length;
      const reviewRowNum = transitRowNum + 1;
      summaryRows.push([
        { value: 'ระหว่างขนส่ง (บนรถขนส่ง)', style: 'transitViolet' },
        { value: '-', style: 'center' },
        { value: '-', style: 'center' },
        { value: '-', style: 'center' },
        { value: '-', style: 'center' },
        { value: totals.transit, style: 'transitViolet' },
        {
          value: totals.transit / denom,
          formula: `IF($F$${totalRowNum}=0,0,F${transitRowNum}/$F$${totalRowNum})`,
          style: 'pctCenter',
        },
      ]);
      summaryRows.push([
        { value: 'รอตรวจสอบ (วัสดุหาย)', style: 'reviewAmber' },
        { value: '-', style: 'center' },
        { value: '-', style: 'center' },
        { value: '-', style: 'center' },
        { value: '-', style: 'center' },
        { value: totals.review, style: 'reviewAmber' },
        {
          value: totals.review / denom,
          formula: `IF($F$${totalRowNum}=0,0,F${reviewRowNum}/$F$${totalRowNum})`,
          style: 'pctCenter',
        },
      ]);
      rowHeights[summaryRows.length] = 28;
      summaryRows.push([
        { value: 'รวมวัสดุทั้งระบบ', style: 'totalGreen' },
        { value: totals.inUse, formula: filteredWh.length > 0 ? `SUM(B${firstDataRow}:B${lastWhRow})` : undefined, style: 'totalGreenNum' },
        { value: totals.empty, formula: filteredWh.length > 0 ? `SUM(C${firstDataRow}:C${lastWhRow})` : undefined, style: 'totalGreenNum' },
        { value: totals.damaged, formula: filteredWh.length > 0 ? `SUM(D${firstDataRow}:D${lastWhRow})` : undefined, style: 'totalGreenNum' },
        { value: totals.destroy, formula: filteredWh.length > 0 ? `SUM(E${firstDataRow}:E${lastWhRow})` : undefined, style: 'totalGreenNum' },
        { value: totals.total, formula: `SUM(F${firstDataRow}:F${reviewRowNum})`, style: 'totalGreenNum' },
        { value: totals.total > 0 ? 1 : 0, formula: `SUM(G${firstDataRow}:G${reviewRowNum})`, style: 'totalGreenPct' },
      ]);
    }

    blank7();
    blank7();
    const sigTitleRow = summaryRows.length;
    rowHeights[sigTitleRow] = 24;
    summaryRows.push([
      { value: 'ผู้จัดทำรายงาน', style: 'signatureBold' },
      { value: '', style: 'signatureBold' },
      { value: 'ผู้ตรวจสอบ', style: 'signatureBold' },
      { value: '', style: 'signatureBold' },
      { value: 'ผู้อนุมัติ (ผู้จัดการ)', style: 'signatureBold' },
      { value: '', style: 'signatureBold' },
      { value: '', style: 'signatureBold' },
    ]);
    merges.push(
      { s: { r: sigTitleRow, c: 0 }, e: { r: sigTitleRow, c: 1 } },
      { s: { r: sigTitleRow, c: 2 }, e: { r: sigTitleRow, c: 3 } },
      { s: { r: sigTitleRow, c: 4 }, e: { r: sigTitleRow, c: 6 } },
    );
    blank7();
    const sigLineRow = summaryRows.length;
    summaryRows.push([
      { value: 'ลงชื่อ ........................................', style: 'signature' },
      { value: '', style: 'signature' },
      { value: 'ลงชื่อ ........................................', style: 'signature' },
      { value: '', style: 'signature' },
      { value: 'ลงชื่อ ........................................', style: 'signature' },
      { value: '', style: 'signature' },
      { value: '', style: 'signature' },
    ]);
    merges.push(
      { s: { r: sigLineRow, c: 0 }, e: { r: sigLineRow, c: 1 } },
      { s: { r: sigLineRow, c: 2 }, e: { r: sigLineRow, c: 3 } },
      { s: { r: sigLineRow, c: 4 }, e: { r: sigLineRow, c: 6 } },
    );
    const sigDateRow = summaryRows.length;
    summaryRows.push([
      { value: `( ${user.name} )  วันที่ ...../...../.....`, style: 'signature' },
      { value: '', style: 'signature' },
      { value: '( .................................... )  วันที่ ...../...../.....', style: 'signature' },
      { value: '', style: 'signature' },
      { value: '( .................................... )  วันที่ ...../...../.....', style: 'signature' },
      { value: '', style: 'signature' },
      { value: '', style: 'signature' },
    ]);
    merges.push(
      { s: { r: sigDateRow, c: 0 }, e: { r: sigDateRow, c: 1 } },
      { s: { r: sigDateRow, c: 2 }, e: { r: sigDateRow, c: 3 } },
      { s: { r: sigDateRow, c: 4 }, e: { r: sigDateRow, c: 6 } },
    );

    const moveMerges = [
      { s: { r: 0, c: 0 }, e: { r: 0, c: 8 } },
      { s: { r: 1, c: 0 }, e: { r: 1, c: 8 } },
    ];
    const moveRows: XlsxCell[][] = [
      Array.from({ length: 9 }, (_, i) => ({
        value: i === 0 ? `A&C Foods Supply — รายงานประวัติความเคลื่อนไหววัสดุ (${scopeLabel})` : '',
        style: 'titleBlue',
      })),
      Array.from({ length: 9 }, (_, i) => ({
        value: i === 0 ? `วันที่ออกรายงาน: ${dateThai} · ${rangeLabel} · ทั้งหมด ${moves.length} รายการ` : '',
        style: 'subtitleBar',
      })),
      [
        { value: 'วัน-เวลา', style: 'headerBlue' },
        { value: 'รายการ', style: 'headerBlue' },
        { value: 'ประเภทวัสดุ', style: 'headerBlue' },
        { value: 'รหัสงาน', style: 'headerBlue' },
        { value: 'ต้นทาง', style: 'headerBlue' },
        { value: 'ปลายทาง', style: 'headerBlue' },
        { value: 'จำนวน (ใบ)', style: 'headerBlue' },
        { value: 'ผู้ดำเนินการ', style: 'headerBlue' },
        { value: 'หมายเหตุ', style: 'headerBlue' },
      ],
      ...moves.map((m) => [
        { value: formatThaiDateTime(m.at), style: 'center' as const },
        { value: m.type, style: 'center' as const },
        { value: m.basketTypeName || m.basketTypeId, style: 'center' as const },
        { value: m.transferId || '-', style: 'center' as const },
        { value: m.fromWarehouseName },
        { value: m.toWarehouseName || '-' },
        { value: m.qty, style: 'numCenter' as const },
        { value: m.actorName },
        { value: m.note || '' },
      ]),
    ];

    const isBw = c.req.query('bw') === '1' || c.req.query('theme') === 'bw';
    const sheets: XlsxSheetInput[] = [
      {
        name: 'สต็อกวัสดุหมุนเวียน',
        colWidths: [27, 14, 14, 12, 12, 15, 12],
        rowHeights,
        rows: summaryRows,
        merges,
        pageSetup: { printTitleRows: 5 },
      },
    ];
    if (hasMultipleTypes) {
      const typeRows: XlsxCell[][] = [
        [
          { value: `A&C Foods Supply — ยอดวัสดุแยกตามประเภทและสถานะ (${scopeLabel})`, style: 'titleBlue' },
          ...Array.from({ length: 6 }, () => ({ value: '', style: 'titleBlue' as const })),
        ],
        [
          { value: `วันที่ออกรายงาน: ${dateThai} · ผู้จัดทำ: ${user.name}`, style: 'subtitleBar' },
          ...Array.from({ length: 6 }, () => ({ value: '', style: 'subtitleBar' as const })),
        ],
        [
          { value: 'คลังสินค้า', style: 'headerBlue' },
          { value: 'ประเภทวัสดุ', style: 'headerBlue' },
          { value: `${bucketLabels.inUse} (ใบ)`, style: 'headerBlue' },
          { value: `${bucketLabels.empty} (ใบ)`, style: 'headerBlue' },
          { value: `${bucketLabels.damaged} (ใบ)`, style: 'headerBlue' },
          { value: `${bucketLabels.destroy} (ใบ)`, style: 'headerBlue' },
          { value: 'รวมทั้งหมด (ใบ)', style: 'headerBlue' },
        ],
      ];
      for (const w of filteredWh) {
        for (const bt of w.byType || []) {
          const rNum = typeRows.length + 1;
          typeRows.push([
            { value: w.name, style: 'bold' },
            { value: bt.basketTypeName, style: 'bold' },
            { value: bt.inUse, style: 'inUseOrange' },
            { value: bt.empty, style: 'emptySky' },
            { value: bt.damaged, style: 'damagedYellow' },
            { value: bt.destroy, style: 'destroyGray' },
            { value: bt.total, formula: `SUM(C${rNum}:F${rNum})`, style: 'numCenter' },
          ]);
        }
      }
      sheets.push({
        name: 'แยกตามประเภทวัสดุ',
        colWidths: [24, 22, 15, 15, 14, 14, 15],
        rowHeights: { 0: 32, 1: 23, 2: 26 },
        rows: typeRows,
        merges: [
          { s: { r: 0, c: 0 }, e: { r: 0, c: 6 } },
          { s: { r: 1, c: 0 }, e: { r: 1, c: 6 } },
        ],
        pageSetup: { printTitleRows: 3 },
      });
    }
    sheets.push({
      name: 'ความเคลื่อนไหว',
      colWidths: [18, 15, 18, 12, 17, 17, 11, 16, 28],
      rowHeights: { 0: 32, 1: 23, 2: 26 },
      rows: moveRows,
      merges: moveMerges,
      pageSetup: { orientation: 'landscape', printTitleRows: 3 },
    });

    const xlsx = buildXlsxBytes(sheets, { monochrome: isBw });
    return new Response(xlsx as unknown as BodyInit, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="ac-basket-report${isBw ? '-BW' : ''}-${stamp}.xlsx"`,
      },
    });
  }

  return c.json({ cards, movements: moves });
});

reportRoutes.get('/reports/daily-snapshots', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const user = c.get('user');
  const scopedWh = getScopedWarehouseId(user);
  const wh = c.req.query('warehouse') || scopedWh || 'ALL';
  if (scopedWh && wh !== scopedWh) {
    return c.json({ error: 'ไม่มีสิทธิ์ดูข้อมูลสรุปรายวันของคลังอื่น' }, 403);
  }
  const rows = await c.env.DB.prepare(
    `SELECT snapshot_date, warehouse_id, warehouse_name, in_use, empty, damaged, destroy, in_transit, in_review, total
     FROM daily_stock_snapshots
     WHERE warehouse_id = ?
     ORDER BY snapshot_date DESC`,
  )
    .bind(wh)
    .all<{
      snapshot_date: string;
      warehouse_id: string;
      warehouse_name: string;
      in_use: number;
      empty: number;
      damaged: number;
      destroy: number;
      in_transit: number;
      in_review: number;
      total: number;
    }>();

  const snapshots = (rows.results || []).map((r) => ({
    snapshotDate: r.snapshot_date,
    warehouseId: r.warehouse_id,
    warehouseName: r.warehouse_name,
    inUse: r.in_use,
    empty: r.empty,
    damaged: r.damaged,
    destroy: r.destroy,
    inTransit: r.in_transit,
    inReview: r.in_review,
    total: r.total,
  }));
  return c.json({ snapshots });
});
