import type {
  AdjustmentReportDto,
  AuditLogDto,
  BackupRunDto,
  BasketTypeDto,
  Bucket,
  BucketLabelsMap,
  ConsumableDto,
  ConsumableRequisitionDto,
  ConsumableStockLogDto,
  ConsumableWarehouseStockDto,
  ConsumableWarehouseUsageRowDto,
  DailySnapshotDto,
  MovementDto,
  MovementTabFilter,
  PhotoKind,
  Role,
  STOCK_CARD_COLORS,
  StockCardPerTypeRow,
  SystemSettingsDto,
  TotalsDto,
  TransferDto,
  TransferResolution,
  UserPublic,
  VehicleDto,
  WarehouseDto,
} from '@shared/types';
import { listOfflineJobs, removeOfflineJob, updateOfflineJob } from './offline';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...init?.headers,
    },
  });
  const text = await res.text();
  let json: { error?: string } & Record<string, unknown> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    // non-json response
  }
  if (!res.ok) {
    const errorsText =
      Array.isArray(json.errors) && json.errors.length > 0 ? json.errors.map(String).join(', ') : '';
    const errMsgText = typeof json.errorMessage === 'string' ? json.errorMessage : '';
    throw new ApiError(res.status, json.error || errorsText || errMsgText || `เกิดข้อผิดพลาด (${res.status})`);
  }
  return json as T;
}

export interface StockCardDto {
  name: string;
  date: string;
  rows: { label: string; value: number; key: keyof typeof STOCK_CARD_COLORS; unit?: string }[];
  perType?: StockCardPerTypeRow[];
}

