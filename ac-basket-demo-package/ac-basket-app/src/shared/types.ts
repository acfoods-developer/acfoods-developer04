export const BUCKETS = ['inUse', 'empty', 'damaged', 'destroy'] as const;
export type Bucket = (typeof BUCKETS)[number];

export interface BucketStateConfig {
  key: string;
  label: string;
  color: string;
  icon: string;
  sortOrder: number;
  isSystem: boolean;
  isMovable: boolean;
  isActive: boolean;
}

export const DEFAULT_BUCKET_STATES: BucketStateConfig[] = [
  { key: 'inUse', label: 'กำลังใช้งาน', color: '#1d4ed8', icon: '✅', sortOrder: 0, isSystem: true, isMovable: true, isActive: true },
  { key: 'empty', label: 'ว่าง', color: '#60a5fa', icon: '📭', sortOrder: 1, isSystem: true, isMovable: false, isActive: true },
  { key: 'damaged', label: 'ชำรุด', color: '#dc2626', icon: '🔧', sortOrder: 2, isSystem: true, isMovable: false, isActive: true },
  { key: 'destroy', label: 'รอทำลาย', color: '#6b7280', icon: '🗑️', sortOrder: 3, isSystem: true, isMovable: false, isActive: true },
];

export const DEFAULT_BASKET_TYPE_ID = 'STD';
export const BASKET_TYPE_PALETTE = [
  '#1d4ed8',
  '#16a34a',
  '#dc2626',
  '#d97706',
  '#9333ea',
  '#0891b2',
  '#db2777',
  '#475569',
] as const;

export type Role = 'staff' | 'driver' | 'manager' | 'admin';
export type TransferStatus = 'transit' | 'mgr' | 'received' | 'diff' | 'resolved' | 'cancelled';
export type TransferResolution = 'found' | 'damaged' | 'lost';
export type PhotoKind = 'pick' | 'deliver' | 'receive' | 'damage';
export type MovementTabFilter = 'all' | 'out' | 'in' | 'lost';

export const MOVEMENT_TAB_LABELS: Record<MovementTabFilter, string> = {
  all: 'ทุกความเคลื่อนไหว',
  out: 'เฉพาะส่งออก',
  in: 'เฉพาะรับเข้า',
  lost: 'เฉพาะวัสดุหาย',
};

export type BucketLabelsMap = Record<Bucket, string>;

export const BUCKET_LABELS: BucketLabelsMap = {
  inUse: 'กำลังใช้งาน',
  empty: 'ว่าง',
  damaged: 'ชำรุด',
  destroy: 'รอทำลาย',
};

export const DEFAULT_BUCKET_LABELS: BucketLabelsMap = BUCKET_LABELS;

export const BUCKET_SHORT_LABELS: BucketLabelsMap = {
  inUse: 'ใช้งาน',
  empty: 'ว่าง',
  damaged: 'ชำรุด',
  destroy: 'รอทำลาย',
};

export function resolveBucketLabels(custom?: Partial<BucketLabelsMap> | null): BucketLabelsMap {
  return {
    inUse: custom?.inUse?.trim() || DEFAULT_BUCKET_LABELS.inUse,
    empty: custom?.empty?.trim() || DEFAULT_BUCKET_LABELS.empty,
    damaged: custom?.damaged?.trim() || DEFAULT_BUCKET_LABELS.damaged,
    destroy: custom?.destroy?.trim() || DEFAULT_BUCKET_LABELS.destroy,
  };
}

export function resolveBucketShortLabels(custom?: Partial<BucketLabelsMap> | null): BucketLabelsMap {
  return {
    inUse: custom?.inUse?.trim() || BUCKET_SHORT_LABELS.inUse,
    empty: custom?.empty?.trim() || BUCKET_SHORT_LABELS.empty,
    damaged: custom?.damaged?.trim() || BUCKET_SHORT_LABELS.damaged,
    destroy: custom?.destroy?.trim() || BUCKET_SHORT_LABELS.destroy,
  };
}

