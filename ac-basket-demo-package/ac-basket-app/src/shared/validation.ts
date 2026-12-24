import { z } from 'zod';
import { BUCKETS } from './types';

const nonEmptyTrimmed = (max = 200) => z.string().trim().min(1).max(max);
const optionalNote = z.string().trim().max(500).optional().default('');

export const passwordSchema = (
  msg = 'รหัส PIN/รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร',
) =>
  z
    .string()
    .min(4, msg)
    .max(128)
    .refine(
      (s) => s.trim().length >= 4 && s === s.trim(),
      'รหัส PIN/รหัสผ่านต้องไม่เป็นช่องว่างล้วนหรือเว้นวรรคหัวท้าย',
    );

export const photoIdsSchema = z
  .array(nonEmptyTrimmed(64))
  .max(10)
  .transform((arr) => Array.from(new Set(arr)))
  .optional()
  .default([]);

export const loginSchema = z.object({
  username: nonEmptyTrimmed(64).transform((s) => s.toLowerCase()),
  password: z.string().min(1).max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1, 'กรุณากรอกรหัสผ่าน/PIN ปัจจุบัน').max(128),
  newPassword: passwordSchema('รหัส PIN/รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร'),
});

export const updateOwnProfileSchema = z.object({
  name: nonEmptyTrimmed(100),
  username: z
    .string()
    .trim()
    .min(2, 'ชื่อผู้ใช้อย่างน้อย 2 ตัวอักษร')
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'ใช้ได้เฉพาะตัวอักษรภาษาอังกฤษ ตัวเลข . _ -')
    .transform((s) => s.toLowerCase()),
  currentPassword: z.string().max(128).optional().or(z.literal('')),
  newPassword: passwordSchema('รหัส PIN ใหม่ต้องมีอย่างน้อย 4 ตัวอักษร').optional().or(z.literal('')),
});

export const createTransferSchema = z.object({
  fromWarehouseId: nonEmptyTrimmed(64),
  toWarehouseId: z
    .string()
    .trim()
    .max(64)
    .nullish()
    .transform((v) => (v && v.length > 0 ? v : null)),
  vehicleId: nonEmptyTrimmed(64),
  basketTypeId: nonEmptyTrimmed(64).optional().default('STD'),
  qty: z.number().int().min(1).max(100000),
  photoIds: photoIdsSchema,
  idempotencyKey: nonEmptyTrimmed(128).optional(),
});

export const reassignTransferSchema = z.object({
  driverId: z.string().trim().min(1, 'กรุณาเลือกพนักงานขนส่งท่านใหม่').max(64),
  note: z.string().trim().min(1, 'กรุณาระบุเหตุผลในการเปลี่ยนพนักงานขนส่ง').max(500),
});

export const deliverTransferSchema = z.object({
  toWarehouseId: nonEmptyTrimmed(64),
  qty: z.number().int().min(1).max(100000),
  photoIds: photoIdsSchema,
  idempotencyKey: nonEmptyTrimmed(128).optional(),
});

export const receiveTransferSchema = z
  .object({
    qty: z.number().int().min(0).max(100000),
    damagedQty: z.number().int().min(0).max(100000).optional().default(0),
    note: optionalNote,
    photoIds: photoIdsSchema,
    idempotencyKey: nonEmptyTrimmed(128).optional(),
  })
  .refine((v) => v.damagedQty <= v.qty, {
    message: 'จำนวนชำรุดต้องไม่เกินจำนวนที่นับรับได้จริง',
  });

export const resolveTransferSchema = z.object({
  result: z.enum(['found', 'damaged', 'lost']),
  note: optionalNote,
});

export const cancelTransferSchema = z.object({
  reason: z.string().trim().min(1, 'กรุณาระบุเหตุผลในการยกเลิก/ตีกลับงาน').max(500),
  idempotencyKey: nonEmptyTrimmed(128).optional(),
});

export const adminDeleteReasonSchema = z.object({
  reason: z.string().trim().min(1, 'กรุณาระบุเหตุผลในการลบรายการ').max(500),
});

export const damageSchema = z.object({
  warehouseId: nonEmptyTrimmed(64),
  basketTypeId: nonEmptyTrimmed(64).optional().default('STD'),
  fromBucket: z.enum(['empty', 'inUse']).optional().default('empty'),
  qty: z.number().int().min(1).max(100000),
  photoIds: photoIdsSchema,
  note: optionalNote,
  idempotencyKey: nonEmptyTrimmed(128).optional(),
});

