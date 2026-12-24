import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ROLE_LABELS,
  type BasketTypeDto,
  type ConsumableDto,
  type MovementTabFilter,
  type SystemSettingsDto,
  type TotalsDto,
  type TransferDto,
  type UserPublic,
  type VehicleDto,
  type WarehouseDto,
} from '@shared/types';
import { ApiError, api, flushOfflineQueue } from './lib/api';
import { formatThaiTime } from './lib/export';
import {
  enqueueOfflineJob,
  listOfflineJobs,
  removeOfflineJob,
  type OfflineJob,
} from './lib/offline';
import {
  buildNotificationsForUser,
  dispatchDeviceNotification,
  updatePwaAppBadge,
  type AppNotificationItem,
} from './lib/notifications';
import { Modal, PhotoLightbox } from './components/Modal';
import { ExportModal } from './components/ExportModal';
import { NotificationCenterModal, usePwaInstall } from './components/NotificationCenter';
import { LoginPage } from './pages/LoginPage';
import { StaffHomePage } from './pages/StaffHomePage';
import { DriverHomePage } from './pages/DriverHomePage';
import { ManagerDashPage, WarehouseDetailPage } from './pages/ManagerDashPage';
import { DiffsPage, JobsPage } from './pages/JobsAndDiffsPage';
import { HistoryPage } from './pages/HistoryPage';
import { ReportsPage } from './pages/ReportsPage';
import { SettingsWhPage } from './pages/SettingsWhPage';
import { ConsumablesPage } from './pages/ConsumablesPage';
import { AdminPage } from './pages/AdminPage';

const DEFAULT_TOTALS: TotalsDto = {
  inUse: 0,
  empty: 0,
  damaged: 0,
  destroy: 0,
  transit: 0,
  review: 0,
  total: 0,
  pendingReceiveCount: 0,
  diffCount: 0,
};

const OFFLINE_SESSION_KEY = 'ac_offline_session_v1';

interface CachedSessionPayload {
  user: UserPublic;
  settings: SystemSettingsDto;
  warehouses: WarehouseDto[];
  basketTypes: BasketTypeDto[];
  consumables: ConsumableDto[];
  vehicles: VehicleDto[];
  transfers: TransferDto[];
  totals: TotalsDto | null;
  savedAt: number;
}

