import {
  BasketTypeDto,
  Bucket,
  BucketLabelsMap,
  DEFAULT_BASKET_TYPE_ID,
  PhotoKind,
  PhotoRefDto,
  TotalsDto,
  TransferDto,
  TransferResolution,
  TransferStatus,
  WAREHOUSE_PALETTE,
  WarehouseDto,
  WarehouseTypeStockDto,
} from '../../shared/types';

export const BUCKET_COL: Record<Bucket, string> = {
  inUse: 'in_use',
  empty: 'empty',
  damaged: 'damaged',
  destroy: 'destroy',
};

export interface WarehouseRow {
  id: string;
  name: string;
  color_hex: string;
  in_use: number;
  empty: number;
  damaged: number;
  destroy: number;
  is_active: number;
  version: number;
}

export interface BasketTypeRow {
  id: string;
  code: string;
  name: string;
  color_hex: string;
  sort_order: number;
  is_active: number;
  label_in_use?: string | null;
  label_empty?: string | null;
  label_damaged?: string | null;
  label_destroy?: string | null;
}

export interface WarehouseBasketStockRow {
  warehouse_id: string;
  basket_type_id: string;
  in_use: number;
  empty: number;
  damaged: number;
  destroy: number;
  version: number;
}

export function extractRowBucketLabels(row: {
  label_in_use?: string | null;
  label_empty?: string | null;
  label_damaged?: string | null;
  label_destroy?: string | null;
} | null | undefined): Partial<BucketLabelsMap> | null {
  if (!row) return null;
  const inUse = row.label_in_use?.trim() || undefined;
  const empty = row.label_empty?.trim() || undefined;
  const damaged = row.label_damaged?.trim() || undefined;
  const destroy = row.label_destroy?.trim() || undefined;
  if (!inUse && !empty && !damaged && !destroy) return null;
  return {
    ...(inUse ? { inUse } : {}),
    ...(empty ? { empty } : {}),
    ...(damaged ? { damaged } : {}),
    ...(destroy ? { destroy } : {}),
  };
}

export function mapBasketType(row: BasketTypeRow): BasketTypeDto {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    colorHex: row.color_hex,
    sortOrder: row.sort_order,
    isActive: row.is_active === 1,
    bucketLabels: extractRowBucketLabels(row),
  };
}

export function mapWarehouse(row: WarehouseRow): WarehouseDto {
  return {
    id: row.id,
    name: row.name,
    colorHex: row.color_hex,
    inUse: row.in_use,
    empty: row.empty,
    damaged: row.damaged,
    destroy: row.destroy,
    total: row.in_use + row.empty + row.damaged + row.destroy,
    isActive: row.is_active === 1,
  };
}

export async function getBasketTypeMap(db: D1Database): Promise<Map<string, BasketTypeDto>> {
  const rows = await db.prepare('SELECT * FROM basket_types ORDER BY sort_order ASC, created_at ASC').all<BasketTypeRow>();
  return new Map((rows.results || []).map((r) => [r.id, mapBasketType(r)]));
}

export async function getActiveBasketTypes(db: D1Database): Promise<BasketTypeDto[]> {
  const rows = await db
    .prepare('SELECT * FROM basket_types WHERE is_active = 1 ORDER BY sort_order ASC, created_at ASC')
    .all<BasketTypeRow>();
  return (rows.results || []).map(mapBasketType);
}