export function extractBucketLabelsInput(
  source?: Partial<BucketLabelsMap> | { bucketLabels?: Partial<BucketLabelsMap> | null } | null,
): Partial<BucketLabelsMap> | null {
  if (!source) return null;
  if ('bucketLabels' in source) return source.bucketLabels ?? null;
  return source as Partial<BucketLabelsMap>;
}

export function hasCustomBucketLabels(
  source?: Partial<BucketLabelsMap> | { bucketLabels?: Partial<BucketLabelsMap> | null } | null,
): boolean {
  const override = extractBucketLabelsInput(source);
  if (!override) return false;
  return Boolean(
    override.inUse?.trim() ||
      override.empty?.trim() ||
      override.damaged?.trim() ||
      override.destroy?.trim(),
  );
}

export function resolveTypeBucketLabels(
  source?: Partial<BucketLabelsMap> | { bucketLabels?: Partial<BucketLabelsMap> | null } | null,
  globalCustom?: Partial<BucketLabelsMap> | null,
): BucketLabelsMap {
  const base = resolveBucketLabels(globalCustom);
  const override = extractBucketLabelsInput(source);
  return {
    inUse: override?.inUse?.trim() || base.inUse,
    empty: override?.empty?.trim() || base.empty,
    damaged: override?.damaged?.trim() || base.damaged,
    destroy: override?.destroy?.trim() || base.destroy,
  };
}

export interface StockCardPerTypeRow {
  basketTypeId: string;
  basketTypeName: string;
  colorHex: string;
  inUse: number;
  empty: number;
  damaged: number;
  destroy: number;
  total: number;
  bucketLabels?: Partial<BucketLabelsMap> | null;
}

export const BUCKET_ICONS: Record<Bucket, string> = {
  inUse: '🥩',
  empty: '🧺',
  damaged: '💔',
  destroy: '🗑️',
};

export const BUCKET_COLORS: Record<Bucket, string> = {
  inUse: '#1d4ed8',
  empty: '#60a5fa',
  damaged: '#dc2626',
  destroy: '#6b7280',
};

export const BUCKET_BG: Record<Bucket, string> = {
  inUse: '#dbeafe',
  empty: '#e0f2fe',
  damaged: '#fee2e2',
  destroy: '#e5e7eb',
};

export const EXTRA_STATUS_COLORS = {
  transit: '#0891b2',
  review: '#ca8a04',
  mgr: '#7c3aed',
  received: '#16a34a',
} as const;

export const WAREHOUSE_PALETTE = [
  '#1d4ed8',
  '#0d9488',
  '#9333ea',
  '#ea580c',
  '#db2777',
  '#65a30d',
] as const;

export const ROLE_LABELS: Record<Role, string> = {
  staff: 'พนักงานคลัง',
  driver: 'พนักงานขนส่ง',
  manager: 'ผู้จัดการ',
  admin: 'Admin',
};

export const ROLE_COLORS: Record<Role, string> = {
  staff: '#1d4ed8',
  driver: '#334155',
  manager: '#9333ea',
  admin: '#ea580c',
};

export const TRANSFER_STATUS_LABELS: Record<TransferStatus, string> = {
  transit: 'ระหว่างขนส่ง',
  mgr: 'รอคลังรับวัสดุ',
  received: 'รับเรียบร้อย',
  diff: 'พบวัสดุหาย',
  resolved: 'ปิดเรื่องวัสดุหายแล้ว',
  cancelled: 'ยกเลิก / ตีกลับแล้ว',
};

export const STOCK_CARD_COLORS = {
  title: '#4a90d9',
  date: '#f0a884',
  total: '#92d36e',
  inUse: '#f0a884',
  empty: '#87ceeb',
  damaged: '#ffff00',
  destroy: '#d9d9d9',
  transit: '#c4b5fd',
  review: '#fde68a',
} as const;