export const bucketMoveSchema = z
  .object({
    basketTypeId: nonEmptyTrimmed(64).optional().default('STD'),
    fromBucket: z.enum(BUCKETS),
    toBucket: z.enum(BUCKETS),
    qty: z.number().int().min(1).max(100000),
    note: optionalNote,
    idempotencyKey: nonEmptyTrimmed(128).optional(),
  })
  .refine((v) => v.fromBucket !== v.toBucket, {
    message: 'สถานะต้นทางและปลายทางต้องต่างกัน',
  });

export const adjustWarehouseSchema = z.object({
  basketTypeId: nonEmptyTrimmed(64).optional().default('STD'),
  expectedVersion: z.number().int().min(1).optional(),
  rows: z
    .array(
      z.object({
        bucket: z.enum(BUCKETS),
        after: z.number().int().min(0).max(1000000),
        note: optionalNote,
      }),
    )
    .length(4),
  idempotencyKey: nonEmptyTrimmed(128).optional(),
});

const hexColorSchema = z
  .string()
  .trim()
  .regex(/^#[0-9a-fA-F]{6}$/, 'สีต้องอยู่ในรูปแบบ #RRGGBB');

export const createWarehouseSchema = z.object({
  name: nonEmptyTrimmed(100),
  initialEmpty: z.number().int().min(0).max(1000000).default(0),
  basketTypeId: nonEmptyTrimmed(64).optional().default('STD'),
  colorHex: hexColorSchema.optional(),
});

const optionalBucketLabelField = z.string().trim().max(40).nullable().optional();

export const partialBucketLabelsSchema = z.object({
  inUse: optionalBucketLabelField,
  empty: optionalBucketLabelField,
  damaged: optionalBucketLabelField,
  destroy: optionalBucketLabelField,
});

export const createBasketTypeSchema = z.object({
  name: nonEmptyTrimmed(80),
  code: z
    .string()
    .trim()
    .max(24)
    .regex(/^[a-zA-Z0-9._-]*$/, 'รหัสย่อใช้ได้เฉพาะอังกฤษ ตัวเลข . _ -')
    .transform((s) => s.toUpperCase())
    .optional()
    .default(''),
  colorHex: hexColorSchema.optional(),
  bucketLabels: partialBucketLabelsSchema.nullable().optional(),
});

export const updateBasketTypeSchema = z.object({
  name: nonEmptyTrimmed(80).optional(),
  code: z
    .string()
    .trim()
    .min(1)
    .max(24)
    .regex(/^[a-zA-Z0-9._-]+$/, 'รหัสย่อใช้ได้เฉพาะอังกฤษ ตัวเลข . _ -')
    .transform((s) => s.toUpperCase())
    .optional(),
  colorHex: hexColorSchema.optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
  bucketLabels: partialBucketLabelsSchema.nullable().optional(),
});

export const updateWarehouseSchema = z
  .object({
    name: nonEmptyTrimmed(100).optional(),
    colorHex: hexColorSchema.optional(),
  })
  .refine((d) => d.name !== undefined || d.colorHex !== undefined, {
    message: 'กรุณาระบุชื่อคลังหรือสีคลังที่ต้องการแก้ไข',
  });

export const renameWarehouseSchema = updateWarehouseSchema;

export const createUserSchema = z.object({
  name: nonEmptyTrimmed(100),
  username: z
    .string()
    .trim()
    .min(2, 'ชื่อผู้ใช้อย่างน้อย 2 ตัวอักษร')
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'ใช้ได้เฉพาะตัวอักษรภาษาอังกฤษ ตัวเลข . _ -')
    .transform((s) => s.toLowerCase()),
  password: passwordSchema('รหัสผ่านอย่างน้อย 4 ตัวอักษร'),
  role: z.enum(['staff', 'driver', 'manager', 'admin']),
  warehouseId: z.string().trim().max(64).nullable().optional(),
});

export const updateUserSchema = z.object({
  name: nonEmptyTrimmed(100),
  username: z
    .string()
    .trim()
    .min(2, 'ชื่อผู้ใช้อย่างน้อย 2 ตัวอักษร')
    .max(40)
    .regex(/^[a-zA-Z0-9._-]+$/, 'ใช้ได้เฉพาะตัวอักษรภาษาอังกฤษ ตัวเลข . _ -')
    .transform((s) => s.toLowerCase()),
  password: passwordSchema('รหัสผ่านอย่างน้อย 4 ตัวอักษร').optional().or(z.literal('')),
  role: z.enum(['staff', 'driver', 'manager', 'admin']).optional(),
  warehouseId: z.string().trim().max(64).nullable().optional(),
  isActive: z.boolean().optional(),
});