export const api = {
  me: () => req<{ user: UserPublic; settings: SystemSettingsDto }>('/api/auth/me'),
  login: (username: string, password: string) =>
    req<{ user: UserPublic; settings: SystemSettingsDto }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => req<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  changePassword: (currentPassword: string, newPassword: string) =>
    req<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),
  updateMyProfile: (payload: {
    name: string;
    username: string;
    currentPassword?: string;
    newPassword?: string;
  }) =>
    req<{ ok: boolean; user: UserPublic }>('/api/auth/me/profile', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  switchStaffWarehouse: (warehouseId: string) =>
    req<{ ok: boolean; lastWarehouseId: string }>('/api/auth/me/warehouse', {
      method: 'PATCH',
      body: JSON.stringify({ warehouseId }),
    }),

  uploadPhoto: async (blob: Blob, kind: PhotoKind) => {
    const fd = new FormData();
    fd.append('kind', kind);
    fd.append('file', blob, `${kind}-${Date.now()}.jpg`);
    return req<{ id: string; url: string; storageProvider: string }>('/api/uploads', {
      method: 'POST',
      body: fd,
    });
  },

  getBasketTypes: (opts?: { all?: boolean; includeTotals?: boolean }) => {
    const q = new URLSearchParams();
    if (opts?.all) q.set('all', '1');
    if (opts?.includeTotals) q.set('includeTotals', '1');
    const qs = q.toString();
    return req<{ basketTypes: BasketTypeDto[] }>(`/api/basket-types${qs ? `?${qs}` : ''}`);
  },
  createBasketType: (payload: {
    name: string;
    code?: string;
    colorHex?: string;
    bucketLabels?: Partial<Record<Bucket, string | null>> | null;
  }) =>
    req<{ basketType: BasketTypeDto }>('/api/basket-types', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBasketType: (
    id: string,
    payload: {
      name?: string;
      code?: string;
      colorHex?: string;
      sortOrder?: number;
      isActive?: boolean;
      bucketLabels?: Partial<Record<Bucket, string | null>> | null;
    },
  ) =>
    req<{ basketType: BasketTypeDto }>(`/api/basket-types/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteBasketType: (id: string, reason?: string) =>
    req<{ ok: boolean }>(`/api/basket-types/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      ...(reason ? { body: JSON.stringify({ reason }) } : {}),
    }),

  getConsumables: (opts?: {
    all?: boolean;
    includeStats?: boolean;
    warehouseId?: string;
    from?: string;
    to?: string;
  }) => {
    const q = new URLSearchParams();
    if (opts?.all) q.set('all', '1');
    if (opts?.includeStats) q.set('includeStats', '1');
    if (opts?.warehouseId && opts.warehouseId !== 'all') q.set('warehouseId', opts.warehouseId);
    if (opts?.from) q.set('from', opts.from);
    if (opts?.to) q.set('to', opts.to);
    const qs = q.toString();
    return req<{ consumables: ConsumableDto[] }>(`/api/consumables${qs ? `?${qs}` : ''}`);
  },
  createConsumable: (payload: {
    name: string;
    code?: string;
    unit: string;
    unitPrice: number;
    piecesPerUnit?: number;
    pieceUnit?: string;
    stockQty?: number;
    minStock?: number;
    enforceStock?: boolean;
    note?: string;
  }) =>
    req<{ consumable: ConsumableDto }>('/api/consumables', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateConsumable: (
    id: string,
    payload: {
      name?: string;
      code?: string;
      unit?: string;
      unitPrice?: number;
      piecesPerUnit?: number;
      pieceUnit?: string;
      minStock?: number;
      enforceStock?: boolean;
      note?: string;
      isActive?: boolean;
      sortOrder?: number;
    },
  ) =>
    req<{ consumable: ConsumableDto }>(`/api/consumables/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  adjustConsumableStock: (
    id: string,
    payload: {
      mode: 'in' | 'set';
      qty: number;
      unitPrice?: number;
      note?: string;
      expectedUpdatedAt?: number;
    },
  ) =>
    req<{ consumable: ConsumableDto }>(`/api/consumables/${encodeURIComponent(id)}/stock`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteConsumable: (id: string, reason?: string) =>
    req<{ ok: boolean }>(`/api/consumables/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      ...(reason ? { body: JSON.stringify({ reason }) } : {}),
    }),
  getConsumableWarehouseStocks: () =>
    req<{
      stocks: ConsumableWarehouseStockDto[];
      warehouses: { id: string; name: string; colorHex: string }[];
    }>('/api/consumables/warehouse-stocks'),
  changeConsumableWarehouseStock: (
    id: string,
    payload: {
      warehouseId: string;
      action: 'in' | 'adjust' | 'missing' | 'allocate';
      qty: number;
      version?: number;
      note?: string;
      idempotencyKey?: string;
    },
  ) =>
    req<{ ok: boolean; deduplicated?: boolean }>(`/api/consumables/${encodeURIComponent(id)}/warehouse-stock`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getConsumableStockLogs: (
    consumableId?: string,
    limit: number | 'all' = 'all',
    filters?: {
      from?: string;
      to?: string;
      kind?: string;
      warehouseId?: string;
      search?: string;
      actorId?: string;
      offset?: number;
    },
  ) => {
    const q = new URLSearchParams();
    if (limit === 'all') {
      q.set('all', '1');
      q.set('limit', 'all');
    } else {
      q.set('limit', String(limit));
    }
    if (consumableId && consumableId !== 'all') q.set('consumableId', consumableId);
    for (const [k, v] of Object.entries(filters ?? {})) {
      if (v !== undefined && v !== '') q.set(k, String(v));
    }
    return req<{ logs: ConsumableStockLogDto[]; hasMore: boolean }>(`/api/consumables/stock-logs?${q}`);
  },
  getConsumableRequisitions: (params?: {
    warehouseId?: string;
    consumableId?: string;
    actorId?: string;
    from?: string;
    to?: string;
    status?: string;
    offset?: number;
    search?: string;
    limit?: number | 'all';
    all?: boolean;
  }) => {
    const q = new URLSearchParams();
    if (params?.warehouseId && params.warehouseId !== 'all') q.set('warehouseId', params.warehouseId);
    if (params?.consumableId && params.consumableId !== 'all') q.set('consumableId', params.consumableId);
    if (params?.actorId && params.actorId !== 'all') q.set('actorId', params.actorId);
    if (params?.from) q.set('from', params.from);
    if (params?.to) q.set('to', params.to);
    if (params?.status) q.set('status', params.status);
    if (params?.offset) q.set('offset', String(params.offset));
    if (params?.search) q.set('search', params.search);
    if (params?.all) q.set('all', '1');
    if (params?.limit) q.set('limit', String(params.limit));
    const qs = q.toString();
    return req<{
      requisitions: ConsumableRequisitionDto[];
      summary?: {
        activeItemsCount: number;
        lowStockCount: number;
        totalStockValue: number;
        requisitionsCount: number;
        totalUsedQty: number;
        totalUsedAmount: number;
      } | null;
      hasMore?: boolean;
    }>(`/api/consumables/requisitions${qs ? `?${qs}` : ''}`);
  },
  createConsumableRequisition: (payload: {
    warehouseId: string;
    vehicleId?: string | null;
    items: { consumableId: string; qty: number; withdrawUnit?: string }[];
    note?: string;
    photoIds: string[];
    idempotencyKey?: string;
  }) =>
    req<{ requisition: ConsumableRequisitionDto; deduplicated?: boolean }>('/api/consumables/requisitions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  cancelConsumableRequisition: (id: string, reason: string) =>
    req<{ requisition: ConsumableRequisitionDto }>(`/api/consumables/requisitions/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  deleteConsumableRequisition: (id: string, reason: string) =>
    req<{ ok: boolean }>(`/api/consumables/requisitions/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    }),
  deleteConsumableStockLog: (id: string, reason: string) =>
    req<{ ok: boolean }>(`/api/consumables/stock-logs/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    }),
  getConsumableUsage: (params: {
    groupBy: 'warehouse' | 'actor' | 'item' | 'month';
    warehouseId?: string;
    consumableId?: string;
    actorId?: string;
    status?: string;
    search?: string;
    from?: string;
    to?: string;
  }) => {
    const q = new URLSearchParams({ groupBy: params.groupBy });
    if (params.warehouseId) q.set('warehouseId', params.warehouseId);
    if (params.consumableId) q.set('consumableId', params.consumableId);
    if (params.actorId && params.actorId !== 'all') q.set('actorId', params.actorId);
    if (params.status && params.status !== 'all') q.set('status', params.status);
    if (params.search && params.search.trim()) q.set('search', params.search.trim());
    if (params.from) q.set('from', params.from);
    if (params.to) q.set('to', params.to);
    return req<{ rows: ConsumableWarehouseUsageRowDto[]; actors?: { id: string; name: string }[] }>(
      `/api/consumables/warehouse-usage?${q}`,
    );
  },

  getDashboardSummary: (basketTypeId?: string) => {
    const qs = basketTypeId && basketTypeId !== 'all' ? `?basketTypeId=${encodeURIComponent(basketTypeId)}` : '';
    return req<{ totals: TotalsDto | null; warehouses: WarehouseDto[]; basketTypes?: BasketTypeDto[] }>(
      `/api/dashboard/summary${qs}`,
    );
  },
  getWarehouses: (opts?: string | { basketTypeId?: string; all?: boolean }) => {
    const o = typeof opts === 'string' ? { basketTypeId: opts } : opts || {};
    const q = new URLSearchParams();
    if (o.basketTypeId && o.basketTypeId !== 'all') q.set('basketTypeId', o.basketTypeId);
    if (o.all) q.set('all', '1');
    const qs = q.toString();
    return req<{ warehouses: WarehouseDto[] }>(`/api/warehouses${qs ? `?${qs}` : ''}`);
  },
  getWarehouseSummary: (id: string, basketTypeId?: string) => {
    const qs = basketTypeId && basketTypeId !== 'all' ? `?basketTypeId=${encodeURIComponent(basketTypeId)}` : '';
    return req<{ warehouse: WarehouseDto; diffCount: number }>(
      `/api/warehouses/${encodeURIComponent(id)}/summary${qs}`,
    );
  },
  createWarehouse: (name: string, initialEmpty: number, basketTypeId?: string, colorHex?: string) =>
    req<{ warehouse: WarehouseDto }>('/api/warehouses', {
      method: 'POST',
      body: JSON.stringify({ name, initialEmpty, basketTypeId, colorHex }),
    }),
  updateWarehouse: (id: string, payload: { name?: string; colorHex?: string }) =>
    req<{ ok: boolean; name: string; colorHex: string }>(`/api/warehouses/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  renameWarehouse: (id: string, name: string) =>
    req<{ ok: boolean; name: string; colorHex: string }>(`/api/warehouses/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }),
  updateBucketLabels: (labels: BucketLabelsMap) =>
    req<{ settings: SystemSettingsDto }>('/api/warehouses/settings/bucket-labels', {
      method: 'PATCH',
      body: JSON.stringify(labels),
    }),
  deactivateWarehouse: (id: string) =>
    req<{ ok: boolean }>(`/api/warehouses/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  reactivateWarehouse: (id: string) =>
    req<{ ok: boolean; warehouse: WarehouseDto }>(`/api/warehouses/${encodeURIComponent(id)}/reactivate`, {
      method: 'POST',
    }),
  moveBucket: (
    id: string,
    fromBucket: Bucket,
    toBucket: Bucket,
    qty: number,
    note: string,
    idempotencyKey?: string,
    basketTypeId?: string,
  ) =>
    req<{ warehouse: WarehouseDto }>(`/api/warehouses/${encodeURIComponent(id)}/bucket-move`, {
      method: 'POST',
      body: JSON.stringify({ fromBucket, toBucket, qty, note, idempotencyKey, basketTypeId }),
    }),
  saveAdjustment: (
    id: string,
    rows: { bucket: Bucket; after: number; note: string }[],
    idempotencyKey: string,
    basketTypeId?: string,
    expectedVersion?: number,
  ) =>
    req<{ reportId: string }>(`/api/warehouses/${encodeURIComponent(id)}/adjustments`, {
      method: 'POST',
      body: JSON.stringify({ rows, idempotencyKey, basketTypeId, expectedVersion }),
    }),
  getAdjustmentReports: (warehouseId: string, basketTypeId?: string) => {
    const qs = basketTypeId && basketTypeId !== 'all' ? `?basketTypeId=${encodeURIComponent(basketTypeId)}` : '';
    return req<{ reports: AdjustmentReportDto[] }>(
      `/api/warehouses/${encodeURIComponent(warehouseId)}/adjustment-reports${qs}`,
    );
  },

  getTransfers: (params?: { status?: string; warehouseId?: string; basketTypeId?: string }) => {
    const q = new URLSearchParams();
    if (params?.status) q.set('status', params.status);
    if (params?.warehouseId) q.set('warehouseId', params.warehouseId);
    if (params?.basketTypeId && params.basketTypeId !== 'all') q.set('basketTypeId', params.basketTypeId);
    const qs = q.toString();
    return req<{ transfers: TransferDto[] }>(`/api/transfers${qs ? `?${qs}` : ''}`);
  },
  getTransferDrivers: () =>
    req<{ drivers: { id: string; name: string; username: string }[] }>('/api/transfers/drivers'),
  createTransfer: (payload: {
    fromWarehouseId: string;
    toWarehouseId?: string | null;
    vehicleId: string;
    basketTypeId?: string;
    qty: number;
    photoIds: string[];
    idempotencyKey: string;
  }) =>
    req<{ transfer: TransferDto }>('/api/transfers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deliverTransfer: (
    id: string,
    payload: { toWarehouseId: string; qty: number; photoIds: string[]; idempotencyKey: string },
  ) =>
    req<{ transfer: TransferDto }>(`/api/transfers/${encodeURIComponent(id)}/deliver`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  receiveTransfer: (
    id: string,
    payload: { qty: number; damagedQty?: number; note: string; photoIds: string[]; idempotencyKey: string },
  ) =>
    req<{ transfer: TransferDto }>(`/api/transfers/${encodeURIComponent(id)}/receive`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  ackLost: (id: string) =>
    req<{ ok: boolean }>(`/api/transfers/${encodeURIComponent(id)}/ack-lost`, { method: 'POST' }),
  resolveTransfer: (id: string, result: TransferResolution, note: string) =>
    req<{ transfer: TransferDto }>(`/api/transfers/${encodeURIComponent(id)}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ result, note }),
    }),
  cancelTransfer: (id: string, reason: string, idempotencyKey?: string) =>
    req<{ transfer: TransferDto; deduplicated?: boolean }>(`/api/transfers/${encodeURIComponent(id)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason, idempotencyKey }),
    }),
  reassignTransfer: (id: string, payload: { driverId: string; note?: string }) =>
    req<{ transfer: TransferDto }>(`/api/transfers/${encodeURIComponent(id)}/reassign`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteTransfer: (id: string, reason: string) =>
    req<{ ok: boolean }>(`/api/transfers/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      body: JSON.stringify({ reason }),
    }),

  reportDamage: (payload: {
    warehouseId: string;
    basketTypeId?: string;
    fromBucket?: 'empty' | 'inUse';
    qty: number;
    photoIds: string[];
    note: string;
    idempotencyKey?: string;
  }) =>
    req<{ movementId: string }>('/api/damages', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getMovements: (params?: {
    warehouseId?: string;
    basketTypeId?: string;
    actorName?: string;
    tab?: string;
    from?: string;
    to?: string;
  }) => {
    const q = new URLSearchParams();
    if (params?.warehouseId) q.set('warehouseId', params.warehouseId);
    if (params?.basketTypeId && params.basketTypeId !== 'all') q.set('basketTypeId', params.basketTypeId);
    if (params?.actorName && params.actorName !== 'all') q.set('actorName', params.actorName);
    if (params?.tab) q.set('tab', params.tab);
    if (params?.from) q.set('from', params.from);
    if (params?.to) q.set('to', params.to);
    const qs = q.toString();
    return req<{ movements: MovementDto[]; actors?: string[] }>(`/api/movements${qs ? `?${qs}` : ''}`);
  },
  getStockReportData: (params: {
    warehouse: string;
    basketTypeId?: string;
    actorName?: string;
    tab?: MovementTabFilter;
    from?: string;
    to?: string;
  }) => {
    const q = new URLSearchParams({ format: 'json', warehouse: params.warehouse });
    if (params.basketTypeId && params.basketTypeId !== 'all') q.set('basketTypeId', params.basketTypeId);
    if (params.actorName && params.actorName !== 'all') q.set('actorName', params.actorName);
    if (params.tab && params.tab !== 'all') q.set('tab', params.tab);
    if (params.from) q.set('from', params.from);
    if (params.to) q.set('to', params.to);
    return req<{ cards: StockCardDto[]; movements: MovementDto[] }>(`/api/reports/stock?${q.toString()}`);
  },
  getDailySnapshots: (warehouse = 'ALL') =>
    req<{ snapshots: DailySnapshotDto[] }>(
      `/api/reports/daily-snapshots?warehouse=${encodeURIComponent(warehouse)}`,
    ),

  getVehicles: (all = false) => req<{ vehicles: VehicleDto[] }>(`/api/vehicles${all ? '?all=1' : ''}`),
  createVehicle: (payload: { label: string; plateNo: string; defaultDriverId?: string | null }) =>
    req<{ id: string }>('/api/vehicles', { method: 'POST', body: JSON.stringify(payload) }),
  updateVehicle: (
    id: string,
    payload: { label?: string; plateNo?: string; defaultDriverId?: string | null; isActive?: boolean },
  ) => req<{ ok: boolean }>(`/api/vehicles/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteVehicle: (id: string) =>
    req<{ ok: boolean }>(`/api/vehicles/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getUsers: () => req<{ users: UserPublic[] }>('/api/users'),
  createUser: (payload: {
    name: string;
    username: string;
    password: string;
    role: Role;
    warehouseId?: string | null;
  }) => req<{ id: string }>('/api/users', { method: 'POST', body: JSON.stringify(payload) }),
  updateUser: (
    id: string,
    payload: {
      name: string;
      username: string;
      password?: string;
      role?: Role;
      warehouseId?: string | null;
      isActive?: boolean;
    },
  ) => req<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }),
  deleteUser: (id: string) => req<{ ok: boolean }>(`/api/users/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getAuditLogs: (params?: { search?: string; kind?: string }) => {
    const q = new URLSearchParams();
    if (params?.search) q.set('search', params.search);
    if (params?.kind && params.kind !== 'all') q.set('kind', params.kind);
    const qs = q.toString();
    return req<{ logs: AuditLogDto[] }>(`/api/audit${qs ? `?${qs}` : ''}`);
  },
  getAdminSettings: () => req<{ settings: SystemSettingsDto }>('/api/settings'),
  updateSettings: (payload: {
    staffCanSwitchWarehouse?: boolean;
    requirePhotoOnShortReceive?: boolean;
    requirePhotoOnTransferDamage?: boolean;
    alertWebhookUrl?: string;
    bucketLabels?: BucketLabelsMap;
  }) => req<{ settings: SystemSettingsDto }>('/api/settings', { method: 'PATCH', body: JSON.stringify(payload) }),
  testAlertNotification: () =>
    req<{ ok: boolean; channels: string[]; errors: string[] }>('/api/alerts/test', { method: 'POST' }),
  getBackups: () => req<{ runs: BackupRunDto[]; settings: SystemSettingsDto; gdrivePhotosCount?: number }>('/api/backups'),
  testBackupConnection: () =>
    req<{ ok: boolean; mode: string; status?: string; sheets?: string[]; error?: string }>('/api/backups/test'),
  runBackupNow: () =>
    req<{ runId: string; status: string; photosSynced: number; errorMessage: string | null }>('/api/backups/run', {
      method: 'POST',
    }),
  migratePhotosToR2: () =>
    req<{ synced: number; failed: number; remaining: number }>('/api/backups/migrate-r2', {
      method: 'POST',
    }),
};

const RETRY_COOLDOWN_MS = 15_000;

export async function flushOfflineQueue(opts?: {
  forceRetry?: boolean;
  includePermanent?: boolean;
  userId?: string;
}): Promise<{ synced: number; failed: number; permanentFailed: number; authExpired: boolean }> {
  if (!navigator.onLine) return { synced: 0, failed: 0, permanentFailed: 0, authExpired: false };
  const jobs = await listOfflineJobs(opts?.userId).catch(() => []);
  const now = Date.now();
  let synced = 0;
  let failed = 0;
  let permanentFailed = 0;

  for (const job of jobs) {
    if (!opts?.includePermanent && job.failedPermanent) {
      continue;
    }
    if (!opts?.forceRetry && job.lastAttemptAt && now - job.lastAttemptAt < RETRY_COOLDOWN_MS) {
      continue;
    }
    try {
      const photoIds: string[] = [];
      for (const p of job.photos) {
        const up = await api.uploadPhoto(p.blob, p.kind);
        photoIds.push(up.id);
      }
      if (job.kind === 'pickup') {
        await api.createTransfer({
          fromWarehouseId: String(job.payload.fromWarehouseId),
          toWarehouseId: job.payload.toWarehouseId ? String(job.payload.toWarehouseId) : null,
          vehicleId: String(job.payload.vehicleId),
          basketTypeId: job.payload.basketTypeId ? String(job.payload.basketTypeId) : undefined,
          qty: Number(job.payload.qty),
          photoIds,
          idempotencyKey: job.idempotencyKey,
        });
      } else if (job.kind === 'deliver') {
        await api.deliverTransfer(String(job.payload.transferId), {
          toWarehouseId: String(job.payload.toWarehouseId),
          qty: Number(job.payload.qty),
          photoIds,
          idempotencyKey: job.idempotencyKey,
        });
      } else if (job.kind === 'damage') {
        await api.reportDamage({
          warehouseId: String(job.payload.warehouseId),
          basketTypeId: job.payload.basketTypeId ? String(job.payload.basketTypeId) : undefined,
          fromBucket: job.payload.fromBucket === 'inUse' ? 'inUse' : 'empty',
          qty: Number(job.payload.qty),
          photoIds,
          note: String(job.payload.note || ''),
          idempotencyKey: job.idempotencyKey,
        });
      } else if (job.kind === 'clean') {
        await api.moveBucket(
          String(job.payload.warehouseId),
          'inUse',
          'empty',
          Number(job.payload.qty),
          String(job.payload.note || 'ล้าง/เคลียร์เป็นว่าง'),
          job.idempotencyKey,
          job.payload.basketTypeId ? String(job.payload.basketTypeId) : undefined,
        );
      } else if (job.kind === 'consumable_req') {
        const rawItems = Array.isArray(job.payload.items) ? job.payload.items : [];
        await api.createConsumableRequisition({
          warehouseId: String(job.payload.warehouseId),
          vehicleId: job.payload.vehicleId ? String(job.payload.vehicleId) : null,
          items: rawItems.map((it: { consumableId?: unknown; qty?: unknown; withdrawUnit?: unknown }) => ({
            consumableId: String(it.consumableId),
            qty: Number(it.qty),
            withdrawUnit: it.withdrawUnit ? String(it.withdrawUnit) : undefined,
          })),
          note: String(job.payload.note || ''),
          photoIds,
          idempotencyKey: job.idempotencyKey,
        });
      }
      await removeOfflineJob(job.id);
      synced++;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        await updateOfflineJob({
          ...job,
          failedPermanent: false,
          lastError: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่',
          lastAttemptAt: Date.now(),
        }).catch(() => {});
        return { synced, failed: failed + 1, permanentFailed, authExpired: true };
      }
      const msg = err instanceof Error ? err.message : 'ซิงก์ไม่สำเร็จ';
      const isPermanent = err instanceof ApiError && [400, 403, 404, 409].includes(err.status);
      await updateOfflineJob({
        ...job,
        failedPermanent: isPermanent,
        lastError: msg,
        lastAttemptAt: Date.now(),
      }).catch(() => {});
      failed++;
      if (isPermanent) permanentFailed++;
    }
  }
  return { synced, failed, permanentFailed, authExpired: false };
}