export const MOVEMENT_COLORS: Record<string, [string, string]> = {
  'เบิกออก': ['#e0ecff', '#1d4ed8'],
  'แจ้งส่งมอบ': ['#d9f5fb', '#0e7490'],
  'รับเข้า': ['#dcf7e5', '#15803d'],
  'วัสดุหาย': ['#fde3e3', '#b91c1c'],
  'ปิดเรื่องวัสดุหาย': ['#ece6ff', '#6d28d9'],
  'ตะกร้าหาย': ['#fde3e3', '#b91c1c'],
  'ปิดเรื่องตะกร้าหาย': ['#ece6ff', '#6d28d9'],
  'ยกเลิกงาน': ['#f1f5f9', '#475569'],
  'ปรับยอด': ['#fff3cd', '#a16207'],
  'ย้ายสถานะ': ['#fff3cd', '#a16207'],
  'แจ้งชำรุด': ['#fff3cd', '#a16207'],
  'แจ้งขนส่ง': ['#fde3e3', '#b91c1c'],
};

export function roundConsumableMoney(n: number | string | null | undefined): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function roundConsumableCost(n: number | string | null | undefined): number {
  return Math.round((Number(n) || 0) * 1e4) / 1e4;
}

export function roundConsumableQty(n: number | string | null | undefined): number {
  return Math.round((Number(n) || 0) * 1e4) / 1e4;
}

export function isConsumablePieceMode(
  item: Pick<ConsumableDto, 'unit' | 'piecesPerUnit' | 'pieceUnit'>,
  withdrawUnit?: string,
): boolean {
  const piecesPerUnit = Math.max(1, Math.floor(Number(item.piecesPerUnit ?? 1) || 1));
  const pieceUnit = (item.pieceUnit || 'ชิ้น').trim() || 'ชิ้น';
  const requested = (withdrawUnit || '').trim();
  return piecesPerUnit > 1 && pieceUnit !== item.unit && requested === pieceUnit;
}

export function getConsumableStockTolerance(piecesPerUnit?: number | null): number {
  const pieces = Math.max(1, Math.floor(Number(piecesPerUnit ?? 1) || 1));
  return pieces > 1 ? Math.min(5e-4, 0.25 / pieces) : 1e-6;
}

export function getMaxWithdrawQtyInUnit(
  item: Pick<ConsumableDto, 'unit' | 'piecesPerUnit' | 'pieceUnit' | 'stockQty' | 'enforceStock'>,
  withdrawUnit?: string,
): number {
  if (!item.enforceStock) return 1e6;
  const piecesPerUnit = Math.max(1, Math.floor(Number(item.piecesPerUnit ?? 1) || 1));
  const tol = getConsumableStockTolerance(piecesPerUnit);
  if (isConsumablePieceMode(item, withdrawUnit)) {
    return Math.max(0, Math.floor((Number(item.stockQty || 0) + tol) * piecesPerUnit));
  }
  return Math.max(0, Math.floor(Number(item.stockQty || 0) + tol));
}

export function parseBangkokDateMs(ymd: string | undefined, endOfDay: boolean): number | null {
  if (!ymd) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const utcCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    utcCheck.getUTCFullYear() !== year ||
    utcCheck.getUTCMonth() !== month - 1 ||
    utcCheck.getUTCDate() !== day
  ) {
    return null;
  }
  const bangkokMidnightUtcMs = utcCheck.getTime() - 7 * 3600_000;
  return endOfDay ? bangkokMidnightUtcMs + 24 * 3600_000 - 1 : bangkokMidnightUtcMs;
}

export function parseBangkokDateRange(from?: string, to?: string): { fromMs: number | null; toMs: number | null } {
  return {
    fromMs: parseBangkokDateMs(from, false),
    toMs: parseBangkokDateMs(to, true),
  };
}

