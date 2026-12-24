import { useEffect, useRef, useState } from 'react';
import {
  BUCKETS,
  DEFAULT_BUCKET_LABELS,
  ROLE_LABELS,
  resolveBucketLabels,
  type AuditLogDto,
  type BackupRunDto,
  type BucketLabelsMap,
  type DailySnapshotDto,
  type Role,
  type SystemSettingsDto,
  type UserPublic,
  type VehicleDto,
  type WarehouseDto,
} from '@shared/types';
import { api } from '../lib/api';
import { formatThaiTime } from '../lib/export';
import { Modal } from '../components/Modal';
import {
  AdminCardAvatarWatermark,
  AdminCardDocWatermark,
  AdminHeroWarehouseArt,
  AdminIdBadgeArt,
} from '../components/Illustrations';

export const ROLE_PILL_CONFIG: Record<Role, { label: string; icon: string; bg: string }> = {
  staff: { label: 'พนักงานคลัง', icon: '📦', bg: '#2563eb' },
  driver: { label: 'พนักงานขนส่ง', icon: '🚚', bg: '#334155' },
  manager: { label: 'ผู้จัดการ', icon: '👑', bg: '#7c3aed' },
  admin: { label: 'Admin', icon: '🛡️', bg: '#ea580c' },
};

export function AdminPage({
  currentUser,
  settings,
  warehouses,
  openModalSignal,
  onClearOpenModal,
  onSettingsUpdated,
  onRefresh,
  onToast,
}: {
  currentUser: UserPublic;
  settings: SystemSettingsDto;
  warehouses: WarehouseDto[];
  openModalSignal?: 'backups' | null;
  onClearOpenModal?: () => void;
  onSettingsUpdated: (next: SystemSettingsDto) => void;
  onRefresh?: () => Promise<void>;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [modal, setModal] = useState<'users' | 'newUser' | 'editUser' | 'audit' | 'vehicles' | 'backups' | null>(null);
  const [users, setUsers] = useState<UserPublic[]>([]);
  const [vehicles, setVehicles] = useState<VehicleDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogDto[]>([]);
  const [backupRuns, setBackupRuns] = useState<BackupRunDto[]>([]);
  const [gdrivePhotosCount, setGdrivePhotosCount] = useState(0);
  const [snapshots, setSnapshots] = useState<DailySnapshotDto[]>([]);
  const [search, setSearch] = useState('');
  const [auditSearch, setAuditSearch] = useState('');
  const [auditKind, setAuditKind] = useState<'all' | 'delete' | 'edit'>('all');
  const [editUser, setEditUser] = useState<UserPublic | null>(null);

  const [uName, setUName] = useState('');
  const [uUsername, setUUsername] = useState('');
  const [uPassword, setUPassword] = useState('');
  const [uRole, setURole] = useState<Role>('staff');
  const [uWh, setUWh] = useState('');
  const [uActive, setUActive] = useState(true);

  const [editVehId, setEditVehId] = useState<string | null>(null);
  const [vLabel, setVLabel] = useState('');
  const [vPlate, setVPlate] = useState('');
  const [vDriver, setVDriver] = useState('');
  const [bridgeStatus, setBridgeStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [webhookInput, setWebhookInput] = useState('');
  const [alertTestStatus, setAlertTestStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);

  const loadAll = async () => {
    const [uRes, vRes, aRes, bRes, sRes] = await Promise.all([
      api.getUsers(),
      api.getVehicles(true),
      api.getAuditLogs(),
      api.getBackups(),
      api.getDailySnapshots('ALL'),
    ]);
    setUsers(uRes.users);
    setVehicles(vRes.vehicles);
    setAuditLogs(aRes.logs);
    setBackupRuns(bRes.runs);
    setGdrivePhotosCount(bRes.gdrivePhotosCount ?? 0);
    onSettingsUpdated(bRes.settings);
    setSnapshots(sRes.snapshots);
  };

  useEffect(() => {
    void loadAll().catch((e) => {
      onToast(e instanceof Error ? e.message : 'โหลดข้อมูลผู้ดูแลระบบไม่สำเร็จ', true);
    });
  }, []);

  useEffect(() => {
    if (openModalSignal) {
      setModal(openModalSignal);
      void loadAll().catch(() => {});
      onClearOpenModal?.();
    }
  }, [openModalSignal, onClearOpenModal]);

  const openModal = (m: typeof modal) => {
    if (m === 'users') setSearch('');
    setModal(m);
    void loadAll().catch(() => {});
  };

  const openUserForm = (u: UserPublic | null) => {
    setEditUser(u);
    setUName(u?.name || '');
    setUUsername(u?.username || '');
    setUPassword('');
    setURole(u?.role || 'staff');
    setUWh(u?.warehouseId || '');
    setUActive(u ? u.isActive : true);
    setModal(u ? 'editUser' : 'newUser');
  };

  const saveUser = async () => {
    if (submittingRef.current) return;
    if (!uName.trim() || !uUsername.trim()) {
      onToast('กรุณากรอกชื่อและชื่อผู้ใช้', true);
      return;
    }
    if (!editUser && !uPassword) {
      onToast('กรุณากรอกรหัสผ่านอย่างน้อย 4 ตัวอักษร', true);
      return;
    }
    if (uPassword && (uPassword.trim().length < 4 || uPassword !== uPassword.trim())) {
      onToast('รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร และห้ามเป็นช่องว่างล้วนหรือเว้นวรรคหัวท้าย', true);
      return;
    }
    const targetRole = editUser && editUser.id === currentUser.id ? editUser.role : uRole;
    if (targetRole === 'staff' && !uWh && !settings.staffCanSwitchWarehouse) {
      onToast('กรุณาเลือกคลังประจำสำหรับพนักงานคลัง (ระบบปิดโหมดสลับคลังอยู่)', true);
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      const whId = (targetRole === 'staff' || targetRole === 'manager') && uWh ? uWh : null;
      if (editUser) {
        await api.updateUser(editUser.id, {
          name: uName.trim(),
          username: uUsername.trim().toLowerCase(),
          password: uPassword || undefined,
          role: editUser.id === currentUser.id ? undefined : uRole,
          warehouseId: whId,
          isActive: editUser.id === currentUser.id ? undefined : uActive,
        });
      } else {
        await api.createUser({
          name: uName.trim(),
          username: uUsername.trim().toLowerCase(),
          password: uPassword,
          role: uRole,
          warehouseId: whId,
        });
      }
      onToast('บันทึกผู้ใช้แล้ว');
      await Promise.all([loadAll(), onRefresh?.()]);
      setModal('users');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const toggleUserActive = async (u: UserPublic, nextActive: boolean) => {
    if (submittingRef.current || busy) return;
    if (!nextActive && !window.confirm(`ปิดการใช้งานผู้ใช้ ${u.name} ?`)) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      if (nextActive) {
        await api.updateUser(u.id, { name: u.name, username: u.username, isActive: true });
        onToast('เปิดใช้งานผู้ใช้แล้ว');
      } else {
        await api.deleteUser(u.id);
        onToast('ปิดการใช้งานแล้ว');
      }
      await Promise.all([loadAll(), onRefresh?.()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'อัปเดตสถานะไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const startEditVehicle = (v: VehicleDto) => {
    setEditVehId(v.id);
    setVLabel(v.label);
    setVPlate(v.plateNo);
    setVDriver(v.defaultDriverId || '');
  };

  const resetVehForm = () => {
    setEditVehId(null);
    setVLabel('');
    setVPlate('');
    setVDriver('');
  };

  const saveVehicle = async () => {
    if (submittingRef.current) return;
    if (!vLabel.trim() || !vPlate.trim()) {
      onToast('กรุณากรอกชื่อรถและทะเบียนรถ', true);
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      if (editVehId) {
        await api.updateVehicle(editVehId, {
          label: vLabel.trim(),
          plateNo: vPlate.trim(),
          defaultDriverId: vDriver || null,
        });
        onToast('แก้ไขรถขนส่งแล้ว');
      } else {
        await api.createVehicle({
          label: vLabel.trim(),
          plateNo: vPlate.trim(),
          defaultDriverId: vDriver || null,
        });
        onToast('เพิ่มรถขนส่งแล้ว');
      }
      resetVehForm();
      await Promise.all([loadAll(), onRefresh?.()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกรถไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const toggleVehicle = async (v: VehicleDto) => {
    if (submittingRef.current || busy) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      await api.updateVehicle(v.id, { isActive: !v.isActive });
      await Promise.all([loadAll(), onRefresh?.()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'อัปเดตไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const removeVehicle = async (v: VehicleDto) => {
    if (submittingRef.current || busy) return;
    if (
      !window.confirm(
        `ยืนยันลบรถ "${v.label}" (${v.plateNo}) ออกจากระบบ?\n\nหมายเหตุ: ลบได้เฉพาะรถที่ยังไม่เคยมีงานขนส่งหรือใบเบิกวัสดุ`,
      )
    ) {
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      await api.deleteVehicle(v.id);
      onToast(`ลบรถ "${v.label}" แล้ว`);
      await Promise.all([loadAll(), onRefresh?.()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ลบรถไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const bucketLabels = resolveBucketLabels(settings.bucketLabels);
  const [labelDraft, setLabelDraft] = useState<BucketLabelsMap>(() => bucketLabels);

  useEffect(() => {
    setLabelDraft(resolveBucketLabels(settings.bucketLabels));
  }, [
    settings.bucketLabels?.inUse,
    settings.bucketLabels?.empty,
    settings.bucketLabels?.damaged,
    settings.bucketLabels?.destroy,
  ]);

  const saveBucketLabels = async (draft: BucketLabelsMap) => {
    if (submittingRef.current) return;
    const cleaned = resolveBucketLabels(draft);
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.updateSettings({ bucketLabels: cleaned });
      setLabelDraft(resolveBucketLabels(res.settings.bucketLabels));
      onSettingsUpdated(res.settings);
      onToast('บันทึกชื่อสถานะวัสดุแล้ว');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกชื่อสถานะไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const toggleSetting = async (
    key: 'staffCanSwitchWarehouse' | 'requirePhotoOnShortReceive' | 'requirePhotoOnTransferDamage',
    val: boolean,
  ) => {
    if (submittingRef.current || busy) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.updateSettings({ [key]: val });
      onSettingsUpdated(res.settings);
      onToast('อัปเดตการตั้งค่าแล้ว');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'อัปเดตไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const testBackupBridge = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.testBackupConnection();
      if (res.ok) {
        setBridgeStatus({
          ok: true,
          msg: `เชื่อมต่อ Google Apps Script สำเร็จ (${res.status || 'ready'}${res.sheets ? ` · ${res.sheets.length} แท็บ` : ''})`,
        });
      } else {
        setBridgeStatus({ ok: false, msg: `ยังไม่พร้อมเชื่อมต่อ: ${res.error || res.mode}` });
      }
    } catch (e) {
      setBridgeStatus({ ok: false, msg: e instanceof Error ? e.message : 'ตรวจสอบการเชื่อมต่อไม่สำเร็จ' });
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const saveWebhook = async () => {
    const trimmed = webhookInput.trim();
    if (!trimmed) {
      onToast('กรุณากรอก Webhook URL', true);
      return;
    }
    if (submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.updateSettings({ alertWebhookUrl: trimmed });
      setWebhookInput('');
      onSettingsUpdated(res.settings);
      onToast('บันทึก Webhook แล้ว');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึก Webhook ไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const clearWebhook = async () => {
    if (!settings.alertWebhookConfigured || submittingRef.current) return;
    if (!window.confirm('ยืนยันล้าง Webhook URL ออกจากระบบ?')) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.updateSettings({ alertWebhookUrl: '' });
      setWebhookInput('');
      setAlertTestStatus(null);
      onSettingsUpdated(res.settings);
      onToast('ล้าง Webhook URL เรียบร้อยแล้ว');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ล้าง Webhook ไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const testAlert = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.testAlertNotification();
      if (res.ok) {
        setAlertTestStatus({
          ok: true,
          msg: `ส่งการแจ้งเตือนทดสอบสำเร็จ${res.channels.length ? ` (${res.channels.join(', ')})` : ''}`,
        });
        onToast('ส่งการแจ้งเตือนทดสอบแล้ว');
      } else {
        setAlertTestStatus({
          ok: false,
          msg: res.errors.length ? `ส่งไม่สำเร็จ: ${res.errors.join(', ')}` : 'ส่งการแจ้งเตือนไม่สำเร็จ',
        });
        onToast('ส่งการแจ้งเตือนทดสอบไม่สำเร็จ', true);
      }
    } catch (e) {
      setAlertTestStatus({
        ok: false,
        msg: e instanceof Error ? e.message : 'ทดสอบการแจ้งเตือนไม่สำเร็จ',
      });
      onToast(e instanceof Error ? e.message : 'ทดสอบการแจ้งเตือนไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const runBackupNow = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.runBackupNow();
      onToast(
        res.status === 'success'
          ? `สำรองข้อมูลขึ้น Google Drive สำเร็จ (ซิงก์รูป ${res.photosSynced} ไฟล์)`
          : res.errorMessage || 'สำรองข้อมูลไม่สำเร็จ',
        res.status !== 'success',
      );
      await loadAll().catch(() => {});
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'สำรองข้อมูลไม่สำเร็จ', true);
      await loadAll().catch(() => {});
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const runMigratePhotosToR2 = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.migratePhotosToR2();
      setGdrivePhotosCount(res.remaining);
      onToast(
        res.remaining > 0
          ? `ย้ายรูปขึ้น R2 แล้ว ${res.synced} รูป (คงเหลือ ${res.remaining} รูป${res.failed > 0 ? `, ไม่สำเร็จ ${res.failed}` : ''})`
          : `ย้ายรูปขึ้น Cloudflare R2 ครบทั้งหมด (${res.synced} รูป)`,
      );
      await loadAll().catch(() => {});
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ย้ายรูปขึ้น R2 ไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const q = search.trim().toLowerCase();
  const whName = (id: string | null) => warehouses.find((w) => w.id === id)?.name || '-';
  const filteredUsers = users.filter((u) => {
    if (!q) return true;
    const roleInfo = ROLE_PILL_CONFIG[u.role];
    return [u.name, u.username, roleInfo?.label || ROLE_LABELS[u.role], whName(u.warehouseId)]
      .join(' ')
      .toLowerCase()
      .includes(q);
  });

  const activeUserCount = users.filter((u) => u.isActive).length;

  return (
    <div className="admin-page-container">
      <div className="admin-head-block">
        <div className="admin-head-icon">👥</div>
        <div>
          <h1 className="admin-title">ผู้ใช้และสิทธิ์</h1>
          <p className="admin-subtitle">จัดการบัญชีผู้ใช้งานและกำหนดสิทธิ์การเข้าระบบ</p>
        </div>
      </div>

      {/* Hero Banner Wrapper matching target design */}
      <div className="admin-hero-banner">
        <div className="admin-hero-left-art" aria-hidden="true">
          <AdminIdBadgeArt width={150} height={140} />
        </div>

        <div className="admin-hero-cards-grid">
          <button
            type="button"
            className="admin-hero-card admin-hero-card-blue"
            onClick={() => openModal('users')}
          >
            <div className="admin-card-header">
              <div className="admin-card-icon-wrap">
                <span className="admin-card-icon">👥</span>
              </div>
              <div className="admin-card-text">
                <div className="admin-card-title">ผู้ใช้และสิทธิ์</div>
                <div className="admin-card-desc">จัดการผู้ใช้ ค้นหา เพิ่ม แก้ไข และลบ</div>
              </div>
            </div>
            <div className="admin-card-footer">
              <div className="admin-card-pill">
                <span>👥 {activeUserCount} คน</span>
              </div>
              <div className="admin-card-chevron">›</div>
            </div>
            <div className="admin-card-watermark" aria-hidden="true">
              <AdminCardAvatarWatermark />
            </div>
          </button>

          <button
            type="button"
            className="admin-hero-card admin-hero-card-white"
            onClick={() => openModal('audit')}
          >
            <div className="admin-card-header">
              <div className="admin-card-icon-wrap admin-card-icon-blue">
                <span className="admin-card-icon">📄</span>
              </div>
              <div className="admin-card-text">
                <div className="admin-card-title">ประวัติการแก้ไขข้อมูล</div>
                <div className="admin-card-desc">ดูประวัติการเปลี่ยนแปลงข้อมูลในระบบ</div>
              </div>
            </div>
            <div className="admin-card-footer">
              <div className="admin-card-pill admin-card-pill-gray">
                <span>🕒 {auditLogs.length} รายการ</span>
              </div>
              <div className="admin-card-chevron">›</div>
            </div>
            <div className="admin-card-watermark" aria-hidden="true">
              <AdminCardDocWatermark />
            </div>
          </button>
        </div>

        <div className="admin-hero-right-art" aria-hidden="true">
          <AdminHeroWarehouseArt width={140} height={120} />
        </div>
      </div>

      {/* Quick secondary management links */}
      <div className="grid g2" style={{ marginTop: 16 }}>
        <button
          type="button"
          onClick={() => openModal('vehicles')}
          className="admin-sub-card"
          style={{ background: 'linear-gradient(135deg, #0891b2 0%, #0e7490 100%)' }}
        >
          <div style={{ fontSize: 20, fontWeight: 800 }}>🚚 ทะเบียนรถขนส่ง</div>
          <div style={{ opacity: 0.92, marginTop: 4, fontSize: 14 }}>
            {vehicles.filter((v) => v.isActive).length} คัน · จัดการรถ ›
          </div>
        </button>

        <button
          type="button"
          onClick={() => openModal('backups')}
          className="admin-sub-card"
          style={{ background: 'linear-gradient(135deg, #15803d 0%, #166534 100%)' }}
        >
          <div style={{ fontSize: 20, fontWeight: 800 }}>☁️ Google Drive &amp; สำรองข้อมูล</div>
          <div style={{ opacity: 0.92, marginTop: 4, fontSize: 14 }}>
            {settings.gdriveConfigured ? `เชื่อมต่อแล้ว (${settings.gdriveMode})` : 'รอกำหนด Secret'} · รอซิงก์{' '}
            {settings.pendingPhotosCount} รูป ›
          </div>
        </button>
      </div>

      {/* Policies Card */}
      <div className="card" style={{ marginTop: 16 }}>
        <h2 style={{ marginTop: 0 }}>⚙️ นโยบายการทำงาน</h2>
        <label className="row sp" style={{ padding: '8px 0', cursor: 'pointer' }}>
          <span>อนุญาตให้พนักงานคลังสลับดู/รับงานข้ามคลังได้</span>
          <input
            type="checkbox"
            checked={settings.staffCanSwitchWarehouse}
            onChange={(e) => void toggleSetting('staffCanSwitchWarehouse', e.target.checked)}
            style={{ width: 22, height: 22 }}
          />
        </label>
        <label className="row sp" style={{ padding: '8px 0', cursor: 'pointer', borderTop: '1px solid var(--line)' }}>
          <span>บังคับพนักงานคลังถ่ายรูปหลักฐานเมื่อนับวัสดุไม่ครบ</span>
          <input
            type="checkbox"
            checked={settings.requirePhotoOnShortReceive}
            onChange={(e) => void toggleSetting('requirePhotoOnShortReceive', e.target.checked)}
            style={{ width: 22, height: 22 }}
          />
        </label>
        <label className="row sp" style={{ padding: '8px 0', cursor: 'pointer', borderTop: '1px solid var(--line)' }}>
          <span>บังคับถ่ายรูปหลักฐานตอนเบิก ส่งมอบ และแจ้งชำรุด (อย่างน้อย 1 รูป)</span>
          <input
            type="checkbox"
            checked={settings.requirePhotoOnTransferDamage ?? true}
            onChange={(e) => void toggleSetting('requirePhotoOnTransferDamage', e.target.checked)}
            style={{ width: 22, height: 22 }}
          />
        </label>

        <div style={{ borderTop: '1px solid var(--line)', paddingTop: 12, marginTop: 8 }}>
          <div className="row sp" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
            <div>
              <b>🏷️ ชื่อสถานะวัสดุทั้ง 4 ช่อง (ค่ากลางทั้งระบบ)</b>
              <div className="muted" style={{ fontSize: 13 }}>
                แก้ไขชื่อค่ากลางที่แสดงบนแดชบอร์ด ตั้งค่า รายงาน และใบพิมพ์
                (หากต้องการตั้งชื่อแยกเฉพาะแต่ละประเภท ไปที่เมนู ⚙️ ตั้งค่าคลัง → 🏷️ ชื่อสถานะ)
              </div>
            </div>
            <button
              type="button"
              className="btn sm sec"
              disabled={busy}
              onClick={() => void saveBucketLabels(DEFAULT_BUCKET_LABELS)}
            >
              คืนค่าเริ่มต้น
            </button>
          </div>
          <div className="grid g2" style={{ gap: 8 }}>
            {BUCKETS.map((b) => (
              <div key={b} style={{ minWidth: 0 }}>
                <label style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>
                  ช่อง {DEFAULT_BUCKET_LABELS[b]}
                </label>
                <input
                  value={labelDraft[b]}
                  maxLength={40}
                  onChange={(e) => setLabelDraft((prev) => ({ ...prev, [b]: e.target.value }))}
                  placeholder={DEFAULT_BUCKET_LABELS[b]}
                  style={{ width: '100%', minWidth: 0 }}
                />
              </div>
            ))}
          </div>
          <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn sm"
              disabled={busy}
              onClick={() => void saveBucketLabels(labelDraft)}
            >
              💾 บันทึกชื่อสถานะ
            </button>
          </div>
        </div>
      </div>

      {/* Webhook / LINE Alerts Card */}
      <div className="card" style={{ marginTop: 16 }}>
        <h2 style={{ marginTop: 0 }}>🔔 การแจ้งเตือนผ่าน Webhook / LINE</h2>
        <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
          ตั้งค่า Webhook URL (เช่น LINE Notify หรือกลุ่ม LINE) เพื่อรับการแจ้งเตือนอัตโนมัติเมื่อมีเหตุการณ์สำคัญในระบบ
        </div>
        <div className="row sp" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
          <b>สถานะปัจจุบัน:</b>{' '}
          {settings.alertWebhookConfigured ? (
            <span className="st s-received">✓ กำหนด Webhook แล้ว</span>
          ) : (
            <span className="st s-diff">ยังไม่กำหนด Webhook</span>
          )}
        </div>
        {settings.alertWebhookConfigured && settings.alertWebhookPreview && (
          <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
            {settings.alertWebhookPreview}
          </div>
        )}
        <div className="row" style={{ gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 240px', minWidth: 0 }}>
            <label style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>Webhook URL</label>
            <input
              value={webhookInput}
              maxLength={500}
              onChange={(e) => setWebhookInput(e.target.value)}
              placeholder="https://notify-api.line.me/api/notify หรือ Webhook URL อื่น ๆ"
              style={{ width: '100%', minWidth: 0 }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void saveWebhook();
              }}
            />
          </div>
          <button
            type="button"
            className="btn sm"
            disabled={busy || !webhookInput.trim()}
            onClick={() => void saveWebhook()}
          >
            💾 บันทึก Webhook
          </button>
          <button
            type="button"
            className="btn sm sec"
            disabled={busy || !settings.alertWebhookConfigured}
            onClick={() => void testAlert()}
          >
            🔔 ทดสอบการแจ้งเตือน
          </button>
          {settings.alertWebhookConfigured && (
            <button
              type="button"
              className="btn sm red"
              disabled={busy}
              onClick={() => void clearWebhook()}
            >
              🗑️ ล้าง Webhook
            </button>
          )}
        </div>
        {alertTestStatus && (
          <div className={alertTestStatus.ok ? 'ok' : 'warn'} style={{ marginTop: 10, fontSize: 15, padding: 10 }}>
            {alertTestStatus.ok ? '✓ ' : '⚠️ '}
            {alertTestStatus.msg}
          </div>
        )}
      </div>

      {/* Users Modal matching target reference */}
      {modal === 'users' && (
        <Modal
          title="👥 ผู้ใช้และสิทธิ์"
          color="linear-gradient(135deg, #1d4ed8 0%, #2563eb 100%)"
          maxWidth="940px"
          onClose={() => !busy && setModal(null)}
        >
          <div className="admin-modal-top-bar">
            <div className="admin-search-input-wrap">
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="🔍 ค้นหาชื่อ / ชื่อผู้ใช้ / บทบาท / คลัง"
                className="admin-search-input"
              />
            </div>
            <button type="button" className="admin-add-user-btn" onClick={() => openUserForm(null)}>
              ＋ เพิ่มผู้ใช้
            </button>
          </div>

          <div className="scroll admin-users-table-wrap admin-desktop-only">
            <table className="admin-users-table">
              <thead>
                <tr>
                  <th>ชื่อ</th>
                  <th>ผู้ใช้</th>
                  <th>บทบาท</th>
                  <th>คลัง</th>
                  <th style={{ textAlign: 'center' }}>สถานะ</th>
                  <th style={{ textAlign: 'center', width: 170 }}>จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {filteredUsers.map((u) => {
                  const cfg = ROLE_PILL_CONFIG[u.role] || {
                    label: ROLE_LABELS[u.role],
                    icon: '👤',
                    bg: '#1d4ed8',
                  };
                  const isSelf = u.id === currentUser.id;
                  return (
                    <tr key={u.id} style={u.isActive ? undefined : { opacity: 0.68 }}>
                      <td>
                        <div className="admin-user-cell">
                          <div className="admin-user-avatar">👤</div>
                          <div>
                            <span className="admin-user-name">{u.name}</span>
                            {isSelf && <span className="admin-user-you"> (คุณ)</span>}
                          </div>
                        </div>
                      </td>
                      <td className="admin-username-cell">{u.username}</td>
                      <td>
                        <span className="admin-role-pill" style={{ background: cfg.bg }}>
                          <span style={{ marginRight: 4 }}>{cfg.icon}</span>
                          {cfg.label}
                        </span>
                      </td>
                      <td className="admin-wh-cell">{whName(u.warehouseId)}</td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        {u.isActive ? (
                          <span className="st s-received">ใช้งานอยู่</span>
                        ) : (
                          <span className="st s-diff">ปิดใช้งาน</span>
                        )}
                      </td>
                      <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <div className="admin-table-actions">
                          <button
                            type="button"
                            className="admin-btn-action-edit"
                            onClick={() => openUserForm(u)}
                          >
                            ✏️ แก้ไข
                          </button>
                          {u.isActive ? (
                            <button
                              type="button"
                              className="admin-btn-action-del"
                              disabled={isSelf}
                              title={isSelf ? 'ไม่สามารถลบบัญชีของตนเองได้' : 'ลบ / ปิดการใช้งาน'}
                              onClick={() => void toggleUserActive(u, false)}
                            >
                              🗑️ ลบ
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="admin-btn-action-restore"
                              onClick={() => void toggleUserActive(u, true)}
                            >
                              ✓ เปิดใช้
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="admin-mobile-only admin-user-cards-list">
            {filteredUsers.map((u) => {
              const cfg = ROLE_PILL_CONFIG[u.role] || {
                label: ROLE_LABELS[u.role],
                icon: '👤',
                bg: '#1d4ed8',
              };
              const isSelf = u.id === currentUser.id;
              return (
                <div key={u.id} className="admin-mobile-user-card">
                  <div className="admin-mcard-top">
                    <div className="admin-user-cell">
                      <div className="admin-user-avatar">👤</div>
                      <div>
                        <div className="admin-user-name">{u.name}</div>
                        <div className="admin-mcard-sub">
                          @{u.username} {isSelf && <span className="admin-user-you">(คุณ)</span>}
                        </div>
                      </div>
                    </div>
                    <span className="admin-role-pill" style={{ background: cfg.bg }}>
                      <span style={{ marginRight: 4 }}>{cfg.icon}</span>
                      {cfg.label}
                    </span>
                  </div>
                  <div className="admin-mcard-middle">
                    <span className="admin-mcard-wh">
                      🏢 คลัง: <b>{whName(u.warehouseId)}</b>
                    </span>
                    {u.isActive ? (
                      <span className="st s-received">ใช้งานอยู่</span>
                    ) : (
                      <span className="st s-diff">ปิดใช้งาน</span>
                    )}
                  </div>
                  <div className="admin-mcard-actions">
                    <button type="button" className="admin-btn-action-edit" onClick={() => openUserForm(u)}>
                      ✏️ แก้ไขข้อมูล
                    </button>
                    {u.isActive ? (
                      <button
                        type="button"
                        className="admin-btn-action-del"
                        disabled={isSelf}
                        title={isSelf ? 'ไม่สามารถลบบัญชีของตนเองได้' : 'ลบ / ปิดการใช้งาน'}
                        onClick={() => void toggleUserActive(u, false)}
                      >
                        🗑️ ลบ
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="admin-btn-action-restore"
                        onClick={() => void toggleUserActive(u, true)}
                      >
                        ✓ เปิดใช้งาน
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </Modal>
      )}

      {/* New/Edit User Modal */}
      {(modal === 'newUser' || modal === 'editUser') && (
        <Modal
          title={editUser ? `✏️ แก้ไข ${editUser.name}` : '＋ เพิ่มผู้ใช้'}
          color={editUser ? ROLE_PILL_CONFIG[editUser.role]?.bg || '#1d4ed8' : '#1d4ed8'}
          closeOnBackdrop={false}
          onClose={() => !busy && setModal('users')}
        >
          <div className="form">
            <div>
              <label>ชื่อ</label>
              <input value={uName} onChange={(e) => setUName(e.target.value)} />
            </div>
            <div>
              <label>ชื่อผู้ใช้</label>
              <input value={uUsername} onChange={(e) => setUUsername(e.target.value)} />
            </div>
            <div>
              <label>รหัสผ่าน{editUser ? ' (เว้นว่าง = ไม่เปลี่ยน)' : ''}</label>
              <input
                type="password"
                value={uPassword}
                onChange={(e) => setUPassword(e.target.value)}
                placeholder={editUser ? '••••' : 'อย่างน้อย 4 ตัวอักษร'}
              />
            </div>
            <div>
              <label>บทบาท</label>
              <select
                value={uRole}
                disabled={editUser?.id === currentUser.id}
                onChange={(e) => {
                  const r = e.target.value as Role;
                  setURole(r);
                  if (r === 'admin' || r === 'driver') setUWh('');
                }}
              >
                {(Object.entries(ROLE_PILL_CONFIG) as [Role, { label: string; icon: string }][]).map(
                  ([k, cfg]) => (
                    <option key={k} value={k}>
                      {cfg.icon} {cfg.label}
                    </option>
                  ),
                )}
              </select>
            </div>
            {(uRole === 'staff' || uRole === 'manager') && (
              <div>
                <label>คลังประจำ</label>
                <select value={uWh} onChange={(e) => setUWh(e.target.value)}>
                  <option value="">
                    {uRole === 'manager' ? 'ทุกคลัง (ส่วนกลาง / ไม่จำกัดสาขา)' : '-'}
                  </option>
                  {uWh && !warehouses.some((w) => w.id === uWh) && (
                    <option value={uWh} disabled>
                      คลังเดิมถูกปิดใช้งานแล้ว ({uWh}) — กรุณาเลือกคลังใหม่
                    </option>
                  )}
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
                {uRole === 'staff' && (
                  <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                    {settings.staffCanSwitchWarehouse
                      ? 'กำหนดคลังเริ่มต้นของพนักงานคลัง (สามารถสลับดูคลังอื่นได้ตามการตั้งค่าปัจจุบัน)'
                      : 'ระบบปิดสิทธิ์สลับคลังอยู่ — กรุณากำหนดคลังประจำให้พนักงานคลัง'}
                  </div>
                )}
                {uRole === 'manager' && (
                  <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                    กำหนดคลังประจำเพื่อให้ผู้จัดการเห็นและดูแลข้อมูลทั้งหมดเฉพาะในคลังตัวเอง (ส่วน Admin เห็นทุกคลัง)
                  </div>
                )}
              </div>
            )}
            {editUser && editUser.id !== currentUser.id && (
              <div>
                <label>สถานะบัญชี</label>
                <select value={uActive ? '1' : '0'} onChange={(e) => setUActive(e.target.value === '1')}>
                  <option value="1">ใช้งานอยู่</option>
                  <option value="0">ปิดใช้งาน</option>
                </select>
              </div>
            )}
          </div>
          {editUser?.id === currentUser.id && (
            <div className="muted" style={{ marginTop: 8 }}>
              เปลี่ยนบทบาทของตัวเองไม่ได้
            </div>
          )}
          <div className="row" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="btn green sm"
              disabled={busy}
              onClick={() => void saveUser()}
            >
              ✓ บันทึก
            </button>
            <button
              type="button"
              className="btn sec sm"
              disabled={busy}
              onClick={() => setModal('users')}
            >
              ยกเลิก
            </button>
          </div>
        </Modal>
      )}

      {/* Vehicles Modal */}
      {modal === 'vehicles' && (
        <Modal
          title="🚚 ทะเบียนรถขนส่ง"
          color="#0891b2"
          maxWidth="760px"
          onClose={() => {
            if (!busy) {
              resetVehForm();
              setModal(null);
            }
          }}
        >
          <div className="form" style={{ marginBottom: 14 }}>
            <div>
              <label>ชื่อเรียกรถ</label>
              <input
                value={vLabel}
                onChange={(e) => setVLabel(e.target.value)}
                placeholder="เช่น รถ 4 · 73-4567"
              />
            </div>
            <div>
              <label>เลขทะเบียน</label>
              <input
                value={vPlate}
                onChange={(e) => setVPlate(e.target.value)}
                placeholder="เช่น 73-4567"
              />
            </div>
            <div>
              <label>พนักงานขนส่งประจำ (ถ้ามี)</label>
              <select value={vDriver} onChange={(e) => setVDriver(e.target.value)}>
                <option value="">— ไม่ระบุ —</option>
                {vDriver && !users.some((u) => u.id === vDriver && u.role === 'driver' && u.isActive) && (
                  <option value={vDriver} disabled>
                    {users.find((u) => u.id === vDriver)?.name || vDriver} (ปิดใช้งานอยู่)
                  </option>
                )}
                {users
                  .filter((u) => u.role === 'driver' && u.isActive)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
              </select>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <button
                type="button"
                className="btn green sm"
                disabled={busy}
                onClick={() => void saveVehicle()}
              >
                {editVehId ? '✓ บันทึกการแก้ไข' : '＋ เพิ่มรถ'}
              </button>
              {editVehId && (
                <button type="button" className="btn sec sm" onClick={resetVehForm}>
                  ยกเลิก
                </button>
              )}
            </div>
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>ชื่อรถ</th>
                  <th>ทะเบียน</th>
                  <th>พนักงานขนส่งประจำ</th>
                  <th>สถานะ</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {vehicles.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <b>{v.label}</b>
                    </td>
                    <td>{v.plateNo}</td>
                    <td>{users.find((u) => u.id === v.defaultDriverId)?.name || '-'}</td>
                    <td>
                      {v.isActive ? (
                        <span className="st s-received">ใช้งาน</span>
                      ) : (
                        <span className="st s-diff">ปิด</span>
                      )}
                    </td>
                    <td style={{ whiteSpace: 'nowrap' }}>
                      <button
                        type="button"
                        className="btn sm sec"
                        disabled={busy}
                        onClick={() => startEditVehicle(v)}
                      >
                        ✏️ แก้ไข
                      </button>{' '}
                      <button
                        type="button"
                        className="btn sm sec"
                        disabled={busy}
                        onClick={() => void toggleVehicle(v)}
                      >
                        {v.isActive ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                      </button>{' '}
                      <button
                        type="button"
                        className="btn sm sec"
                        disabled={busy}
                        style={{ color: '#b91c1c', borderColor: '#fecaca' }}
                        onClick={() => void removeVehicle(v)}
                      >
                        🗑️ ลบ
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Modal>
      )}

      {/* Backups & Snapshots Modal */}
      {modal === 'backups' && (
        <Modal
          title="☁️ Google Drive & สำรองข้อมูล"
          color="#15803d"
          maxWidth="840px"
          onClose={() => !busy && setModal(null)}
        >
          <div className="card" style={{ boxShadow: 'none', background: '#f8fafc' }}>
            <div>
              <b>โฟลเดอร์ปลายทาง:</b>{' '}
              <a
                href={`https://drive.google.com/drive/folders/${settings.gdriveFolderId}`}
                target="_blank"
                rel="noreferrer"
              >
                ระบบจัดการวัสดุหมุนเวียน ({settings.gdriveFolderId})
              </a>
            </div>
            <div style={{ marginTop: 6 }}>
              <b>Google Sheet ฐานข้อมูล:</b>{' '}
              <a
                href={`https://docs.google.com/spreadsheets/d/${settings.gdriveSheetId}/edit`}
                target="_blank"
                rel="noreferrer"
              >
                ฐานตารางข้อมูลระบบจัดการวัสดุหมุนเวียน ({settings.gdriveSheetId})
              </a>
            </div>
            <div style={{ marginTop: 6 }}>
              <b>โหมดจัดเก็บ:</b>{' '}
              {settings.gdriveMode === 'oauth2'
                ? 'Google Drive API v3 (OAuth 2.0)'
                : settings.gdriveMode === 'gas_bridge'
                  ? 'Google Apps Script Bridge'
                  : 'โหมดสำรองใน D1 (รอกำหนด Google Drive Secret)'}
            </div>
            <div style={{ marginTop: 6 }}>
              <b>รูปที่รอซิงก์ขึ้น R2 / Drive:</b> {settings.pendingPhotosCount} รูป ·{' '}
              <b>รูปเก่าบน Drive (รอโอนไป R2):</b> {gdrivePhotosCount} รูป ·{' '}
              <b>สำรองอัตโนมัติ:</b> ทุกวันเวลา 02:00 น. (ICT)
            </div>
            <div className="row" style={{ marginTop: 12, flexWrap: 'wrap', gap: 8 }}>
              <button
                type="button"
                className="btn green sm"
                disabled={busy}
                onClick={() => void runBackupNow()}
              >
                {busy ? 'กำลังทำงาน...' : '💾 สำรองข้อมูลและซิงก์รูปทันที'}
              </button>
              {gdrivePhotosCount > 0 && (
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  onClick={() => void runMigratePhotosToR2()}
                >
                  {busy ? 'กำลังย้ายรูป...' : `☁️ ย้ายรูปเก่าจาก Drive → R2 (${gdrivePhotosCount})`}
                </button>
              )}
              <button
                type="button"
                className="btn sec sm"
                disabled={busy}
                onClick={() => void testBackupBridge()}
              >
                🔌 ทดสอบเชื่อมต่อ Apps Script
              </button>
            </div>
            {bridgeStatus && (
              <div
                className={bridgeStatus.ok ? 'ok' : 'warn'}
                style={{ marginTop: 10, fontSize: 15, padding: 10 }}
              >
                {bridgeStatus.ok ? '✓ ' : '⚠️ '}
                {bridgeStatus.msg}
              </div>
            )}
          </div>

          <h3>ประวัติการสำรองข้อมูล</h3>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>เวลา</th>
                  <th>รูปแบบ</th>
                  <th>สถานะ</th>
                  <th>ซิงก์รูป</th>
                  <th>รายละเอียด</th>
                </tr>
              </thead>
              <tbody>
                {backupRuns.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="muted">
                      ยังไม่มีประวัติการสำรองข้อมูล
                    </td>
                  </tr>
                ) : (
                  backupRuns.map((r) => (
                    <tr key={r.id}>
                      <td>{formatThaiTime(r.startedAt)}</td>
                      <td>{r.triggerType === 'cron' ? 'อัตโนมัติ' : 'กดเอง'}</td>
                      <td>
                        <span
                          className={`st ${r.status === 'success' ? 's-received' : r.status === 'running' ? 's-mgr' : 's-diff'}`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td>{r.photosSynced}</td>
                      <td>
                        {r.files
                          .map((f) =>
                            f.kind === 'google_sheet' || f.name === 'ฐานตารางข้อมูลระบบวัสดุสินค้า'
                              ? 'ฐานตารางข้อมูลระบบจัดการวัสดุหมุนเวียน'
                              : f.name,
                          )
                          .join(', ')}
                        {r.errorMessage && <div style={{ color: '#b91c1c' }}>{r.errorMessage}</div>}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <h3 style={{ marginTop: 18 }}>Daily Stock Snapshots (ย้อนหลัง)</h3>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>วันที่</th>
                  <th>รวม</th>
                  <th>{bucketLabels.inUse}</th>
                  <th>{bucketLabels.empty}</th>
                  <th>{bucketLabels.damaged}</th>
                  <th>{bucketLabels.destroy}</th>
                  <th>ขนส่ง</th>
                  <th>รอตรวจ</th>
                </tr>
              </thead>
              <tbody>
                {snapshots.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="muted">
                      ยังไม่มีข้อมูล Snapshot รายวัน
                    </td>
                  </tr>
                ) : (
                  snapshots.map((s) => (
                    <tr key={`${s.snapshotDate}-${s.warehouseId}`}>
                      <td>{s.snapshotDate}</td>
                      <td>
                        <b>{s.total}</b>
                      </td>
                      <td>{s.inUse}</td>
                      <td>{s.empty}</td>
                      <td>{s.damaged}</td>
                      <td>{s.destroy}</td>
                      <td>{s.inTransit}</td>
                      <td>{s.inReview}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Modal>
      )}

      {/* Audit Modal */}
      {modal === 'audit' && (
        <Modal
          title="📄 ประวัติการแก้ไขข้อมูล (Audit Log)"
          color="#1e3a8a"
          maxWidth="940px"
          onClose={() => setModal(null)}
        >
          {(() => {
            const q = auditSearch.trim().toLowerCase();
            const filteredAudit = auditLogs.filter((a) => {
              if (auditKind === 'delete' && !a.action.includes('ลบ')) return false;
              if (
                auditKind === 'edit' &&
                !/(แก้ไข|ปรับ|ยกเลิก|โอน|สลับ|ตั้งค่า|เปลี่ยน|ปิดใช้งาน|เปิดใช้งาน|ย้ายสถานะ|ปิดเรื่อง)/.test(a.action)
              ) {
                return false;
              }
              if (!q) return true;
              return (
                a.actorName.toLowerCase().includes(q) ||
                a.action.toLowerCase().includes(q) ||
                a.detail.toLowerCase().includes(q)
              );
            });
            return (
              <>
                <div className="hist-filter-bar" style={{ marginBottom: 12, gap: 8, flexWrap: 'wrap' }}>
                  <input
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    placeholder="🔍 ค้นหาชื่อผู้ทำ / การกระทำ / เลขรายการ / เหตุผล..."
                    style={{ flex: '1 1 260px', borderRadius: 99, padding: '8px 14px' }}
                  />
                  <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                    {(
                      [
                        ['all', `ทั้งหมด (${auditLogs.length})`],
                        ['delete', `🗑️ การลบ (${auditLogs.filter((a) => a.action.includes('ลบ')).length})`],
                        [
                          'edit',
                          `✏️ แก้ไข / ยกเลิก (${auditLogs.filter((a) => /(แก้ไข|ปรับ|ยกเลิก|โอน|สลับ|ตั้งค่า|เปลี่ยน|ปิดใช้งาน|เปิดใช้งาน|ย้ายสถานะ|ปิดเรื่อง)/.test(a.action)).length})`,
                        ],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        type="button"
                        className={`hist-tab-pill${auditKind === k ? ' active' : ''}`}
                        style={{ padding: '6px 12px', fontSize: 13 }}
                        onClick={() => setAuditKind(k)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="muted" style={{ fontSize: 12.5, marginBottom: 8 }}>
                  กำลังแสดง <b>{filteredAudit.length.toLocaleString('en-US')}</b> จากทั้งหมด{' '}
                  <b>{auditLogs.length.toLocaleString('en-US')}</b> รายการ (ดึงตั้งแต่เริ่มบันทึกข้อมูล · ลบประวัติ Audit Log ไม่ได้)
                </div>
                <div className="scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>เวลา</th>
                        <th>ผู้ดำเนินการ</th>
                        <th>การกระทำ</th>
                        <th>รายละเอียด</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredAudit.length === 0 ? (
                        <tr>
                          <td colSpan={4} className="muted" style={{ textAlign: 'center', padding: 20 }}>
                            ไม่พบรายการ Audit Log ที่ตรงกับตัวกรอง
                          </td>
                        </tr>
                      ) : (
                        filteredAudit.map((a) => {
                          const isDel = a.action.includes('ลบ');
                          const isWarn = /(ยกเลิก|ปรับ|แก้ไข|โอนย้าย)/.test(a.action);
                          return (
                            <tr key={a.id}>
                              <td style={{ whiteSpace: 'nowrap' }}>{formatThaiTime(a.at)}</td>
                              <td>
                                <b>{a.actorName}</b>
                                <div className="muted">{ROLE_LABELS[a.actorRole]}</div>
                              </td>
                              <td>
                                <span
                                  className="st"
                                  style={
                                    isDel
                                      ? { background: '#fee2e2', color: '#b91c1c' }
                                      : isWarn
                                        ? { background: '#fef3c7', color: '#b45309' }
                                        : { background: '#eff6ff', color: '#1d4ed8' }
                                  }
                                >
                                  {a.action}
                                </span>
                              </td>
                              <td>{a.detail}</td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            );
          })()}
        </Modal>
      )}
    </div>
  );
}