export const createVehicleSchema = z.object({
  label: nonEmptyTrimmed(80),
  plateNo: nonEmptyTrimmed(40),
  defaultDriverId: z.string().trim().max(64).nullable().optional(),
});

export const updateVehicleSchema = z.object({
  label: nonEmptyTrimmed(80).optional(),
  plateNo: nonEmptyTrimmed(40).optional(),
  defaultDriverId: z.string().trim().max(64).nullable().optional(),
  isActive: z.boolean().optional(),
});

export const updateBucketLabelsSchema = z.object({
  inUse: nonEmptyTrimmed(40),
  empty: nonEmptyTrimmed(40),
  damaged: nonEmptyTrimmed(40),
  destroy: nonEmptyTrimmed(40),
});

function isBlockedIPv4Octets(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

function parseIPv6Groups(addr: string): number[] | null {
  let s = addr.toLowerCase();
  const zoneIdx = s.indexOf('%');
  if (zoneIdx !== -1) return null;

  const lastColon = s.lastIndexOf(':');
  if (lastColon !== -1 && s.slice(lastColon + 1).includes('.')) {
    const v4 = s.slice(lastColon + 1).match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (!v4) return null;
    const nums = [Number(v4[1]), Number(v4[2]), Number(v4[3]), Number(v4[4])];
    if (nums.some((n) => n < 0 || n > 255)) return null;
    const hi = ((nums[0] << 8) | nums[1]).toString(16);
    const lo = ((nums[2] << 8) | nums[3]).toString(16);
    s = `${s.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const parts = s.split('::');
  if (parts.length > 2) return null;
  const parsePart = (p: string) => (p === '' ? [] : p.split(':'));
  const left = parsePart(parts[0]);
  const right = parts.length === 2 ? parsePart(parts[1]) : [];
  const missing = 8 - (left.length + right.length);
  if (parts.length === 2 ? missing < 1 : missing !== 0) return null;

  const full = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right];
  if (full.length !== 8) return null;

  const groups: number[] = [];
  for (const g of full) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    groups.push(parseInt(g, 16));
  }
  return groups;
}

export function isSafeWebhookUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    if (u.username || u.password) return false;
    if (u.port && u.port !== '443') return false;

    const rawHost = u.hostname.toLowerCase();
    const unbracketed = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
    const host = unbracketed.replace(/\.+$/, '');
    if (!host) return false;

    if (
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.localhost') ||
      host.endsWith('.internal') ||
      host.endsWith('.arpa')
    ) {
      return false;
    }

    if (host.includes(':')) {
      const g = parseIPv6Groups(host);
      if (!g) return false;
      const allFirstSixZero =
        g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 0;
      const ipv4Mapped =
        g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0 && g[5] === 65535;
      const ipv4Translated =
        g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 65535 && g[5] === 0;
      const nat64 = g[0] === 100 && g[1] === 65435 && g[2] <= 1;
      const isUla = (g[0] & 65024) === 64512;
      const isLinkLocal = (g[0] & 65472) === 65152;
      const isSiteLocal = (g[0] & 65472) === 65216;
      const isMulticast = (g[0] & 65280) === 65280;
      const isDocOrTeredo = g[0] === 8193 && (g[1] === 3512 || g[1] === 0);
      const is6to4 = g[0] === 8194;
      if (
        allFirstSixZero ||
        ipv4Mapped ||
        ipv4Translated ||
        nat64 ||
        isUla ||
        isLinkLocal ||
        isSiteLocal ||
        isMulticast ||
        isDocOrTeredo ||
        is6to4
      ) {
        return false;
      }
      return true;
    }

    const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4) {
      const nums = [Number(ipv4[1]), Number(ipv4[2]), Number(ipv4[3]), Number(ipv4[4])];
      if (nums.some((n) => n < 0 || n > 255)) return false;
      if (isBlockedIPv4Octets(nums[0], nums[1], nums[2])) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export const updateSettingsSchema = z.object({
  staffCanSwitchWarehouse: z.boolean().optional(),
  requirePhotoOnShortReceive: z.boolean().optional(),
  requirePhotoOnTransferDamage: z.boolean().optional(),
  alertWebhookUrl: z
    .string()
    .trim()
    .max(500)
    .refine(
      (v) => v === '' || isSafeWebhookUrl(v),
      'Webhook URL ต้องเป็น https:// สาธารณะที่ถูกต้อง (ห้ามใช้ IP ภายในหรือ localhost)',
    )
    .optional(),
  bucketLabels: updateBucketLabelsSchema.optional(),
});

export const createConsumableSchema = z
  .object({
    name: nonEmptyTrimmed(120),
    code: z
      .string()
      .trim()
      .max(24)
      .regex(/^[a-zA-Z0-9._-]*$/, 'รหัสย่อใช้ได้เฉพาะอังกฤษ ตัวเลข . _ -')
      .transform((s) => s.toUpperCase())
      .optional()
      .default(''),
    unit: nonEmptyTrimmed(30).default('แพ็ค'),
    unitPrice: z.number().min(0, 'ราคาต้องไม่ติดลบ').max(1e7),
    piecesPerUnit: z
      .number()
      .int()
      .min(1, 'จำนวนชิ้นต่อหน่วยต้องอย่างน้อย 1')
      .max(1e4, 'จำนวนชิ้นต่อหน่วยต้องไม่เกิน 10,000')
      .optional()
      .default(1),
    pieceUnit: nonEmptyTrimmed(30).optional().default('ชิ้น'),
    stockQty: z.number().min(0).max(1e7).optional().default(0),
    minStock: z.number().int().min(0).max(1e7).optional().default(0),
    enforceStock: z.boolean().optional().default(false),
    note: optionalNote,
  })
  .refine((v) => v.piecesPerUnit <= 1 || v.pieceUnit !== v.unit, {
    message: 'หน่วยย่อยต้องแตกต่างจากหน่วยหลักเมื่อกำหนดจำนวนชิ้นต่อหน่วยมากกว่า 1',
  });

export const updateConsumableSchema = z.object({
  name: nonEmptyTrimmed(120).optional(),
  code: z
    .string()
    .trim()
    .min(1)
    .max(24)
    .regex(/^[a-zA-Z0-9._-]+$/, 'รหัสย่อใช้ได้เฉพาะอังกฤษ ตัวเลข . _ -')
    .transform((s) => s.toUpperCase())
    .optional(),
  unit: nonEmptyTrimmed(30).optional(),
  unitPrice: z.number().min(0, 'ราคาต้องไม่ติดลบ').max(1e7).optional(),
  piecesPerUnit: z
    .number()
    .int()
    .min(1, 'จำนวนชิ้นต่อหน่วยต้องอย่างน้อย 1')
    .max(1e4, 'จำนวนชิ้นต่อหน่วยต้องไม่เกิน 10,000')
    .optional(),
  pieceUnit: nonEmptyTrimmed(30).optional(),
  minStock: z.number().int().min(0).max(1e7).optional(),
  enforceStock: z.boolean().optional(),
  note: z.string().trim().max(500).optional(),
  isActive: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(9999).optional(),
});

export const adjustConsumableStockSchema = z.object({
  mode: z.enum(['in', 'set']),
  qty: z.number().min(0).max(1e7),
  unitPrice: z.number().min(0).max(1e7).optional(),
  note: optionalNote,
  expectedUpdatedAt: z.number().int().min(0).optional(),
});

export const createConsumableRequisitionSchema = z.object({
  warehouseId: nonEmptyTrimmed(64),
  vehicleId: z.string().trim().max(64).nullable().optional(),
  items: z
    .array(
      z.object({
        consumableId: nonEmptyTrimmed(64),
        qty: z.number().int().min(1, 'จำนวนต้องอย่างน้อย 1').max(1e6),
        withdrawUnit: z.string().trim().max(30).optional(),
      }),
    )
    .min(1, 'กรุณาเลือกวัสดุสิ้นเปลืองอย่างน้อย 1 รายการ')
    .max(50),
  note: optionalNote,
  photoIds: photoIdsSchema,
  idempotencyKey: nonEmptyTrimmed(128).optional(),
});

export const cancelConsumableRequisitionSchema = z.object({
  reason: z.string().trim().min(1, 'กรุณาระบุเหตุผลในการยกเลิกใบเบิก').max(500),
});