export function computeConsumableLineCalc(
  item: Pick<ConsumableDto, 'unit' | 'unitPrice' | 'piecesPerUnit' | 'pieceUnit'>,
  qty: number,
  withdrawUnit?: string,
): { usePieceUnit: boolean; unit: string; unitPrice: number; baseQty: number; lineTotal: number } {
  const piecesPerUnit = Math.max(1, Math.floor(Number(item.piecesPerUnit ?? 1) || 1));
  const pieceUnit = (item.pieceUnit || 'ชิ้น').trim() || 'ชิ้น';
  const usePieceUnit = isConsumablePieceMode(item, withdrawUnit);
  const packPrice = roundConsumableMoney(item.unitPrice);
  const unit = usePieceUnit ? pieceUnit : item.unit;
  const unitPrice = usePieceUnit ? roundConsumableCost(packPrice / piecesPerUnit) : packPrice;
  const baseQty = usePieceUnit ? roundConsumableQty(qty / piecesPerUnit) : roundConsumableQty(qty);
  const lineTotal = usePieceUnit
    ? roundConsumableMoney((Number(item.unitPrice || 0) * qty) / piecesPerUnit)
    : roundConsumableMoney(unitPrice * qty);
  return { usePieceUnit, unit, unitPrice, baseQty, lineTotal };
}

export interface UserPublic {
  id: string;
  name: string;
  username: string;
  role: Role;
  warehouseId: string | null;
  lastWarehouseId: string | null;
  isActive: boolean;
}

export interface BasketTypeDto {
  id: string;
  code: string;
  name: string;
  colorHex: string;
  sortOrder: number;
  isActive: boolean;
  bucketLabels?: Partial<BucketLabelsMap> | null;
  totalInSystem?: number;
}

export interface WarehouseTypeStockDto {
  basketTypeId: string;
  basketTypeCode: string;
  basketTypeName: string;
  basketTypeColor: string;
  inUse: number;
  empty: number;
  damaged: number;
  destroy: number;
  total: number;
  version?: number;
  bucketLabels?: Partial<BucketLabelsMap> | null;
}

export interface WarehouseDto {
  id: string;
  name: string;
  colorHex: string;
  inUse: number;
  empty: number;
  damaged: number;
  destroy: number;
  total: number;
  isActive: boolean;
  version?: number;
  incomingQty?: number;
  outgoingQty?: number;
  byType?: WarehouseTypeStockDto[];
}

export interface VehicleDto {
  id: string;
  label: string;
  plateNo: string;
  defaultDriverId: string | null;
  isActive: boolean;
}

export interface PhotoRefDto {
  id: string;
  kind: PhotoKind;
  url: string;
  storageProvider: 'r2' | 'gdrive' | 'd1_pending';
  takenAt: number;
}

export interface TransferDto {
  id: string;
  fromWarehouseId: string;
  fromWarehouseName: string;
  toWarehouseId: string | null;
  toWarehouseName: string | null;
  vehicleId: string | null;
  vehicleLabel: string;
  driverId: string;
  driverName: string;
  bucket: 'inUse' | 'empty';
  basketTypeId: string;
  basketTypeName: string;
  basketTypeColor?: string;
  status: TransferStatus;
  pickQty: number;
  delivQty: number | null;
  recvQty: number | null;
  recvByName: string | null;
  recvNote: string;
  notifyDriver: boolean;
  driverAck: boolean;
  resolution: TransferResolution | null;
  resolutionNote: string;
  resolvedByName: string | null;
  cancelReason: string;
  cancelledByName: string | null;
  cancelledAt: number | null;
  createdAt: number;
  deliveredAt: number | null;
  receivedAt: number | null;
  resolvedAt: number | null;
  pickPhotos: PhotoRefDto[];
  deliverPhotos: PhotoRefDto[];
  receivePhotos: PhotoRefDto[];
}

export interface MovementDto {
  id: string;
  at: number;
  type: string;
  fromWarehouseId: string | null;
  fromWarehouseName: string;
  toWarehouseId: string | null;
  toWarehouseName: string | null;
  qty: number;
  basketTypeId: string;
  basketTypeName: string;
  basketTypeColor?: string;
  transferId: string | null;
  reportId: string | null;
  actorName: string;
  note: string;
  photos: PhotoRefDto[];
}

export interface AdjustmentRowDto {
  bucket: Bucket;
  before: number;
  after: number;
  note: string;
}

