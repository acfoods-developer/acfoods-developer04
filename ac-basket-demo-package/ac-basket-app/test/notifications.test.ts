import { describe, it, expect } from 'vitest';
import { buildNotificationsForUser } from '../src/client/lib/notifications';
import { sanitizeIntDraft } from '../src/client/lib/warehouseTheme';
import { resolveBucketLabels, type SystemSettingsDto, type TransferDto, type UserPublic } from '../src/shared/types';

const settings: SystemSettingsDto = {
  staffCanSwitchWarehouse: true,
  requirePhotoOnShortReceive: false,
  gdriveFolderId: 'f1',
  gdriveSheetId: 's1',
  gdriveConfigured: false,
  gdriveMode: 'fallback_d1',
  pendingPhotosCount: 0,
};

const baseTransfer: TransferDto = {
  id: 'T-0001',
  fromWarehouseId: 'KRT',
  fromWarehouseName: 'คลังโคราช',
  toWarehouseId: 'BNJ',
  toWarehouseName: 'คลังบางน้ำจืด',
  vehicleId: 'v1',
  vehicleLabel: 'รถ 1 · 70-1234',
  driverId: 'u3',
  driverName: 'วิชัย ขับรถ',
  bucket: 'inUse',
  basketTypeId: 'STD',
  basketTypeName: 'ตะกร้ามาตรฐาน',
  status: 'mgr',
  pickQty: 30,
  delivQty: 30,
  recvQty: null,
  recvByName: null,
  recvNote: '',
  notifyDriver: false,
  driverAck: false,
  resolution: null,
  resolutionNote: '',
  resolvedByName: null,
  cancelReason: '',
  cancelledByName: null,
  cancelledAt: null,
  createdAt: 1000,
  deliveredAt: 2000,
  receivedAt: null,
  resolvedAt: null,
  pickPhotos: [],
  deliverPhotos: [],
  receivePhotos: [],
};

describe('in-app & PWA notification builder', () => {
  it('builds receive notifications only for the warehouse staff is viewing', () => {
    const staffBnj: UserPublic = {
      id: 'u1',
      name: 'สมชาย',
      username: 'somchai',
      role: 'staff',
      warehouseId: 'BNJ',
      lastWarehouseId: 'BNJ',
      isActive: true,
    };
    const staffKrt: UserPublic = { ...staffBnj, id: 'u2', warehouseId: 'KRT', lastWarehouseId: 'KRT' };

    expect(buildNotificationsForUser(staffBnj, settings, [baseTransfer])).toHaveLength(1);
    expect(buildNotificationsForUser(staffKrt, settings, [baseTransfer])).toHaveLength(0);
  });

  it('builds driver lost alerts only when unacknowledged', () => {
    const driver: UserPublic = {
      id: 'u3',
      name: 'วิชัย',
      username: 'wichai',
      role: 'driver',
      warehouseId: null,
      lastWarehouseId: null,
      isActive: true,
    };
    const diffTransfer: TransferDto = {
      ...baseTransfer,
      status: 'diff',
      recvQty: 28,
      recvNote: 'แตก 2 ใบ',
      notifyDriver: true,
      driverAck: false,
    };

    const items = buildNotificationsForUser(driver, settings, [diffTransfer]);
    expect(items).toHaveLength(1);
    expect(items[0].title).toContain('ขาด 2');
    expect(items[0].title).toContain('ตะกร้ามาตรฐาน');

    const acked = { ...diffTransfer, driverAck: true };
    expect(buildNotificationsForUser(driver, settings, [acked])).toHaveLength(0);
  });

  it('scopes branch manager notifications to their assigned warehouse while HQ manager sees all', () => {
    const hqMgr: UserPublic = {
      id: 'u4',
      name: 'มณี',
      username: 'manee',
      role: 'manager',
      warehouseId: null,
      lastWarehouseId: null,
      isActive: true,
    };
    const krabiMgr: UserPublic = {
      ...hqMgr,
      id: 'u-krabi',
      name: 'แชมป์',
      username: 'krabi_mgr',
      warehouseId: 'W3-76FA',
    };
    const toBnj: TransferDto = { ...baseTransfer, id: 'T-0001', toWarehouseId: 'BNJ', status: 'mgr' };
    const toKrabi: TransferDto = {
      ...baseTransfer,
      id: 'T-0002',
      toWarehouseId: 'W3-76FA',
      toWarehouseName: 'คลังกระบี่',
      status: 'diff',
      recvQty: 25,
    };

    expect(buildNotificationsForUser(hqMgr, settings, [toBnj, toKrabi])).toHaveLength(2);
    const krabiItems = buildNotificationsForUser(krabiMgr, settings, [toBnj, toKrabi]);
    expect(krabiItems).toHaveLength(1);
    expect(krabiItems[0].id).toBe('diff-T-0002');
  });

  it('strips leading zeros from numeric quantity inputs and resolves dynamic bucket labels', () => {
    expect(sanitizeIntDraft('0', 1)).toBe('');
    expect(sanitizeIntDraft('05', 1)).toBe('5');
    expect(sanitizeIntDraft('0012', 1)).toBe('12');
    expect(sanitizeIntDraft('10', 1)).toBe('10');
    expect(sanitizeIntDraft('0', 0)).toBe('0');
    expect(sanitizeIntDraft('00', 0)).toBe('0');
    expect(sanitizeIntDraft('05', 0)).toBe('5');

    const labels = resolveBucketLabels({ inUse: 'ใช้งานจริง', empty: '', damaged: 'เสีย', destroy: 'ทิ้ง' });
    expect(labels.inUse).toBe('ใช้งานจริง');
    expect(labels.empty).toBe('ว่าง');
    expect(labels.damaged).toBe('เสีย');
    expect(labels.destroy).toBe('ทิ้ง');
  });

  it('surfaces backup failure and stale pending photo alerts only for admin users', () => {
    const admin: UserPublic = {
      id: 'u5',
      name: 'แอดมิน',
      username: 'admin',
      role: 'admin',
      warehouseId: null,
      lastWarehouseId: null,
      isActive: true,
    };
    const hqMgr: UserPublic = { ...admin, id: 'u4', role: 'manager', username: 'manee' };
    const alertedSettings: SystemSettingsDto = {
      ...settings,
      stalePendingPhotosCount: 3,
      lastBackupFailed: { runId: 'BK-ERR1', at: 5000, error: 'GAS timeout' },
    };

    const adminAlerts = buildNotificationsForUser(admin, alertedSettings, []);
    expect(adminAlerts.some((a) => a.id === 'backup-fail-BK-ERR1' && a.action.type === 'admin_backups')).toBe(true);
    expect(adminAlerts.some((a) => a.id === 'stale-photos-3' && a.action.type === 'admin_backups')).toBe(true);
    expect(buildNotificationsForUser(hqMgr, alertedSettings, [])).toHaveLength(0);
  });

  it('filters driver notifications strictly to transfers assigned to that driver', () => {
    const driver: UserPublic = {
      id: 'u3',
      name: 'วิชัย',
      username: 'wichai',
      role: 'driver',
      warehouseId: null,
      lastWarehouseId: null,
      isActive: true,
    };
    const otherDriverTransfer: TransferDto = {
      ...baseTransfer,
      id: 'T-9999',
      driverId: 'u-other-driver',
      status: 'diff',
      recvQty: 20,
      notifyDriver: true,
      driverAck: false,
    };

    expect(buildNotificationsForUser(driver, settings, [otherDriverTransfer])).toHaveLength(0);
  });
});
