import type { SystemSettingsDto, TransferDto, UserPublic } from '@shared/types';

export interface AppNotificationItem {
  id: string;
  level: 'urgent' | 'info';
  icon: string;
  title: string;
  body: string;
  time: number;
  action:
    | { type: 'staff_recv'; transferId: string }
    | { type: 'driver_lost'; transferId: string }
    | { type: 'driver_way'; transferId: string }
    | { type: 'mgr_jobs'; transferId: string }
    | { type: 'mgr_diffs'; transferId: string }
    | { type: 'admin_backups' };
}

export const OVERDUE_MS = 1440 * 60 * 1000;

export function buildNotificationsForUser(
  user: UserPublic,
  settings: SystemSettingsDto,
  transfers: TransferDto[],
  now = Date.now(),
): AppNotificationItem[] {
  const items: AppNotificationItem[] = [];

  if (user.role === 'staff') {
    const activeWh = (settings.staffCanSwitchWarehouse && user.lastWarehouseId) || user.warehouseId;
    for (const t of transfers) {
      if (t.status === 'mgr' && t.toWarehouseId === activeWh) {
        const typeTag = t.basketTypeName ? ` · ${t.basketTypeName}` : '';
        items.push({
          id: `recv-${t.id}`,
          level: 'urgent',
          icon: '📥',
          title: `รอตรวจรับ ${t.id} (${t.delivQty ?? t.pickQty} หน่วย${typeTag})`,
          body: `${t.fromWarehouseName} → ${t.toWarehouseName} · พนักงานขนส่ง: ${t.driverName}`,
          time: t.deliveredAt || t.createdAt,
          action: { type: 'staff_recv', transferId: t.id },
        });
      }
    }
  } else if (user.role === 'driver') {
    for (const t of transfers) {
      if (t.driverId !== user.id) continue;
      if ((t.status === 'diff' || t.status === 'resolved') && t.notifyDriver && !t.driverAck) {
        const lost = t.pickQty - (t.recvQty ?? 0);
        const typeTag = t.basketTypeName ? ` · ${t.basketTypeName}` : '';
        items.push({
          id: `lost-${t.id}`,
          level: 'urgent',
          icon: '⚠️',
          title: `วัสดุไม่ครบ ${t.id} (ขาด ${lost} หน่วย${typeTag})`,
          body: `คลังรับจริง ${t.recvQty ?? 0} จาก ${t.pickQty} หน่วย${t.recvNote ? ` · ${t.recvNote}` : ''}`,
          time: t.receivedAt || t.createdAt,
          action: { type: 'driver_lost', transferId: t.id },
        });
      } else if (t.status === 'transit' && now - t.createdAt >= OVERDUE_MS) {
        const hrs = Math.floor((now - t.createdAt) / 3_600_000);
        const typeTag = t.basketTypeName ? ` · ${t.basketTypeName}` : '';
        items.push({
          id: `driver-overdue-${t.id}`,
          level: 'urgent',
          icon: '🚚',
          title: `งานค้างส่งมอบเกิน 24 ชม. ${t.id} (${t.pickQty} หน่วย${typeTag})`,
          body: `${t.fromWarehouseName} → ${t.toWarehouseName || '(ยังไม่ระบุปลายทาง)'} · ค้าง ${hrs} ชม.`,
          time: t.createdAt,
          action: { type: 'driver_way', transferId: t.id },
        });
      }
    }
  } else if (user.role === 'manager' || user.role === 'admin') {
    const scopedWh = user.role === 'manager' && user.warehouseId ? user.warehouseId : null;
    for (const t of transfers) {
      if (t.status === 'diff') {
        if (scopedWh && t.toWarehouseId !== scopedWh) continue;
        const lost = t.pickQty - (t.recvQty ?? 0);
        const typeTag = t.basketTypeName ? ` · ${t.basketTypeName}` : '';
        items.push({
          id: `diff-${t.id}`,
          level: 'urgent',
          icon: '⚠️',
          title: `พบวัสดุหาย ${t.id} (${lost} หน่วย${typeTag})`,
          body: `${t.fromWarehouseName} → ${t.toWarehouseName} · พนักงานขนส่ง: ${t.driverName}`,
          time: t.receivedAt || t.createdAt,
          action: { type: 'mgr_diffs', transferId: t.id },
        });
      } else if (t.status === 'mgr') {
        if (scopedWh && t.toWarehouseId !== scopedWh) continue;
        const typeTag = t.basketTypeName ? ` · ${t.basketTypeName}` : '';
        items.push({
          id: `mgr-${t.id}`,
          level: 'info',
          icon: '📥',
          title: `ขนส่งแจ้งส่งมอบ ${t.id} (${t.delivQty ?? t.pickQty} หน่วย${typeTag})`,
          body: `${t.fromWarehouseName} → ${t.toWarehouseName} · รอตรวจรับ`,
          time: t.deliveredAt || t.createdAt,
          action: { type: 'mgr_jobs', transferId: t.id },
        });
      } else if (t.status === 'transit' && now - t.createdAt >= OVERDUE_MS) {
        if (scopedWh && t.fromWarehouseId !== scopedWh && t.toWarehouseId !== scopedWh) continue;
        const hrs = Math.floor((now - t.createdAt) / 3_600_000);
        const typeTag = t.basketTypeName ? ` · ${t.basketTypeName}` : '';
        items.push({
          id: `overdue-${t.id}`,
          level: 'urgent',
          icon: '🚚',
          title: `งานขนส่งค้างเกิน 24 ชม. ${t.id} (${t.pickQty} หน่วย${typeTag})`,
          body: `${t.fromWarehouseName} → ${t.toWarehouseName || '(ยังไม่ระบุปลายทาง)'} · พนักงานขนส่ง: ${t.driverName} (ค้าง ${hrs} ชม.)`,
          time: t.createdAt,
          action: { type: 'mgr_jobs', transferId: t.id },
        });
      }
    }
    if (user.role === 'admin') {
      if (settings.lastBackupFailed) {
        items.push({
          id: `backup-fail-${settings.lastBackupFailed.runId}`,
          level: 'urgent',
          icon: '🚨',
          title: 'สำรองข้อมูล Google Drive รอบล่าสุดไม่สำเร็จ',
          body: settings.lastBackupFailed.error,
          time: settings.lastBackupFailed.at,
          action: { type: 'admin_backups' },
        });
      }
      if ((settings.stalePendingPhotosCount ?? 0) > 0) {
        const dayStart = Math.floor(Date.now() / 86_400_000) * 86_400_000;
        items.push({
          id: `stale-photos-${settings.stalePendingPhotosCount}`,
          level: 'urgent',
          icon: '🖼️',
          title: `มีรูปค้างซิงก์ Google Drive เกิน 24 ชม. (${settings.stalePendingPhotosCount} รูป)`,
          body: 'แตะเพื่อเปิดหน้าสำรองข้อมูลและตรวจสอบการเชื่อมต่อ Google Drive',
          time: settings.lastBackupFailed?.at || dayStart,
          action: { type: 'admin_backups' },
        });
      }
    }
  }

  return items.sort((a, b) => b.time - a.time);
}

export function updatePwaAppBadge(count: number): void {
  const nav = navigator as Navigator & {
    setAppBadge?: (contents?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  try {
    if (count > 0 && typeof nav.setAppBadge === 'function') {
      void nav.setAppBadge(count);
    } else if (count === 0 && typeof nav.clearAppBadge === 'function') {
      void nav.clearAppBadge();
    }
  } catch {
    // Ignore unsupported platforms
  }
}

export async function dispatchDeviceNotification(item: AppNotificationItem): Promise<void> {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg?.active) {
        reg.active.postMessage({
          type: 'SHOW_NOTIFICATION',
          title: item.title,
          body: item.body,
          tag: item.id,
          url: '/',
        });
        return;
      }
    }
    new Notification(item.title, {
      body: item.body,
      icon: '/icon-192.png',
      tag: item.id,
    });
  } catch {
    // Fallback silently on browsers disallowing direct Notification constructor
  }
}