function loadCachedSession(): CachedSessionPayload | null {
  try {
    const raw = localStorage.getItem(OFFLINE_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedSessionPayload>;
    if (!parsed.user?.id || !parsed.settings) return null;
    return {
      user: parsed.user,
      settings: parsed.settings,
      warehouses: Array.isArray(parsed.warehouses) ? parsed.warehouses : [],
      basketTypes: Array.isArray(parsed.basketTypes) ? parsed.basketTypes : [],
      consumables: Array.isArray(parsed.consumables) ? parsed.consumables : [],
      vehicles: Array.isArray(parsed.vehicles) ? parsed.vehicles : [],
      transfers: Array.isArray(parsed.transfers) ? parsed.transfers : [],
      totals: parsed.totals ?? null,
      savedAt: Number(parsed.savedAt || 0),
    };
  } catch {
    return null;
  }
}

function saveCachedSession(payload: CachedSessionPayload): void {
  try {
    localStorage.setItem(OFFLINE_SESSION_KEY, JSON.stringify(payload));
  } catch {
    // Ignore quota errors
  }
}

function clearCachedSession(): void {
  try {
    localStorage.removeItem(OFFLINE_SESSION_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function App() {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<UserPublic | null>(null);
  const [pwModalOpen, setPwModalOpen] = useState(false);
  const [profName, setProfName] = useState('');
  const [curPw, setCurPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [confPw, setConfPw] = useState('');
  const [pwBusy, setPwBusy] = useState(false);
  const [settings, setSettings] = useState<SystemSettingsDto | null>(null);
  const [warehouses, setWarehouses] = useState<WarehouseDto[]>([]);
  const [basketTypes, setBasketTypes] = useState<BasketTypeDto[]>([]);
  const [consumables, setConsumables] = useState<ConsumableDto[]>([]);
  const [dashBasketTypeId, setDashBasketTypeId] = useState<string>('all');
  const [vehicles, setVehicles] = useState<VehicleDto[]>([]);
  const [transfers, setTransfers] = useState<TransferDto[]>([]);
  const [totals, setTotals] = useState<TotalsDto>(DEFAULT_TOTALS);

  const [category, setCategory] = useState<'reusable' | 'consumable'>('reusable');
  const [tab, setTab] = useState<string>('dash');
  const [selectedWhId, setSelectedWhId] = useState<string | null>(null);
  const [openDiffId, setOpenDiffId] = useState<string | null>(null);
  const [staffExternalReviewId, setStaffExternalReviewId] = useState<string | null>(null);
  const [adminOpenModal, setAdminOpenModal] = useState<'backups' | null>(null);
  const [driverOpenLostSignal, setDriverOpenLostSignal] = useState(0);
  const [driverOpenWaySignal, setDriverOpenWaySignal] = useState(0);
  const [notifOpen, setNotifOpen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const [exportState, setExportState] = useState<{
    wh: string;
    lock: boolean;
    from?: string;
    to?: string;
    tab?: MovementTabFilter;
    basketTypeId?: string;
    actorName?: string;
  } | null>(null);
  const [refreshSeq, setRefreshSeq] = useState(0);
  const [zoomSrc, setZoomSrc] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; err?: boolean } | null>(null);
  const [offlineJobs, setOfflineJobs] = useState<OfflineJob[]>([]);
  const [offlineModalOpen, setOfflineModalOpen] = useState(false);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);

  const seenNotifIds = useRef<Set<string> | null>(null);
  const refreshingRef = useRef(false);
  const syncingOfflineRef = useRef(false);
  const authGenRef = useRef(0);
  const refreshSeqGenRef = useRef(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabsNavRef = useRef<HTMLElement | null>(null);
  const tabBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const { canPromptInstall, isStandalone, isIos, triggerInstall } = usePwaInstall();

  const showToast = useCallback((msg: string, err = false) => {
    setToast({ msg, err });
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      toastTimerRef.current = null;
      setToast(null);
    }, 3400);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const refreshOfflineCount = useCallback(
    async (uidOverride?: string | null) => {
      const uid = uidOverride !== undefined ? uidOverride : user?.id ?? null;
      if (!uid) {
        setOfflineJobs([]);
        setOfflineModalOpen(false);
        return [];
      }
      try {
        const jobs = await listOfflineJobs(uid);
        setOfflineJobs(jobs);
        if (jobs.length === 0) setOfflineModalOpen(false);
        return jobs;
      } catch {
        setOfflineJobs([]);
        setOfflineModalOpen(false);
        return [];
      }
    },
    [user?.id],
  );

  const resetAuthState = useCallback(() => {
    clearCachedSession();
    seenNotifIds.current = null;
    setRefreshSeq(0);
    updatePwaAppBadge(0);
    setUser(null);
    setSettings(null);
    setWarehouses([]);
    setBasketTypes([]);
    setConsumables([]);
    setVehicles([]);
    setTransfers([]);
    setTotals(DEFAULT_TOTALS);
    setCategory('reusable');
    setDashBasketTypeId('all');
    setSelectedWhId(null);
    setOpenDiffId(null);
    setStaffExternalReviewId(null);
    setAdminOpenModal(null);
    setExportState(null);
    setNotifOpen(false);
    setPwModalOpen(false);
    setUserMenuOpen(false);
    setOfflineModalOpen(false);
    setOfflineJobs([]);
  }, []);

  const loadAll = useCallback(
    async (activeUser: UserPublic | null = user, silent = false, rethrow = false) => {
      if (!activeUser || (silent && refreshingRef.current)) return;
      const gen = authGenRef.current;
      const seq = ++refreshSeqGenRef.current;
      refreshingRef.current = true;
      try {
        const meRes = await api.me();
        if (gen !== authGenRef.current || seq !== refreshSeqGenRef.current) return;
        const freshUser = meRes.user;
        const isMgr = freshUser.role === 'manager' || freshUser.role === 'admin';
        const needVehicles = isMgr || freshUser.role === 'driver';
        const [summaryRes, trRes, vehRes, btRes, consRes] = await Promise.all([
          isMgr
            ? api.getDashboardSummary()
            : api.getWarehouses().then((r) => ({ totals: null as TotalsDto | null, warehouses: r.warehouses })),
          api.getTransfers(),
          needVehicles ? api.getVehicles() : Promise.resolve({ vehicles: [] as VehicleDto[] }),
          api.getBasketTypes(),
          api.getConsumables().catch(() => ({ consumables: [] as ConsumableDto[] })),
        ]);
        if (gen !== authGenRef.current || seq !== refreshSeqGenRef.current) return;
        setUser((prev) =>
          prev &&
          prev.id === freshUser.id &&
          prev.name === freshUser.name &&
          prev.username === freshUser.username &&
          prev.role === freshUser.role &&
          prev.warehouseId === freshUser.warehouseId &&
          prev.lastWarehouseId === freshUser.lastWarehouseId
            ? prev
            : freshUser,
        );
        if (freshUser.role !== 'manager' && freshUser.role !== 'admin') {
          setCategory('reusable');
          setTab('home');
          setSelectedWhId(null);
        }
        setSettings(meRes.settings);
        setWarehouses(summaryRes.warehouses);
        setBasketTypes(btRes.basketTypes || []);
        setConsumables(consRes.consumables || []);
        if (summaryRes.totals) setTotals(summaryRes.totals);
        setTransfers(trRes.transfers);
        if (needVehicles) setVehicles(vehRes.vehicles);
        saveCachedSession({
          user: freshUser,
          settings: meRes.settings,
          warehouses: summaryRes.warehouses,
          basketTypes: btRes.basketTypes || [],
          consumables: consRes.consumables || [],
          vehicles: needVehicles ? vehRes.vehicles : [],
          transfers: trRes.transfers,
          totals: summaryRes.totals ?? null,
          savedAt: Date.now(),
        });
        setRefreshSeq((n) => n + 1);
      } catch (e) {
        if (gen !== authGenRef.current) return;
        if (e instanceof ApiError && e.status === 401) {
          authGenRef.current += 1;
          resetAuthState();
          showToast('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่', true);
          return;
        }
        if (rethrow) throw e;
      } finally {
        if (seq === refreshSeqGenRef.current) refreshingRef.current = false;
      }
    },
    [user, showToast, resetAuthState],
  );

  // Boot: restore session
  useEffect(() => {
    api
      .me()
      .then(async (res) => {
        setUser(res.user);
        setSettings(res.settings);
        setTab(res.user.role === 'manager' || res.user.role === 'admin' ? 'dash' : 'home');
        await Promise.all([loadAll(res.user), refreshOfflineCount(res.user.id)]);
      })
      .catch(async (e) => {
        if (e instanceof ApiError && e.status === 401) {
          clearCachedSession();
          return;
        }
        const cached = loadCachedSession();
        if (cached) {
          setUser(cached.user);
          setSettings(cached.settings);
          setWarehouses(cached.warehouses);
          setBasketTypes(cached.basketTypes);
          setConsumables(cached.consumables);
          setVehicles(cached.vehicles);
          setTransfers(cached.transfers);
          if (cached.totals) setTotals(cached.totals);
          setTab(cached.user.role === 'manager' || cached.user.role === 'admin' ? 'dash' : 'home');
          await refreshOfflineCount(cached.user.id);
        }
      })
      .finally(() => setBooting(false));
  }, []);

  // Live poll every 25 seconds + focus/visibility refetch
  useEffect(() => {
    if (!user) return;
    const timer = setInterval(() => {
      if (navigator.onLine && document.visibilityState !== 'hidden') {
        void loadAll(user, true);
      }
    }, 25_000);
    const onWake = () => {
      if (navigator.onLine && document.visibilityState !== 'hidden') {
        void loadAll(user, true);
      }
    };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [user, loadAll]);

  const syncOfflineQueue = useCallback(
    async (includePermanent = false, forceRetry = false) => {
      if (!navigator.onLine || !user || syncingOfflineRef.current) return;
      const gen = authGenRef.current;
      syncingOfflineRef.current = true;
      try {
        const res = await flushOfflineQueue({ includePermanent, userId: user.id, forceRetry });
        if (gen !== authGenRef.current) return;
        await refreshOfflineCount(user.id);
        if (res.authExpired) {
          authGenRef.current += 1;
          resetAuthState();
          showToast('เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่เพื่อซิงก์งานที่ค้างไว้', true);
          return;
        }
        if (res.permanentFailed > 0) {
          showToast(
            `ซิงก์สำเร็จ ${res.synced} · ติดปัญหา ${res.permanentFailed} รายการ (แตะ "จัดการคิว" เพื่อดูสาเหตุ)`,
            true,
          );
        } else if (res.synced > 0) {
          showToast(`ซิงก์งานออฟไลน์สำเร็จ ${res.synced} รายการ`);
        } else if (res.failed > 0) {
          showToast(`ซิงก์ไม่สำเร็จ ${res.failed} รายการ (ระบบจะดำเนินการซิงก์ซ้ำเมื่อสัญญาณเสถียร หรือเลือก "ซิงก์ทันที")`, true);
        }
        if (res.synced > 0) await loadAll(user);
      } catch {
        if (gen === authGenRef.current) {
          showToast('ซิงก์ออฟไลน์ไม่สำเร็จ ระบบจะดำเนินการซิงก์ซ้ำอัตโนมัติ', true);
        }
      } finally {
        syncingOfflineRef.current = false;
      }
    },
    [user, loadAll, refreshOfflineCount, resetAuthState, showToast],
  );

  const offlineJobsRef = useRef(offlineJobs);
  offlineJobsRef.current = offlineJobs;
  const syncOfflineQueueRef = useRef(syncOfflineQueue);
  syncOfflineQueueRef.current = syncOfflineQueue;

  // Sync queued offline work automatically when online
  useEffect(() => {
    if (!user?.id || !isOnline || refreshSeq === 0) return;
    if (offlineJobsRef.current.some((j) => !j.failedPermanent)) {
      void syncOfflineQueueRef.current(false, false);
    }
  }, [user?.id, refreshSeq, isOnline]);

  useEffect(() => {
    if (user?.id) {
      void refreshOfflineCount(user.id).then((jobs) => {
        if (navigator.onLine && jobs.some((j) => !j.failedPermanent)) {
          void syncOfflineQueueRef.current(false, false);
        }
      });
    }
  }, [user?.id, refreshOfflineCount]);

  // Center active mobile tab pill cleanly
  useEffect(() => {
    const navEl = tabsNavRef.current;
    const key = tab === 'wh' ? 'dash' : tab;
    const btnEl = tabBtnRefs.current[key];
    if (!navEl || !btnEl) return;
    const left = btnEl.offsetLeft - navEl.clientWidth / 2 + btnEl.clientWidth / 2;
    navEl.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
  }, [tab, category]);

  // Network listeners
  useEffect(() => {
    const onNet = () => {
      setIsOnline(navigator.onLine);
      if (navigator.onLine && user) void syncOfflineQueue(false, true);
    };
    window.addEventListener('online', onNet);
    window.addEventListener('offline', onNet);
    return () => {
      window.removeEventListener('online', onNet);
      window.removeEventListener('offline', onNet);
    };
  }, [user, syncOfflineQueue]);

  // Compute live notifications
  const notifications: AppNotificationItem[] = useMemo(() => {
    if (!user || !settings) return [];
    return buildNotificationsForUser(user, settings, transfers);
  }, [user, settings, transfers]);

  // Sync OS badge + fire in-app toast & device notification when new items appear
  useEffect(() => {
    if (!user) {
      seenNotifIds.current = null;
      updatePwaAppBadge(0);
      return;
    }
    updatePwaAppBadge(notifications.length);
    if (refreshSeq === 0) return;
    if (seenNotifIds.current === null) {
      seenNotifIds.current = new Set(notifications.map((n) => n.id));
      return;
    }
    const fresh = notifications.filter((n) => !seenNotifIds.current!.has(n.id));
    for (const n of notifications) seenNotifIds.current.add(n.id);
    if (fresh.length > 0) {
      const top = fresh[0];
      showToast(`🔔 ${top.title}`, top.level === 'urgent');
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate([120, 60, 120]);
      }
      void dispatchDeviceNotification(top);
    }
  }, [user, notifications, refreshSeq, showToast]);

  const handleLogin = async (u: UserPublic, s: SystemSettingsDto) => {
    authGenRef.current += 1;
    seenNotifIds.current = null;
    setRefreshSeq(0);
    setTransfers([]);
    setWarehouses([]);
    setBasketTypes([]);
    setConsumables([]);
    setVehicles([]);
    setTotals(DEFAULT_TOTALS);
    setDashBasketTypeId('all');
    setOpenDiffId(null);
    setStaffExternalReviewId(null);
    setAdminOpenModal(null);
    setExportState(null);
    setOfflineModalOpen(false);
    setUser(u);
    setSettings(s);
    setCategory('reusable');
    setTab(u.role === 'manager' || u.role === 'admin' ? 'dash' : 'home');
    setSelectedWhId(null);
    await Promise.all([loadAll(u), refreshOfflineCount(u.id)]);
  };

  const handleLogout = async () => {
    authGenRef.current += 1;
    setUserMenuOpen(false);
    await api.logout().catch(() => {});
    resetAuthState();
  };

  const switchCategory = (nextCat: 'reusable' | 'consumable') => {
    if (nextCat === 'consumable' && user?.role !== 'manager' && user?.role !== 'admin') {
      return;
    }
    setCategory(nextCat);
    setSelectedWhId(null);
    if (nextCat === 'reusable') {
      if (tab.startsWith('cons_') || tab === 'users') {
        setTab(user?.role === 'staff' || user?.role === 'driver' ? 'home' : 'dash');
      }
    } else if (!tab.startsWith('cons_')) {
      setTab('cons_dash');
    }
  };

  const handleSelectNotif = (item: AppNotificationItem) => {
    setNotifOpen(false);
    if (item.action.type === 'staff_recv') {
      setCategory('reusable');
      setTab('home');
      setStaffExternalReviewId(item.action.transferId);
    } else if (item.action.type === 'driver_lost') {
      setCategory('reusable');
      setTab('home');
      setDriverOpenLostSignal((n) => n + 1);
    } else if (item.action.type === 'driver_way') {
      setCategory('reusable');
      setTab('home');
      setDriverOpenWaySignal((n) => n + 1);
    } else if (item.action.type === 'mgr_jobs') {
      setCategory('reusable');
      setTab('jobs');
    } else if (item.action.type === 'mgr_diffs') {
      setCategory('reusable');
      setOpenDiffId(item.action.transferId);
      setTab('diffs');
    } else if (item.action.type === 'admin_backups') {
      setCategory('reusable');
      setAdminOpenModal('backups');
      setTab('users');
    }
  };

  const handleInstallApp = async () => {
    const res = await triggerInstall();
    if (res === 'accepted') {
      showToast('กำลังติดตั้งแอปลงหน้าจอโฮม...');
      setUserMenuOpen(false);
    } else if (isIos) {
      setUserMenuOpen(false);
      setNotifOpen(true);
      showToast('ทำตามขั้นตอนด้านล่างเพื่อติดตั้งบน iPhone/iPad');
    }
  };

  const handleProfileSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || pwBusy) return;
    if (user.role === 'admin' && !profName.trim()) {
      showToast('กรุณากรอกชื่อ - นามสกุล', true);
      return;
    }
    if (user.role !== 'admin' && !newPw) {
      showToast('กรุณากรอกรหัส PIN ปัจจุบันและรหัส PIN ใหม่', true);
      return;
    }
    if (newPw) {
      if (newPw.length < 4) {
        showToast('รหัส PIN/รหัสผ่านใหม่ต้องมีอย่างน้อย 4 ตัวอักษร', true);
        return;
      }
      if (newPw !== confPw) {
        showToast('รหัส PIN ใหม่และยืนยันรหัสไม่ตรงกัน', true);
        return;
      }
      if (!curPw) {
        showToast('กรุณากรอกรหัส PIN ปัจจุบันเพื่อยืนยันการเปลี่ยนรหัส', true);
        return;
      }
    }
    setPwBusy(true);
    try {
      const res = await api.updateMyProfile({
        name: user.role === 'admin' ? profName.trim() : user.name,
        username: user.username,
        currentPassword: curPw || undefined,
        newPassword: newPw || undefined,
      });
      setUser(res.user);
      setCurPw('');
      setNewPw('');
      setConfPw('');
      setPwModalOpen(false);
      showToast(
        user.role === 'admin'
          ? 'บันทึกข้อมูลบัญชีของคุณเรียบร้อยแล้ว'
          : 'เปลี่ยนรหัส PIN เรียบร้อยแล้ว',
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'บันทึกข้อมูลไม่สำเร็จ', true);
    } finally {
      setPwBusy(false);
    }
  };

  if (booting) {
    return (
      <main>
        <div className="card muted" style={{ textAlign: 'center', marginTop: 40 }}>
          กำลังโหลดระบบเบิกตะกร้าและวัสดุ A&amp;C...
        </div>
      </main>
    );
  }

  if (!user || !settings) {
    return <LoginPage onLogin={(u, s) => void handleLogin(u, s)} />;
  }

  const isManagerOrAdmin = user.role === 'manager' || user.role === 'admin';
  const branchScopedWh = user.role === 'manager' && user.warehouseId ? user.warehouseId : null;
  const navTabs =
    isManagerOrAdmin && category === 'consumable'
      ? [
          ['cons_dash', '📊 ภาพรวม'],
          ['cons_history', '🕘 ประวัติ'],
          ['cons_reports', '📋 รายงาน'],
          ['cons_missing', '❗ วัสดุหาย'],
          ['cons_items', '⚙️ ตั้งค่า'],
        ]
      : isManagerOrAdmin
        ? user.role === 'admin'
          ? [
              ['dash', '📊 ภาพรวม'],
              ['hist', '🕘 ประวัติ'],
              ['reports', '📋 รายงาน'],
              ['jobs', '🚚 งานขนส่ง'],
              ['diffs', '❗ วัสดุหาย'],
              ['whs', '⚙️ ตั้งค่าคลัง'],
              ['users', '👥 ผู้ใช้'],
            ]
          : [
              ['dash', '📊 ภาพรวม'],
              ['hist', '🕘 ประวัติ'],
              ['reports', '📋 รายงาน'],
              ['jobs', '🚚 งานขนส่ง'],
              ['diffs', '❗ วัสดุหาย'],
              ['whs', '⚙️ ตั้งค่าคลัง'],
            ]
        : null;

  return (
    <>
      <header className={`top noprint${isManagerOrAdmin ? ' has-cat-switch' : ''}`}>
        <div className="brand-wrap">
          <img src="/ac-logo.png" alt="A&C Foods Supply" className="brand-logo-img" />
          <div className="brand-text-block">
            <span className="brand-name">A&amp;C</span>
            <div className="brand-subtitle-lines">
              <span className="brand-sub-th">ระบบเบิกตะกร้าและวัสดุ</span>
              <span className="brand-sub-en">A&amp;C Foods Supply</span>
            </div>
          </div>
        </div>

        {isManagerOrAdmin && (
          <div className="header-cat-switch" role="tablist" aria-label="หมวดหมู่วัสดุ">
            <button
              type="button"
              role="tab"
              aria-selected={category === 'reusable'}
              className={`header-cat-btn${category === 'reusable' ? ' active' : ''}`}
              onClick={() => switchCategory('reusable')}
            >
              <span>♻️</span>
              <span>วัสดุหมุนเวียน</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={category === 'consumable'}
              className={`header-cat-btn consumable${category === 'consumable' ? ' active' : ''}`}
              onClick={() => switchCategory('consumable')}
            >
              <span>📦</span>
              <span>วัสดุสิ้นเปลือง</span>
            </button>
          </div>
        )}

        <div className="header-right">
          <button
            type="button"
            className="bell-btn"
            aria-label="ศูนย์แจ้งเตือน"
            onClick={() => {
              setUserMenuOpen(false);
              setNotifOpen(true);
            }}
          >
            🔔
            {notifications.length > 0 && <span className="bell-badge">{notifications.length}</span>}
          </button>

          {category === 'reusable' && (isManagerOrAdmin || user.role === 'staff') && (
            <button
              type="button"
              className="btn-out"
              onClick={() => {
                setUserMenuOpen(false);
                if (user.role === 'staff') {
                  const wh =
                    (settings.staffCanSwitchWarehouse && user.lastWarehouseId) ||
                    user.warehouseId ||
                    '';
                  if (!wh) {
                    showToast('ยังไม่ได้กำหนดคลังสินค้าสำหรับส่งออก', true);
                    return;
                  }
                  setExportState({ wh, lock: true });
                  return;
                }
                setExportState({ wh: branchScopedWh || 'all', lock: Boolean(branchScopedWh) });
              }}
            >
              ⬇ ส่งออก
            </button>
          )}

          <div className="header-divider" aria-hidden="true" />

          <div className="user-menu-wrap">
            <button
              type="button"
              className="who-btn"
              aria-haspopup="menu"
              aria-expanded={userMenuOpen}
              onClick={() => setUserMenuOpen((v) => !v)}
            >
              <span className="avatar-circle">👤</span>
              <span className="who-name">{user.name}</span>
              <span className="chip role-chip-badge">{ROLE_LABELS[user.role]}</span>
              <span className="who-caret" aria-hidden="true">
                ▾
              </span>
            </button>
            {userMenuOpen && (
              <>
                <div className="user-menu-backdrop" onClick={() => setUserMenuOpen(false)} />
                <div className="user-menu-popover" role="menu">
                  <div className="user-menu-head">
                    <div className="user-menu-name">{user.name}</div>
                    <div className="user-menu-sub">
                      @{user.username} · {ROLE_LABELS[user.role]}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="user-menu-item"
                    role="menuitem"
                    onClick={() => {
                      setUserMenuOpen(false);
                      setProfName(user.name);
                      setCurPw('');
                      setNewPw('');
                      setConfPw('');
                      setPwModalOpen(true);
                    }}
                  >
                    <span>{user.role === 'admin' ? '👤' : '🔑'}</span>
                    <span>{user.role === 'admin' ? 'โปรไฟล์ & รหัส PIN' : 'เปลี่ยนรหัส PIN'}</span>
                  </button>
                  {!isStandalone && (canPromptInstall || isIos) && (
                    <button
                      type="button"
                      className="user-menu-item"
                      role="menuitem"
                      onClick={() => void handleInstallApp()}
                    >
                      <span>📲</span>
                      <span>ติดตั้งแอปลงหน้าจอ</span>
                    </button>
                  )}
                  <div className="user-menu-sep" />
                  <button
                    type="button"
                    className="user-menu-item danger"
                    role="menuitem"
                    onClick={() => void handleLogout()}
                  >
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      aria-hidden="true"
                      style={{ flexShrink: 0 }}
                    >
                      <path
                        d="M12 3v9m6.36-5.64a9 9 0 1 1-12.72 0"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                      />
                    </svg>
                    <span>ออกจากระบบ</span>
                  </button>
                </div>
              </>
            )}
          </div>

          <button
            type="button"
            className="btn-out desktop-only-btn"
            style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}
            onClick={() => void handleLogout()}
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            >
              <path
                d="M12 3v9m6.36-5.64a9 9 0 1 1-12.72 0"
                stroke="currentColor"
                strokeWidth="2.4"
                strokeLinecap="round"
              />
            </svg>
            <span>ออก</span>
          </button>
        </div>
      </header>

      {(!isOnline || offlineJobs.length > 0) &&
        (() => {
          const pendingCnt = offlineJobs.filter((j) => !j.failedPermanent).length;
          const permFailedCnt = offlineJobs.filter((j) => j.failedPermanent).length;
          const isErrorBanner = isOnline && pendingCnt === 0 && permFailedCnt > 0;
          const bannerText = isOnline
            ? [
                pendingCnt > 0 ? `⏳ รอซิงก์ ${pendingCnt} รายการ` : '',
                permFailedCnt > 0 ? `⚠️ ซิงก์ไม่ผ่าน ${permFailedCnt} รายการ` : '',
              ]
                .filter(Boolean)
                .join(' · ')
            : `📡 ขาดการเชื่อมต่ออินเทอร์เน็ต — ทำงานโหมดออฟไลน์${offlineJobs.length > 0 ? ` (คิว ${offlineJobs.length} รายการ)` : ''}`;
          return (
            <div
              className="offline-banner noprint"
              style={
                isErrorBanner
                  ? { background: '#fee2e2', color: '#991b1b', borderBottomColor: '#ef4444' }
                  : undefined
              }
            >
              <span>{bannerText}</span>
              <div className="row" style={{ gap: 6 }}>
                {isOnline && pendingCnt > 0 && (
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => void syncOfflineQueue(false, true)}
                  >
                    ซิงก์ทันที
                  </button>
                )}
                {offlineJobs.length > 0 && (
                  <button
                    type="button"
                    className="btn sec sm"
                    onClick={() => setOfflineModalOpen(true)}
                  >
                    จัดการคิว ({offlineJobs.length})
                  </button>
                )}
              </div>
            </div>
          );
        })()}

      {navTabs && (
        <nav className="tabs noprint" ref={tabsNavRef}>
          {navTabs.map(([k, l]) => {
            const on = tab === k || (k === 'dash' && tab === 'wh');
            return (
              <button
                type="button"
                key={k}
                className={on ? 'on' : ''}
                ref={(el) => {
                  tabBtnRefs.current[k] = el;
                }}
                onClick={() => {
                  setTab(k);
                  if (k !== 'wh') setSelectedWhId(null);
                }}
              >
                {l}
                {k === 'diffs' && totals.diffCount > 0 && (
                  <span className="badge">{totals.diffCount}</span>
                )}
                {k === 'jobs' && totals.pendingReceiveCount > 0 && (
                  <span className="badge" style={{ background: '#7c3aed' }}>
                    {totals.pendingReceiveCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}

      <main className={isManagerOrAdmin ? 'wide' : ''}>
        {category === 'reusable' && user.role === 'staff' && (
          <StaffHomePage
            user={user}
            settings={settings}
            warehouses={warehouses}
            basketTypes={basketTypes}
            consumables={consumables}
            transfers={transfers}
            externalReviewId={staffExternalReviewId}
            onClearExternalReview={() => setStaffExternalReviewId(null)}
            onRefresh={() => loadAll(user)}
            onOfflineQueued={() => void refreshOfflineCount()}
            onUserWarehouseChange={(whId) => setUser((u) => u && { ...u, lastWarehouseId: whId })}
            onZoom={setZoomSrc}
            onToast={showToast}
          />
        )}

        {category === 'reusable' && user.role === 'driver' && (
          <DriverHomePage
            user={user}
            settings={settings}
            warehouses={warehouses}
            basketTypes={basketTypes}
            consumables={consumables}
            vehicles={vehicles}
            transfers={transfers}
            openLostSignal={driverOpenLostSignal}
            openWaySignal={driverOpenWaySignal}
            onRefresh={() => loadAll(user)}
            onOfflineQueued={() => void refreshOfflineCount()}
            onZoom={setZoomSrc}
            onToast={showToast}
          />
        )}

        {isManagerOrAdmin && tab === 'dash' && (
          <ManagerDashPage
            user={user}
            settings={settings}
            totals={totals}
            warehouses={warehouses}
            basketTypes={basketTypes}
            selectedBasketTypeId={dashBasketTypeId}
            refreshKey={refreshSeq}
            onSelectBasketType={setDashBasketTypeId}
            onNavigate={(k) => setTab(k)}
            onOpenWarehouse={(whId) => {
              setSelectedWhId(whId);
              setTab('wh');
            }}
            onOpenExport={(
              wh = branchScopedWh || 'all',
              lock = Boolean(branchScopedWh),
              btId = dashBasketTypeId,
            ) => setExportState({ wh, lock, basketTypeId: btId })}
            onRefresh={() => loadAll(user, false, true)}
            onToast={showToast}
          />
        )}

        {isManagerOrAdmin && tab === 'wh' && selectedWhId && (!branchScopedWh || selectedWhId === branchScopedWh) && (
          <WarehouseDetailPage
            warehouseId={selectedWhId}
            settings={settings}
            basketTypes={basketTypes}
            initialBasketTypeId={dashBasketTypeId}
            refreshKey={refreshSeq}
            onBack={() => {
              setSelectedWhId(null);
              setTab('dash');
            }}
            onNavigateDiffs={() => setTab('diffs')}
            onOpenExport={(wh, lock, from, to, t, btId) =>
              setExportState({ wh, lock, from, to, tab: t, basketTypeId: btId })
            }
            onZoom={setZoomSrc}
          />
        )}

        {isManagerOrAdmin && tab === 'diffs' && (
          <DiffsPage
            user={user}
            transfers={transfers}
            basketTypes={basketTypes}
            settings={settings}
            initialDiffId={openDiffId}
            onClearInitialDiff={() => setOpenDiffId(null)}
            onBack={() => setTab('dash')}
            onRefresh={() => loadAll(user)}
            onZoom={setZoomSrc}
            onToast={showToast}
          />
        )}

        {isManagerOrAdmin && tab === 'jobs' && (
          <JobsPage
            user={user}
            transfers={transfers}
            basketTypes={basketTypes}
            settings={settings}
            onBack={() => setTab('dash')}
            onRefresh={() => loadAll(user)}
            onZoom={setZoomSrc}
            onToast={showToast}
          />
        )}

        {isManagerOrAdmin && category === 'consumable' && tab.startsWith('cons_') && (
          <ConsumablesPage
            view={
              tab === 'cons_items'
                ? 'items'
                : tab === 'cons_history'
                  ? 'history'
                  : tab === 'cons_reports'
                    ? 'reports'
                    : tab === 'cons_missing'
                      ? 'missing'
                      : 'dash'
            }
            user={user}
            warehouses={warehouses}
            onNavigateView={(nextView) =>
              setTab(
                nextView === 'items'
                  ? 'cons_items'
                  : nextView === 'history'
                    ? 'cons_history'
                    : nextView === 'reports'
                      ? 'cons_reports'
                      : 'cons_dash',
              )
            }
            onDataChanged={() => loadAll(user)}
            onZoom={setZoomSrc}
            onToast={showToast}
          />
        )}

        {isManagerOrAdmin && tab === 'hist' && (
          <HistoryPage
            user={user}
            transfers={transfers}
            basketTypes={basketTypes}
            refreshKey={refreshSeq}
            onOpenDiff={(id) => {
              setOpenDiffId(id);
              setTab('diffs');
            }}
            onOpenExport={(wh, lock, from, to, t, btId, actorName) =>
              setExportState({ wh, lock, from, to, tab: t, basketTypeId: btId, actorName })
            }
            onZoom={setZoomSrc}
            onToast={showToast}
          />
        )}

        {isManagerOrAdmin && tab === 'reports' && (
          <ReportsPage
            user={user}
            settings={settings}
            totals={totals}
            warehouses={warehouses}
            basketTypes={basketTypes}
            transfers={transfers}
            onOpenExport={(wh, lock, btId) =>
              setExportState({ wh, lock: lock ?? false, basketTypeId: btId })
            }
          />
        )}

        {isManagerOrAdmin && tab === 'whs' && (
          <SettingsWhPage
            user={user}
            settings={settings}
            warehouses={warehouses}
            basketTypes={basketTypes}
            onSettingsUpdated={setSettings}
            onRefresh={() => loadAll(user, false, true)}
            onToast={showToast}
          />
        )}

        {category === 'reusable' && user.role === 'admin' && tab === 'users' && (
          <AdminPage
            currentUser={user}
            settings={settings}
            warehouses={warehouses}
            openModalSignal={adminOpenModal}
            onClearOpenModal={() => setAdminOpenModal(null)}
            onSettingsUpdated={setSettings}
            onRefresh={() => loadAll(user, false, true)}
            onToast={showToast}
          />
        )}
      </main>

      {notifOpen && (
        <NotificationCenterModal
          notifications={notifications}
          isStandalone={isStandalone}
          canPromptInstall={canPromptInstall}
          isIos={isIos}
          onInstallClick={handleInstallApp}
          onSelectNotification={handleSelectNotif}
          onClose={() => setNotifOpen(false)}
          onToast={showToast}
        />
      )}

      {exportState && (
        <ExportModal
          user={user}
          settings={settings}
          warehouses={warehouses}
          basketTypes={basketTypes}
          initialWh={exportState.wh}
          initialBasketTypeId={exportState.basketTypeId}
          initialActorName={exportState.actorName}
          locked={exportState.lock}
          dateFrom={exportState.from}
          dateTo={exportState.to}
          initialTab={exportState.tab}
          onClose={() => setExportState(null)}
          onToast={showToast}
        />
      )}

      {pwModalOpen && (
        <Modal
          title={user.role === 'admin' ? '👤 โปรไฟล์ & เปลี่ยนรหัส PIN' : '🔑 เปลี่ยนรหัส PIN ส่วนตัว'}
          color="linear-gradient(135deg, #1d4ed8, #1e3a8a)"
          onClose={() => {
            if (!pwBusy) setPwModalOpen(false);
          }}
        >
          <div className="muted" style={{ marginBottom: 10 }}>
            🔒 ชื่อผู้ใช้ (Username) ถูกล็อกเพื่อป้องกันการเข้าสู่ระบบไม่ได้ · เปลี่ยน Username ได้โดย Admin ที่เมนูผู้ใช้และสิทธิ์
          </div>
          <form onSubmit={(e) => void handleProfileSave(e)} className="grid" style={{ gap: 10 }}>
            <div>
              <label className="muted">ชื่อ - นามสกุล (ที่แสดงในระบบ)</label>
              <input
                value={user.role === 'admin' ? profName : user.name}
                onChange={(e) => setProfName(e.target.value)}
                disabled={user.role !== 'admin'}
                style={{
                  width: '100%',
                  marginTop: 4,
                  ...(user.role !== 'admin'
                    ? { background: '#f1f5f9', color: '#475569', cursor: 'not-allowed' }
                    : {}),
                }}
              />
            </div>
            <div>
              <label className="muted">ชื่อผู้ใช้ (Username สำหรับเข้าสู่ระบบ — ล็อกไว้)</label>
              <input
                value={user.username}
                disabled
                readOnly
                autoComplete="username"
                style={{
                  width: '100%',
                  marginTop: 4,
                  background: '#f1f5f9',
                  color: '#475569',
                  cursor: 'not-allowed',
                }}
              />
            </div>
            <div style={{ borderTop: '1px solid #e2e8f0', paddingTop: 8 }}>
              <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>
                {user.role === 'admin'
                  ? '🔑 เปลี่ยนรหัส PIN / รหัสผ่าน (เว้นว่างหากไม่ต้องการเปลี่ยน)'
                  : '🔑 ตั้งรหัส PIN / รหัสผ่านใหม่'}
              </div>
              <label className="muted">รหัส PIN / รหัสผ่านปัจจุบัน</label>
              <input
                type="password"
                value={curPw}
                onChange={(e) => setCurPw(e.target.value)}
                autoComplete="current-password"
                placeholder="กรอกรหัส PIN ปัจจุบัน"
                style={{ width: '100%', marginTop: 4 }}
              />
            </div>
            <div>
              <label className="muted">รหัส PIN ใหม่ (อย่างน้อย 4 ตัวอักษร)</label>
              <input
                type="password"
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                autoComplete="new-password"
                style={{ width: '100%', marginTop: 4 }}
              />
            </div>
            <div>
              <label className="muted">ยืนยันรหัส PIN ใหม่</label>
              <input
                type="password"
                value={confPw}
                onChange={(e) => setConfPw(e.target.value)}
                autoComplete="new-password"
                style={{ width: '100%', marginTop: 4 }}
              />
            </div>
            <button type="submit" className="btn green sm" disabled={pwBusy}>
              {pwBusy
                ? 'กำลังบันทึก...'
                : user.role === 'admin'
                  ? '✓ บันทึกข้อมูล'
                  : '✓ บันทึกรหัส PIN ใหม่'}
            </button>
          </form>
        </Modal>
      )}

      {offlineModalOpen && offlineJobs.length > 0 && (
        <Modal
          title={`⏳ คิวงานออฟไลน์ (${offlineJobs.length} รายการ)`}
          color="linear-gradient(135deg, #b45309, #78350f)"
          maxWidth="620px"
          onClose={() => setOfflineModalOpen(false)}
        >
          <div className="grid" style={{ gap: 10 }}>
            {offlineJobs.some((j) => j.failedPermanent) && (
              <div
                className="row sp"
                style={{
                  gap: 8,
                  background: '#fff5f5',
                  border: '1px solid #fecaca',
                  borderRadius: 12,
                  padding: '8px 12px',
                }}
              >
                <span style={{ fontSize: 13, color: '#991b1b', fontWeight: 700 }}>
                  ⚠️ รายการที่ซิงก์ไม่ผ่านมักเกิดจากข้อมูลบนระบบถูกเปลี่ยนแล้ว (เช่น ยกเลิกงาน / สต็อกไม่พอ)
                </span>
                <button
                  type="button"
                  className="btn red sm"
                  onClick={async () => {
                    try {
                      for (const j of offlineJobs) {
                        if (j.failedPermanent) await removeOfflineJob(j.id);
                      }
                      await refreshOfflineCount();
                      showToast('ล้างรายการที่ซิงก์ไม่ผ่านแล้ว');
                    } catch {
                      showToast('เกิดข้อผิดพลาด กรุณาดำเนินการใหม่อีกครั้ง', true);
                    }
                  }}
                >
                  ล้างรายการที่ซิงก์ไม่ผ่าน
                </button>
              </div>
            )}
            {offlineJobs.map((j) => (
              <div
                key={j.id}
                className="card"
                style={{
                  boxShadow: 'none',
                  border: `1.5px solid ${j.failedPermanent ? '#fca5a5' : '#cbd5e1'}`,
                  background: j.failedPermanent ? '#fef2f2' : '#ffffff',
                }}
              >
                <div className="row sp" style={{ gap: 8 }}>
                  <div>
                    <b>{j.label}</b>
                    <div className="muted" style={{ fontSize: 13 }}>
                      บันทึกเมื่อ {formatThaiTime(j.createdAt)} · รูปแนบ {j.photos.length} รูป
                    </div>
                  </div>
                  <span
                    className="st"
                    style={{
                      background: j.failedPermanent ? '#fee2e2' : '#fef3c7',
                      color: j.failedPermanent ? '#991b1b' : '#92400e',
                    }}
                  >
                    {j.failedPermanent ? 'ซิงก์ไม่ผ่าน' : 'รอซิงก์'}
                  </span>
                </div>
                {j.lastError && (
                  <div style={{ marginTop: 8, fontSize: 13, color: '#b91c1c', fontWeight: 700 }}>
                    สาเหตุ: {j.lastError}
                  </div>
                )}
                <div className="row" style={{ gap: 8, marginTop: 10, justifyContent: 'flex-end' }}>
                  {isOnline && (
                    <button
                      type="button"
                      className="btn sm"
                      onClick={async () => {
                        try {
                          await enqueueOfflineJob({ ...j, failedPermanent: false, lastAttemptAt: 0 });
                          await syncOfflineQueue(true, true);
                        } catch {
                          showToast('ซิงก์ไม่สำเร็จ กรุณาดำเนินการใหม่อีกครั้ง', true);
                        }
                      }}
                    >
                      ↻ ส่งซ้ำ
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn red sm"
                    onClick={async () => {
                      try {
                        await removeOfflineJob(j.id);
                        await refreshOfflineCount();
                        showToast(`ลบ "${j.label}" ออกจากคิวแล้ว`);
                      } catch {
                        showToast('ลบไม่สำเร็จ กรุณาดำเนินการใหม่อีกครั้ง', true);
                      }
                    }}
                  >
                    🗑️ ลบรายการ
                  </button>
                </div>
              </div>
            ))}
          </div>
        </Modal>
      )}

      <PhotoLightbox src={zoomSrc} onClose={() => setZoomSrc(null)} />
      {toast && <div className={`toast ${toast.err ? 'err' : ''}`}>{toast.msg}</div>}
    </>
  );
}