export async function hydrateWarehousesWithTypes(
  db: D1Database,
  rawList: WarehouseRow[],
  opts: {
    basketTypeId?: string | null;
    maskDriver?: boolean;
    incoming?: Map<string, number>;
    outgoing?: Map<string, number>;
  } = {},
): Promise<WarehouseDto[]> {
  if (rawList.length === 0) return [];
  const filterType = opts.basketTypeId && opts.basketTypeId !== 'all' ? opts.basketTypeId : null;
  const stockQuery =
    rawList.length <= 20
      ? db
          .prepare(`SELECT * FROM warehouse_basket_stocks WHERE warehouse_id IN (${rawList.map(() => '?').join(',')})`)
          .bind(...rawList.map((r) => r.id))
      : db.prepare('SELECT * FROM warehouse_basket_stocks');

  const [btRes, stockRes] = await db.batch([
    db.prepare('SELECT * FROM basket_types ORDER BY sort_order ASC, created_at ASC'),
    stockQuery,
  ]);
  const allTypes = ((btRes.results || []) as BasketTypeRow[]).map(mapBasketType);
  const stockByWhType = new Map<string, WarehouseBasketStockRow>();
  for (const s of (stockRes.results || []) as WarehouseBasketStockRow[]) {
    stockByWhType.set(`${s.warehouse_id}::${s.basket_type_id}`, s);
  }

  return rawList.map((raw) => {
    const byType: WarehouseTypeStockDto[] = [];
    for (const bt of allTypes) {
      const st = stockByWhType.get(`${raw.id}::${bt.id}`);
      const inUse = Number(st?.in_use ?? 0);
      const empty = opts.maskDriver ? 0 : Number(st?.empty ?? 0);
      const damaged = opts.maskDriver ? 0 : Number(st?.damaged ?? 0);
      const destroy = opts.maskDriver ? 0 : Number(st?.destroy ?? 0);
      const total = inUse + empty + damaged + destroy;
      if (!bt.isActive && total === 0 && bt.id !== filterType) continue;
      byType.push({
        basketTypeId: bt.id,
        basketTypeCode: bt.code,
        basketTypeName: bt.name,
        basketTypeColor: bt.colorHex,
        inUse,
        empty,
        damaged,
        destroy,
        total,
        version: st?.version,
        bucketLabels: bt.bucketLabels ?? null,
      });
    }

    let inUse = raw.in_use;
    let empty = opts.maskDriver ? 0 : raw.empty;
    let damaged = opts.maskDriver ? 0 : raw.damaged;
    let destroy = opts.maskDriver ? 0 : raw.destroy;

    if (filterType) {
      const matched = byType.find((x) => x.basketTypeId === filterType);
      inUse = matched?.inUse ?? 0;
      empty = opts.maskDriver ? 0 : (matched?.empty ?? 0);
      damaged = opts.maskDriver ? 0 : (matched?.damaged ?? 0);
      destroy = opts.maskDriver ? 0 : (matched?.destroy ?? 0);
    }

    return {
      id: raw.id,
      name: raw.name,
      colorHex: raw.color_hex,
      inUse,
      empty,
      damaged,
      destroy,
      total: inUse + empty + damaged + destroy,
      isActive: raw.is_active === 1,
      version: raw.version,
      incomingQty: opts.maskDriver ? 0 : (opts.incoming?.get(raw.id) ?? 0),
      outgoingQty: opts.maskDriver ? 0 : (opts.outgoing?.get(raw.id) ?? 0),
      byType,
    };
  });
}

export async function nextTransferId(db: D1Database): Promise<string> {
  await db.prepare("INSERT OR IGNORE INTO sequences (name, val) VALUES ('transfer', 0)").run();
  const res = await db
    .prepare("UPDATE sequences SET val = val + 1 WHERE name = 'transfer' RETURNING val")
    .first<{ val: number }>();
  const n = res?.val ?? (Date.now() % 100000);
  return `T-${String(n).padStart(4, '0')}`;
}

export function pickWarehouseColor(index: number): string {
  return WAREHOUSE_PALETTE[index % WAREHOUSE_PALETTE.length];
}

export async function getWarehouseMap(db: D1Database): Promise<Map<string, string>> {
  const rows = await db.prepare('SELECT id, name FROM warehouses').all<{ id: string; name: string }>();
  return new Map((rows.results || []).map((w) => [w.id, w.name]));
}

export function chunkArray<T>(items: T[], chunkSize = 75): T[][] {
  if (items.length === 0) return [];
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize));
  }
  return chunks;
}

export async function loadPhotosByTransferIds(
  db: D1Database,
  transferIds: string[],
): Promise<Map<string, PhotoRefDto[]>> {
  const map = new Map<string, PhotoRefDto[]>();
  const uniqueIds = Array.from(new Set(transferIds));
  if (uniqueIds.length === 0) return map;

  const chunks = chunkArray(uniqueIds, 75);
  const stmts = chunks.map((chunk) => {
    const placeholders = chunk.map(() => '?').join(',');
    return db
      .prepare(
        `SELECT id, transfer_id, kind, storage_provider, taken_at
         FROM photos
         WHERE transfer_id IN (${placeholders})
         ORDER BY taken_at ASC`,
      )
      .bind(...chunk);
  });

  const batchResults = await db.batch(stmts);
  for (const res of batchResults) {
    for (const r of (res.results || []) as {
      id: string;
      transfer_id: string;
      kind: PhotoKind;
      storage_provider: 'r2' | 'gdrive' | 'd1_pending';
      taken_at: number;
    }[]) {
      const list = map.get(r.transfer_id) ?? [];
      list.push({
        id: r.id,
        kind: r.kind,
        url: `/api/photos/${encodeURIComponent(r.id)}`,
        storageProvider: r.storage_provider,
        takenAt: r.taken_at,
      });
      map.set(r.transfer_id, list);
    }
  }
  return map;
}