export interface AdjustmentReportDto {
  id: string;
  warehouseId: string;
  warehouseName: string;
  basketTypeId: string;
  basketTypeName: string;
  actorName: string;
  totalBefore: number;
  totalAfter: number;
  totalLost: number;
  totalAdded: number;
  createdAt: number;
  rows: AdjustmentRowDto[];
}

export interface AuditLogDto {
  id: string;
  at: number;
  actorName: string;
  actorRole: Role;
  action: string;
  detail: string;
}

export interface DailySnapshotDto {
  snapshotDate: string;
  warehouseId: string;
  warehouseName: string;
  inUse: number;
  empty: number;
  damaged: number;
  destroy: number;
  inTransit: number;
  inReview: number;
  total: number;
}

export interface BackupRunDto {
  id: string;
  startedAt: number;
  finishedAt: number | null;
  triggerType: 'cron' | 'manual';
  status: 'running' | 'success' | 'failed';
  gdriveFolderId: string;
  files: { name: string; id?: string; webViewLink?: string; kind: string }[];
  photosSynced: number;
  errorMessage: string | null;
}

export interface SystemSettingsDto {
  staffCanSwitchWarehouse: boolean;
  requirePhotoOnShortReceive: boolean;
  requirePhotoOnTransferDamage?: boolean;
  bucketLabels?: BucketLabelsMap;
  bucketStates?: BucketStateConfig[];
  gdriveFolderId: string;
  gdriveSheetId: string;
  gdriveConfigured: boolean;
  gdriveMode: 'oauth2' | 'gas_bridge' | 'fallback_d1';
  pendingPhotosCount: number;
  stalePendingPhotosCount?: number;
  lastBackupFailed?: {
    runId: string;
    at: number;
    error: string;
  } | null;
  alertWebhookConfigured?: boolean;
  alertWebhookPreview?: string;
}

export interface TotalsDto {
  inUse: number;
  empty: number;
  damaged: number;
  destroy: number;
  transit: number;
  review: number;
  total: number;
  pendingReceiveCount: number;
  diffCount: number;
}

export interface ConsumableDto {
  id: string;
  code: string;
  name: string;
  unit: string;
  unitPrice: number;
  piecesPerUnit: number;
  pieceUnit: string;
  avgCostPerPiece: number;
  stockQty: number;
  minStock: number;
  enforceStock: boolean;
  note: string;
  isActive: boolean;
  sortOrder: number;
  createdAt: number;
  updatedAt: number;
  totalUsedQty?: number;
  totalUsedAmount?: number;
  hasHistory?: boolean;
}

export interface ConsumableWarehouseStockDto {
  consumableId: string;
  warehouseId: string;
  qty: number;
  version: number;
}

export interface ConsumableRequisitionItemDto {
  id: string;
  consumableId: string;
  consumableCode: string;
  consumableName: string;
  unit: string;
  qty: number;
  baseQty: number;
  unitPrice: number;
  lineTotal: number;
}

export interface ConsumableRequisitionDto {
  id: string;
  warehouseId: string;
  warehouseName: string;
  vehicleId: string | null;
  vehicleLabel: string;
  actorId: string;
  actorName: string;
  actorRole: Role;
  totalQty: number;
  totalAmount: number;
  note: string;
  status: 'completed' | 'cancelled';
  cancelReason: string;
  cancelledByName: string | null;
  cancelledAt: number | null;
  createdAt: number;
  items: ConsumableRequisitionItemDto[];
  photos: PhotoRefDto[];
}

export interface ConsumableStockLogDto {
  id: string;
  consumableId: string;
  consumableName: string;
  kind: 'in' | 'adjust' | 'requisition' | 'cancel';
  qtyBefore: number;
  qtyDelta: number;
  qtyAfter: number;
  unitPrice: number;
  refId: string | null;
  actorName: string;
  warehouseId: string | null;
  warehouseAction: string | null;
  note: string;
  createdAt: number;
}

export interface ConsumableWarehouseUsageRowDto {
  groupKey: string;
  label: string;
  used: number;
  amount: number;
  received: number;
  adjusted: number;
}