export interface TransferRow {
  id: string;
  from_warehouse_id: string;
  to_warehouse_id: string | null;
  vehicle_id: string | null;
  vehicle_label: string;
  driver_id: string;
  driver_name: string;
  bucket: 'inUse' | 'empty';
  basket_type_id?: string | null;
  status: TransferStatus;
  pick_qty: number;
  deliv_qty: number | null;
  recv_qty: number | null;
  recv_by_name: string | null;
  recv_note: string;
  notify_driver: number;
  driver_ack: number;
  resolution: TransferResolution | null;
  resolution_note: string;
  resolved_by_name: string | null;
  cancel_reason: string | null;
  cancelled_by_name: string | null;
  cancelled_at: number | null;
  deliver_idempotency_key?: string | null;
  receive_idempotency_key?: string | null;
  created_at: number;
  delivered_at: number | null;
  received_at: number | null;
  resolved_at: number | null;
}

export async function hydrateTransfers(db: D1Database, rows: TransferRow[]): Promise<TransferDto[]> {
  if (rows.length === 0) return [];
  const [whMap, btMap, photoMap] = await Promise.all([
    getWarehouseMap(db),
    getBasketTypeMap(db),
    loadPhotosByTransferIds(
      db,
      rows.map((r) => r.id),
    ),
  ]);

  return rows.map((r) => {
    const photos = photoMap.get(r.id) ?? [];
    const btId = r.basket_type_id || DEFAULT_BASKET_TYPE_ID;
    const bt = btMap.get(btId);
    return {
      id: r.id,
      fromWarehouseId: r.from_warehouse_id,
      fromWarehouseName: whMap.get(r.from_warehouse_id) ?? r.from_warehouse_id,
      toWarehouseId: r.to_warehouse_id,
      toWarehouseName: r.to_warehouse_id ? (whMap.get(r.to_warehouse_id) ?? r.to_warehouse_id) : null,
      vehicleId: r.vehicle_id,
      vehicleLabel: r.vehicle_label,
      driverId: r.driver_id,
      driverName: r.driver_name,
      bucket: r.bucket,
      basketTypeId: btId,
      basketTypeName: bt?.name ?? btId,
      basketTypeColor: bt?.colorHex ?? '#1d4ed8',
      status: r.status,
      pickQty: r.pick_qty,
      delivQty: r.deliv_qty,
      recvQty: r.recv_qty,
      recvByName: r.recv_by_name,
      recvNote: r.recv_note || '',
      notifyDriver: r.notify_driver === 1,
      driverAck: r.driver_ack === 1,
      resolution: r.resolution,
      resolutionNote: r.resolution_note || '',
      resolvedByName: r.resolved_by_name,
      cancelReason: r.cancel_reason || '',
      cancelledByName: r.cancelled_by_name ?? null,
      cancelledAt: r.cancelled_at ?? null,
      createdAt: r.created_at,
      deliveredAt: r.delivered_at,
      receivedAt: r.received_at,
      resolvedAt: r.resolved_at,
      pickPhotos: photos.filter((p) => p.kind === 'pick'),
      deliverPhotos: photos.filter((p) => p.kind === 'deliver'),
      receivePhotos: photos.filter((p) => p.kind === 'receive'),
    };
  });
}

export async function computeTotals(
  db: D1Database,
  scopedWhId?: string | null,
  basketTypeId?: string | null,
): Promise<TotalsDto> {
  const btFilter = basketTypeId && basketTypeId !== 'all' ? basketTypeId : null;
  const whStmt = btFilter
    ? scopedWhId
      ? db
          .prepare(
            `SELECT
              COALESCE(SUM(s.in_use), 0) AS in_use,
              COALESCE(SUM(s.empty), 0) AS empty,
              COALESCE(SUM(s.damaged), 0) AS damaged,
              COALESCE(SUM(s.destroy), 0) AS destroy
             FROM warehouse_basket_stocks s
             JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
             WHERE s.warehouse_id = ? AND s.basket_type_id = ?`,
          )
          .bind(scopedWhId, btFilter)
      : db
          .prepare(
            `SELECT
              COALESCE(SUM(s.in_use), 0) AS in_use,
              COALESCE(SUM(s.empty), 0) AS empty,
              COALESCE(SUM(s.damaged), 0) AS damaged,
              COALESCE(SUM(s.destroy), 0) AS destroy
             FROM warehouse_basket_stocks s
             JOIN warehouses w ON w.id = s.warehouse_id AND w.is_active = 1
             WHERE s.basket_type_id = ?`,
          )
          .bind(btFilter)
    : scopedWhId
      ? db
          .prepare(
            `SELECT
              COALESCE(SUM(in_use), 0) AS in_use,
              COALESCE(SUM(empty), 0) AS empty,
              COALESCE(SUM(damaged), 0) AS damaged,
              COALESCE(SUM(destroy), 0) AS destroy
             FROM warehouses WHERE id = ? AND is_active = 1`,
          )
          .bind(scopedWhId)
      : db.prepare(
          `SELECT
            COALESCE(SUM(in_use), 0) AS in_use,
            COALESCE(SUM(empty), 0) AS empty,
            COALESCE(SUM(damaged), 0) AS damaged,
            COALESCE(SUM(destroy), 0) AS destroy
           FROM warehouses WHERE is_active = 1`,
        );

  const trWhere = btFilter
    ? "WHERE status IN ('transit', 'mgr', 'diff') AND basket_type_id = ?"
    : "WHERE status IN ('transit', 'mgr', 'diff')";
  const trStmt = scopedWhId
    ? db
        .prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN (status = 'transit' AND (from_warehouse_id = ? OR to_warehouse_id = ? OR to_warehouse_id IS NULL)) OR (status = 'mgr' AND (from_warehouse_id = ? OR to_warehouse_id = ?)) THEN pick_qty ELSE 0 END), 0) AS transit,
            COALESCE(SUM(CASE WHEN status = 'diff' AND to_warehouse_id = ? THEN pick_qty - COALESCE(recv_qty, 0) ELSE 0 END), 0) AS review,
            COALESCE(SUM(CASE WHEN status = 'mgr' AND to_warehouse_id = ? THEN 1 ELSE 0 END), 0) AS pending_receive_count,
            COALESCE(SUM(CASE WHEN status = 'diff' AND to_warehouse_id = ? THEN 1 ELSE 0 END), 0) AS diff_count
           FROM transfers ${trWhere}`,
        )
        .bind(
          ...(btFilter
            ? [scopedWhId, scopedWhId, scopedWhId, scopedWhId, scopedWhId, scopedWhId, scopedWhId, btFilter]
            : [scopedWhId, scopedWhId, scopedWhId, scopedWhId, scopedWhId, scopedWhId, scopedWhId]),
        )
    : db
        .prepare(
          `SELECT
            COALESCE(SUM(CASE WHEN status IN ('transit', 'mgr') THEN pick_qty ELSE 0 END), 0) AS transit,
            COALESCE(SUM(CASE WHEN status = 'diff' THEN pick_qty - COALESCE(recv_qty, 0) ELSE 0 END), 0) AS review,
            COALESCE(SUM(CASE WHEN status = 'mgr' THEN 1 ELSE 0 END), 0) AS pending_receive_count,
            COALESCE(SUM(CASE WHEN status = 'diff' THEN 1 ELSE 0 END), 0) AS diff_count
           FROM transfers ${trWhere}`,
        )
        .bind(...(btFilter ? [btFilter] : []));

  const [whBatch, trBatch] = await db.batch([whStmt, trStmt]);
  const whAgg = whBatch.results?.[0] as
    | { in_use: number; empty: number; damaged: number; destroy: number }
    | undefined;
  const trAgg = trBatch.results?.[0] as
    | { transit: number; review: number; pending_receive_count: number; diff_count: number }
    | undefined;

  const inUse = Number(whAgg?.in_use ?? 0);
  const empty = Number(whAgg?.empty ?? 0);
  const damaged = Number(whAgg?.damaged ?? 0);
  const destroy = Number(whAgg?.destroy ?? 0);
  const transit = Number(trAgg?.transit ?? 0);
  const review = Number(trAgg?.review ?? 0);

  return {
    inUse,
    empty,
    damaged,
    destroy,
    transit,
    review,
    total: inUse + empty + damaged + destroy + transit + review,
    pendingReceiveCount: Number(trAgg?.pending_receive_count ?? 0),
    diffCount: Number(trAgg?.diff_count ?? 0),
  };
}

export function bangkokDateParts(ms = Date.now()): { date: string; month: string; stamp: string } {
  const shifted = new Date(ms + 7 * 60 * 60 * 1000);
  const y = shifted.getUTCFullYear();
  const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const d = String(shifted.getUTCDate()).padStart(2, '0');
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return {
    date: `${y}-${m}-${d}`,
    month: `${y}-${m}`,
    stamp: `${y}-${m}-${d}_${hh}${mm}`,
  };
}
