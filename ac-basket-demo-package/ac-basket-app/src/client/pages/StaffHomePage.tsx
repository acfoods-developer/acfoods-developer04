import { useEffect, useRef, useState } from 'react';
import {
  BUCKETS,
  DEFAULT_BASKET_TYPE_ID,
  resolveTypeBucketLabels,
  type BasketTypeDto,
  type Bucket,
  type ConsumableDto,
  type ConsumableRequisitionDto,
  type SystemSettingsDto,
  type TransferDto,
  type UserPublic,
  type WarehouseDto,
} from '@shared/types';
import { api } from '../lib/api';
import { enqueueOfflineJob } from '../lib/offline';
import { formatThaiTime } from '../lib/export';
import {
  ConsumableWithdrawPanel,
  ConsumableWithdrawReceiptModal,
  type ConsumableReceiptSummary,
  type ConsumableWithdrawSubmitPayload,
} from '../components/ConsumableWithdraw';
import { Modal } from '../components/Modal';
import { Stepper } from '../components/Stepper';
import { PhotoCapture, type CapturedPhoto } from '../components/PhotoCapture';
import {
  BasketTypeBadge,
  PhotosRow,
  ReviewTransferBody,
  RouteLine,
  StatusBadge,
} from '../components/TransferViews';
import {
  ClipboardCheckSvg,
  DriverActionIconSvg,
  StackedCratesSvg,
  StaffBasketSolidSvg,
  StaffClipboardWatermarkSvg,
  StaffClockSvg,
  StaffCrackWatermarkSvg,
  StaffHeroWarehouseSvg,
  StaffReceiveCratesSvg,
  StaffTileIconSvg,
  StaffWarnTriangleSvg,
  WarehouseArtSvg,
  WarehousePillIcon,
} from '../components/Illustrations';

type StaffView = 'home' | 'damage' | 'consumable' | 'hist' | 'done';

const TILE_STYLES: Record<Bucket, { bg: string; badgeColor: string }> = {
  inUse: { bg: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)', badgeColor: '#1d4ed8' },
  empty: { bg: 'linear-gradient(135deg, #06b6d4 0%, #0284c7 100%)', badgeColor: '#0284c7' },
  damaged: { bg: 'linear-gradient(135deg, #f43f5e 0%, #dc2626 100%)', badgeColor: '#dc2626' },
  destroy: { bg: 'linear-gradient(135deg, #64748b 0%, #475569 100%)', badgeColor: '#475569' },
};

export function StaffHomePage({
  user,
  settings,
  warehouses,
  basketTypes,
  consumables = [],
  transfers,
  externalReviewId,
  onClearExternalReview,
  onRefresh,
  onOfflineQueued,
  onUserWarehouseChange,
  onZoom,
  onToast,
}: {
  user: UserPublic;
  settings: SystemSettingsDto;
  warehouses: WarehouseDto[];
  basketTypes: BasketTypeDto[];
  consumables?: ConsumableDto[];
  transfers: TransferDto[];
  externalReviewId?: string | null;
  onClearExternalReview?: () => void;
  onRefresh: () => Promise<void>;
  onOfflineQueued?: () => void;
  onUserWarehouseChange: (whId: string) => void;
  onZoom: (src: string) => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [view, setView] = useState<StaffView>('home');
  const [modal, setModal] = useState<'recv' | null>(null);
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [homeBtId, setHomeBtId] = useState<string>('all');
  const [actionBtId, setActionBtId] = useState<string>(basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID);
  const [damageBucket, setDamageBucket] = useState<'empty' | 'inUse'>('empty');
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');
  const [histQuery, setHistQuery] = useState('');
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [doneMsg, setDoneMsg] = useState<{ title: string; sub: string }>({ title: 'บันทึกเรียบร้อย', sub: '' });
  const [busy, setBusy] = useState(false);
  const [switchingWh, setSwitchingWh] = useState(false);
  const [consumableSubTab, setConsumableSubTab] = useState<'new' | 'hist'>('new');
  const [consumableReceipt, setConsumableReceipt] = useState<ConsumableReceiptSummary | null>(null);
  const [myReqs, setMyReqs] = useState<ConsumableRequisitionDto[]>([]);
  const [reqsLoading, setReqsLoading] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);

  const submittingRef = useRef(false);
  const damageIdemRef = useRef<string | null>(null);
  const consumableIdemRef = useRef<string | null>(null);

  useEffect(() => {
    if (view !== 'damage') setPhotoBusy(false);
  }, [view]);

  const effectiveWhId = settings.staffCanSwitchWarehouse
    ? user.lastWarehouseId || user.warehouseId || warehouses[0]?.id || ''
    : user.warehouseId || '';

  const wh = effectiveWhId
    ? warehouses.find((w) => w.id === effectiveWhId) ||
      (settings.staffCanSwitchWarehouse ? warehouses[0] : undefined)
    : undefined;

  const pending = transfers.filter((t) => t.status === 'mgr' && t.toWarehouseId === wh?.id);
  const history = transfers.filter(
    (t) => t.toWarehouseId === wh?.id && ['received', 'diff', 'resolved'].includes(t.status),
  );
  const activeReviewId = externalReviewId || reviewId;
  const reviewTarget = activeReviewId ? pending.find((t) => t.id === activeReviewId) || null : null;
  const externalPendingFound = externalReviewId ? pending.some((t) => t.id === externalReviewId) : false;

  useEffect(() => {
    if (!externalReviewId) return;
    if (warehouses.length > 0 && !externalPendingFound) {
      onClearExternalReview?.();
      return;
    }
    setView('home');
    setModal(null);
  }, [externalReviewId, warehouses.length, externalPendingFound, onClearExternalReview]);

  const effectiveHomeBtId =
    homeBtId === 'all' || basketTypes.some((b) => b.id === homeBtId) ? homeBtId : 'all';
  const effectiveActionBtId = basketTypes.some((b) => b.id === actionBtId)
    ? actionBtId
    : basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID;

  const getCounts = (btId: string) => {
    if (!wh) return { inUse: 0, empty: 0, damaged: 0, destroy: 0, total: 0 };
    if (btId === 'all' || !wh.byType || wh.byType.length === 0) {
      if (btId === 'all' || btId === DEFAULT_BASKET_TYPE_ID) {
        return { inUse: wh.inUse, empty: wh.empty, damaged: wh.damaged, destroy: wh.destroy, total: wh.total };
      }
      return { inUse: 0, empty: 0, damaged: 0, destroy: 0, total: 0 };
    }
    const row = wh.byType.find((r) => r.basketTypeId === btId);
    return row
      ? { inUse: row.inUse, empty: row.empty, damaged: row.damaged, destroy: row.destroy, total: row.total }
      : { inUse: 0, empty: 0, damaged: 0, destroy: 0, total: 0 };
  };

  const homeCounts = getCounts(effectiveHomeBtId);
  const actionCounts = getCounts(effectiveActionBtId);

  const homeBtObj =
    effectiveHomeBtId !== 'all'
      ? basketTypes.find((b) => b.id === effectiveHomeBtId) || null
      : basketTypes.length === 1
        ? basketTypes[0]
        : null;
  const actionBtObj = basketTypes.find((b) => b.id === effectiveActionBtId) || null;
  const homeLabels = resolveTypeBucketLabels(homeBtObj, settings?.bucketLabels);
  const actionLabels = resolveTypeBucketLabels(actionBtObj, settings?.bucketLabels);
  const actionTypeSuffix = actionBtObj ? ` (${actionBtObj.name})` : '';

  const handleSwitchWh = async (nextWhId: string) => {
    if (switchingWh || nextWhId === effectiveWhId) return;
    const prevWhId = effectiveWhId;
    setSwitchingWh(true);
    onUserWarehouseChange(nextWhId);
    try {
      await api.switchStaffWarehouse(nextWhId);
      await onRefresh();
    } catch (e) {
      onUserWarehouseChange(prevWhId);
      onToast(e instanceof Error ? e.message : 'เปลี่ยนคลังไม่สำเร็จ', true);
    } finally {
      setSwitchingWh(false);
    }
  };

  const requirePhoto = settings?.requirePhotoOnTransferDamage ?? true;

  const submitDamage = async () => {
    const avail = damageBucket === 'inUse' ? actionCounts.inUse : actionCounts.empty;
    const srcLabel = damageBucket === 'inUse' ? actionLabels.inUse : actionLabels.empty;
    if (!wh || qty < 1 || qty > avail || submittingRef.current || (requirePhoto && photos.length === 0)) {
      return;
    }
    submittingRef.current = true;
    if (!damageIdemRef.current) {
      damageIdemRef.current = `dmg-${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const idem = damageIdemRef.current;
    setBusy(true);
    try {
      if (!navigator.onLine) {
        await enqueueOfflineJob({
          id: idem,
          userId: user.id,
          createdAt: Date.now(),
          kind: 'damage',
          payload: {
            warehouseId: wh.id,
            basketTypeId: effectiveActionBtId,
            fromBucket: damageBucket,
            qty,
            note: note.trim(),
          },
          photos: photos.map((p) => ({ blob: p.blob, kind: 'damage' })),
          idempotencyKey: idem,
          label: `แจ้งชำรุดจาก${srcLabel} ${qty} หน่วย${actionTypeSuffix} (${wh.name})`,
        });
        damageIdemRef.current = null;
        onOfflineQueued?.();
        setDoneMsg({
          title: 'บันทึกคิวออฟไลน์แล้ว',
          sub: `แจ้งชำรุด ${qty} หน่วย${actionTypeSuffix} จาก${srcLabel} — ระบบจะส่งอัตโนมัติเมื่อออนไลน์`,
        });
        setPhotos([]);
        setNote('');
        setView('done');
        return;
      }

      const nextPhotos = [...photos];
      const photoIds: string[] = [];
      for (let idx = 0; idx < nextPhotos.length; idx++) {
        const p = nextPhotos[idx];
        if (p.uploadedId) {
          photoIds.push(p.uploadedId);
        } else {
          const up = await api.uploadPhoto(p.blob, 'damage');
          nextPhotos[idx] = { ...p, uploadedId: up.id };
          photoIds.push(up.id);
        }
      }
      setPhotos(nextPhotos);
      await api.reportDamage({
        warehouseId: wh.id,
        basketTypeId: effectiveActionBtId,
        fromBucket: damageBucket,
        qty,
        photoIds,
        note: note.trim(),
        idempotencyKey: idem,
      });
      damageIdemRef.current = null;
      await onRefresh();
      setDoneMsg({
        title: 'บันทึกเรียบร้อย',
        sub: `แจ้งชำรุด ${qty} หน่วย${actionTypeSuffix} (หักจาก${srcLabel}) ที่ ${wh.name}`,
      });
      setPhotos([]);
      setNote('');
      setView('done');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'แจ้งชำรุดไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const openConsumables = () => {
    consumableIdemRef.current = null;
    setConsumableSubTab('new');
    setView('consumable');
    setReqsLoading(true);
    api
      .getConsumableRequisitions({ limit: 30 })
      .then((res) => setMyReqs(res.requisitions || []))
      .catch(() => setMyReqs([]))
      .finally(() => setReqsLoading(false));
  };

  const submitConsumableWithdraw = async (payload: ConsumableWithdrawSubmitPayload) => {
    if (!wh || submittingRef.current || payload.items.length === 0) return;
    submittingRef.current = true;
    if (!consumableIdemRef.current) {
      consumableIdemRef.current = `creq-${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const idem = consumableIdemRef.current;
    const summaryLabel = payload.resolvedItems
      .map((line) => `${line.item.name} ×${line.qty} ${line.unit}`)
      .join(', ');
    setBusy(true);
    try {
      if (!navigator.onLine) {
        await enqueueOfflineJob({
          id: idem,
          userId: user.id,
          createdAt: Date.now(),
          kind: 'consumable_req',
          payload: {
            warehouseId: wh.id,
            vehicleId: null,
            items: payload.items,
            note: payload.note,
          },
          photos: payload.photos.map((p) => ({ blob: p.blob, kind: 'pick' })),
          idempotencyKey: idem,
          label: `เบิกวัสดุสิ้นเปลือง (${wh.name}): ${summaryLabel}`,
        });
        consumableIdemRef.current = null;
        onOfflineQueued?.();
        setConsumableReceipt({
          reqId: 'รอดำเนินการ (ออฟไลน์)',
          warehouseName: wh.name,
          items: payload.resolvedItems.map((line) => ({
            name: line.item.name,
            qty: line.qty,
            unit: line.unit,
            lineTotal: line.lineTotal,
          })),
          totalAmount: payload.totalAmount,
          note: payload.note,
          offlineWarn: 'ไม่มีสัญญาณ — ระบบจะอัปโหลดรูปและซิงก์ใบเบิกวัสดุสิ้นเปลืองอัตโนมัติเมื่อออนไลน์',
        });
        setView('home');
        return;
      }

      const photoIds: string[] = [];
      for (const p of payload.photos) {
        if (p.uploadedId) photoIds.push(p.uploadedId);
        else {
          const up = await api.uploadPhoto(p.blob, 'pick');
          photoIds.push(up.id);
        }
      }
      const res = await api.createConsumableRequisition({
        warehouseId: wh.id,
        vehicleId: null,
        items: payload.items,
        note: payload.note,
        photoIds,
        idempotencyKey: idem,
      });
      consumableIdemRef.current = null;
      await onRefresh();
      setConsumableReceipt({
        reqId: res.requisition?.id || '',
        warehouseName: res.requisition?.warehouseName || wh.name,
        items: (res.requisition?.items || []).map((line) => ({
          name: line.consumableName,
          qty: line.qty,
          unit: line.unit,
          lineTotal: line.lineTotal,
        })),
        totalAmount: res.requisition?.totalAmount ?? payload.totalAmount,
        note: payload.note,
      });
      setView('home');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เบิกวัสดุสิ้นเปลืองไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  if (view === 'done') {
    return (
      <div className="success">
        <div className="tick">✓</div>
        <h1>{doneMsg.title}</h1>
        <p style={{ fontSize: 20 }}>{doneMsg.sub}</p>
        <button type="button" className="btn" style={{ marginTop: 20 }} onClick={() => setView('home')}>
          กลับหน้างาน
        </button>
      </div>
    );
  }

  if (view === 'damage' && wh) {
    const avail = damageBucket === 'inUse' ? actionCounts.inUse : actionCounts.empty;
    const srcLabel = damageBucket === 'inUse' ? actionLabels.inUse : actionLabels.empty;
    return (
      <div>
        <button
          type="button"
          className="back"
          onClick={() => {
            setPhotoBusy(false);
            setView('home');
          }}
        >
          ‹ กลับ
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
          <span style={{ fontSize: 30 }}>⚠️</span>
          <h1 style={{ margin: 0, borderBottom: '3px solid #ef4444', paddingBottom: 2 }}>แจ้งชำรุด</h1>
        </div>
        <div
          className="card"
          style={{
            padding: '10px 14px',
            background: 'linear-gradient(90deg, #eff6ff, #dbeafe)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontWeight: 700, color: '#1e3a8a' }}>
            <WarehousePillIcon size={24} />
            <div>
              {wh.name} · {srcLabel}มี <b>{avail}</b>
            </div>
          </div>
          <WarehouseArtSvg width={78} height={46} />
        </div>

        {basketTypes.length > 1 && (
          <div className="card" style={{ padding: '12px 14px' }}>
            <div className="muted" style={{ marginBottom: 4 }}>
              🧺 ประเภทวัสดุ
            </div>
            <select
              aria-label="เลือกประเภทชำรุด"
              value={effectiveActionBtId}
              onChange={(e) => {
                const nextBt = e.target.value;
                setActionBtId(nextBt);
                const c = getCounts(nextBt);
                let nextBucket = damageBucket;
                if (nextBucket === 'empty' && c.empty <= 0 && c.inUse > 0) {
                  nextBucket = 'inUse';
                  setDamageBucket('inUse');
                } else if (nextBucket === 'inUse' && c.inUse <= 0 && c.empty > 0) {
                  nextBucket = 'empty';
                  setDamageBucket('empty');
                }
                const maxVal = nextBucket === 'inUse' ? c.inUse : c.empty;
                setQty((prev) => (maxVal <= 0 ? 0 : Math.min(Math.max(1, prev), maxVal)));
              }}
              style={{ width: '100%', fontSize: 19 }}
            >
              {basketTypes.map((bt) => {
                const c = getCounts(bt.id);
                const lbl = resolveTypeBucketLabels(bt, settings?.bucketLabels);
                return (
                  <option key={bt.id} value={bt.id}>
                    {bt.name} ({lbl.empty} {c.empty} · {lbl.inUse} {c.inUse})
                  </option>
                );
              })}
            </select>
          </div>
        )}

        <div className="card" style={{ padding: '12px 14px' }}>
          <div className="muted" style={{ marginBottom: 6 }}>
            📦 ตัดสต๊อกชำรุดออกจากสถานะใด?
          </div>
          <div className="grid g2" style={{ gap: 8 }}>
            {(['empty', 'inUse'] as const).map((bKey) => {
              const count = bKey === 'inUse' ? actionCounts.inUse : actionCounts.empty;
              const lbl = bKey === 'inUse' ? actionLabels.inUse : actionLabels.empty;
              const active = damageBucket === bKey;
              return (
                <button
                  key={bKey}
                  type="button"
                  onClick={() => {
                    setDamageBucket(bKey);
                    setQty((prev) => (count <= 0 ? 0 : Math.min(Math.max(1, prev || 1), count)));
                  }}
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    border: active ? '2px solid #dc2626' : '1.5px solid #cbd5e1',
                    background: active ? '#fef2f2' : '#ffffff',
                    color: active ? '#991b1b' : '#334155',
                    fontWeight: 800,
                    fontSize: 15,
                    cursor: 'pointer',
                    textAlign: 'left',
                  }}
                >
                  <div>{lbl}</div>
                  <div style={{ fontSize: 13, fontWeight: 700, opacity: 0.85 }}>คงเหลือ {count}</div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="card">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div style={{ margin: '0 auto' }}>
              <StackedCratesSvg color="green" badge="warn" size={88} />
            </div>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ textAlign: 'center', fontSize: 22, fontWeight: 800 }}>ระบุจำนวนที่ชำรุด</div>
              {avail <= 0 ? (
                <div className="warn" style={{ marginTop: 8, textAlign: 'center', fontSize: 14.5, fontWeight: 700 }}>
                  ⚠️ ไม่มี{srcLabel}
                  {actionTypeSuffix} คงเหลือให้แจ้งชำรุด (0)
                  {(damageBucket === 'empty' ? actionCounts.inUse : actionCounts.empty) > 0
                    ? ` — กรุณากดเลือกสถานะ "${damageBucket === 'empty' ? actionLabels.inUse : actionLabels.empty}" ด้านบนแทน`
                    : ' — กรุณาเลือกประเภทอื่นที่มีสต๊อก'}
                </div>
              ) : (
                <Stepper value={qty} min={1} max={avail} onChange={setQty} />
              )}
            </div>
          </div>
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="หมายเหตุ (ถ้ามี) เช่น ชำรุดระหว่างขนย้าย"
            style={{ width: '100%', marginTop: 8 }}
          />
        </div>

        <div className="card">
          <div style={{ fontSize: 20, fontWeight: 800 }}>
            📷 ถ่ายรูปวัสดุที่ชำรุด ({requirePhoto ? 'จำเป็นอย่างน้อย 1 รูป' : 'ไม่บังคับ'})
          </div>
          <PhotoCapture
            kind="damage"
            photos={photos}
            onChange={setPhotos}
            onBusyChange={setPhotoBusy}
            onZoom={onZoom}
            onToast={onToast}
          />
        </div>

        <button
          type="button"
          className="btn red"
          disabled={busy || photoBusy || avail <= 0 || qty < 1 || qty > avail || (requirePhoto && photos.length === 0)}
          onClick={() => void submitDamage()}
        >
          {photoBusy
            ? '⏳ กำลังอัปโหลดรูป...'
            : busy
              ? 'กำลังบันทึก...'
              : avail <= 0
                ? `ไม่มี${srcLabel}ให้แจ้งชำรุด (0)`
                : requirePhoto && photos.length === 0
                  ? '📷 กรุณาถ่ายรูปหลักฐานอย่างน้อย 1 รูป'
                  : '📨 แจ้งชำรุด'}
        </button>
      </div>
    );
  }

  if (view === 'consumable' && wh) {
    return (
      <div>
        <button type="button" className="back" onClick={() => setView('home')}>
          ‹ กลับ
        </button>
        <h1 style={{ marginBottom: 10 }}>📦 เบิกวัสดุสิ้นเปลือง</h1>
        <div className="hist-tabs-group" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className={`hist-tab-pill${consumableSubTab === 'new' ? ' active' : ''}`}
            onClick={() => setConsumableSubTab('new')}
          >
            ＋ เบิกวัสดุใหม่
          </button>
          <button
            type="button"
            className={`hist-tab-pill${consumableSubTab === 'hist' ? ' active' : ''}`}
            onClick={() => setConsumableSubTab('hist')}
          >
            🕘 ประวัติการเบิกส่วนตัว ({myReqs.length})
          </button>
        </div>

        {consumableSubTab === 'hist' ? (
          reqsLoading ? (
            <div className="card muted" style={{ textAlign: 'center' }}>
              กำลังโหลดประวัติ...
            </div>
          ) : myReqs.length === 0 ? (
            <div className="card muted" style={{ textAlign: 'center', padding: 24 }}>
              ยังไม่มีประวัติการเบิกวัสดุสิ้นเปลืองของคุณ
            </div>
          ) : (
            <div className="grid" style={{ gap: 10 }}>
              {myReqs.map((r) => (
                <div key={r.id} className="card" style={{ opacity: r.status === 'cancelled' ? 0.65 : 1 }}>
                  <div className="row sp" style={{ marginBottom: 6 }}>
                    <b style={{ color: '#9a3412' }}>{r.id}</b>
                    <span
                      className="st"
                      style={
                        r.status === 'cancelled'
                          ? { background: '#f1f5f9', color: '#64748b' }
                          : { background: '#dcfce7', color: '#15803d' }
                      }
                    >
                      {r.status === 'cancelled' ? 'ยกเลิกแล้ว' : 'เบิกสำเร็จ'}
                    </span>
                  </div>
                  <div className="muted" style={{ fontSize: 13.5, marginBottom: 6 }}>
                    {formatThaiTime(r.createdAt)} · {r.warehouseName}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {r.items.map((it) => (
                      <span
                        key={it.id}
                        style={{
                          padding: '3px 10px',
                          borderRadius: 99,
                          fontSize: 13.5,
                          fontWeight: 700,
                          background: '#fffbeb',
                          color: '#9a3412',
                          border: '1px solid #fde68a',
                        }}
                      >
                        {it.consumableName} × {it.qty.toLocaleString('en-US')} {it.unit}
                      </span>
                    ))}
                  </div>
                  {r.note && (
                    <div className="muted" style={{ marginTop: 6, fontSize: 13.5 }}>
                      📝 {r.note}
                    </div>
                  )}
                  {r.photos.length > 0 && (
                    <div style={{ marginTop: 6 }}>
                      <PhotosRow photos={r.photos} onZoom={onZoom} />
                    </div>
                  )}
                </div>
              ))}
            </div>
          )
        ) : (
          <ConsumableWithdrawPanel
            warehouses={[wh]}
            initialWarehouseId={wh.id}
            lockWarehouse={true}
            consumables={consumables}
            busy={busy}
            onZoom={onZoom}
            onToast={onToast}
            onSubmit={submitConsumableWithdraw}
          />
        )}
      </div>
    );
  }

  if (view === 'hist') {
    const q = histQuery.trim().toLowerCase();
    const filtered = history.filter((t) =>
      q
        ? [t.id, t.fromWarehouseName, t.toWarehouseName || '', t.driverName, t.vehicleLabel, t.basketTypeName]
            .join(' ')
            .toLowerCase()
            .includes(q)
        : true,
    );
    return (
      <div>
        <button type="button" className="back" onClick={() => setView('home')}>
          ‹ กลับ
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <ClipboardCheckSvg size={42} />
          <h1 style={{ margin: 0, borderBottom: '3px solid #3b82f6', paddingBottom: 2 }}>
            ประวัติการรับวัสดุ
          </h1>
        </div>
        <div className="card" style={{ padding: 12 }}>
          <input
            value={histQuery}
            onChange={(e) => setHistQuery(e.target.value)}
            placeholder="🔍 ค้นหาเลขที่งาน / คลัง / พนักงานขนส่ง"
            style={{ width: '100%', borderRadius: 99, padding: '10px 16px' }}
          />
        </div>
        {filtered.length === 0 ? (
          <div className="card" style={{ textAlign: 'center', padding: '28px 18px' }}>
            <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', gap: 8, marginBottom: 10 }}>
              <StackedCratesSvg color="both" size={110} />
              <ClipboardCheckSvg size={64} />
            </div>
            <div style={{ fontSize: 21, fontWeight: 800, color: '#0f172a' }}>ยังไม่มีประวัติการรับวัสดุ</div>
            <div className="muted" style={{ marginTop: 4 }}>
              เมื่อมีการรับวัสดุเข้าคลัง ข้อมูลจะแสดงที่นี่
            </div>
          </div>
        ) : (
          filtered.map((t) => (
            <div key={t.id} className="card">
              <RouteLine t={t} />
              <div className="row sp" style={{ marginTop: 6 }}>
                <span>
                  เบิก {t.pickQty} หน่วย
                  {t.recvQty !== null ? (
                    <>
                      {' '}
                      · รับจริง <b>{t.recvQty}</b> หน่วย
                    </>
                  ) : (
                    ''
                  )}
                  {t.basketTypeName ? ` (${t.basketTypeName})` : ''}
                </span>
                <StatusBadge status={t.status} />
              </div>
              <div className="muted" style={{ marginTop: 4 }}>
                {formatThaiTime(t.receivedAt || t.createdAt)} · พนักงานขนส่ง: {t.driverName} · ผู้รับ: {t.recvByName || '-'}
              </div>
              {t.recvNote && <div className="muted">📝 {t.recvNote}</div>}
              <PhotosRow photos={[...t.pickPhotos, ...t.deliverPhotos, ...t.receivePhotos]} onZoom={onZoom} />
            </div>
          ))
        )}
      </div>
    );
  }

  if (!wh) {
    return <div className="card muted">ยังไม่ได้กำหนดคลังสินค้า</div>;
  }

  return (
    <div>
      <div className="wh-pill-wrap">
        <WarehousePillIcon size={28} />
        {settings.staffCanSwitchWarehouse ? (
          <select
            aria-label="เลือกคลัง"
            className="wh-pill-select"
            disabled={switchingWh}
            value={wh.id}
            onChange={(e) => void handleSwitchWh(e.target.value)}
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>
        ) : (
          <div className="wh-pill-select" style={{ cursor: 'default' }}>
            {wh.name}
          </div>
        )}
      </div>

      {basketTypes.length > 1 && (
        <div className="wh-pill-wrap" style={{ marginTop: -2, marginBottom: 10 }}>
          <span aria-hidden="true" style={{ fontSize: 18 }}>
            🧺
          </span>
          <select
            aria-label="เลือกประเภทวัสดุ"
            className="wh-pill-select"
            value={effectiveHomeBtId}
            onChange={(e) => setHomeBtId(e.target.value)}
          >
            <option value="all">ทุกประเภท (รวมทั้งหมด)</option>
            {basketTypes.map((bt) => (
              <option key={bt.id} value={bt.id}>
                {bt.name} ({bt.code})
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="hero-banner staff-hero-banner">
        <div className="hero-top">
          <div className="hero-count-row">
            <div className="hero-icon-box">
              <StaffBasketSolidSvg size={32} />
            </div>
            <div className="staff-hero-divider" aria-hidden="true" />
            <div>
              <div className="staff-hero-label">
                วัสดุคงเหลือ
                {effectiveHomeBtId !== 'all'
                  ? ` (${basketTypes.find((b) => b.id === effectiveHomeBtId)?.name || ''})`
                  : ''}
              </div>
              <div className="big">{homeCounts.total.toLocaleString('en-US')}</div>
            </div>
          </div>
          <StaffHeroWarehouseSvg width={160} height={94} />
        </div>
        <div className="hero-tiles staff-hero-tiles">
          {BUCKETS.map((b) => {
            const pct = homeCounts.total > 0 ? ((homeCounts[b] / homeCounts.total) * 100).toFixed(1) : '0.0';
            return (
              <div key={b} className="hero-tile staff-hero-tile" style={{ background: TILE_STYLES[b].bg }}>
                <div className="hero-tile-head">
                  <span className="staff-tile-icon-circle">
                    <StaffTileIconSvg kind={b} size={15} />
                  </span>
                  <span>{homeLabels[b]}</span>
                </div>
                <div className="staff-tile-bottom">
                  <div className="hero-tile-num">{homeCounts[b].toLocaleString('en-US')}</div>
                  <span className="staff-tile-pct" style={{ color: TILE_STYLES[b].badgeColor }}>
                    {pct}%
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid staff-actions-grid">
        <button type="button" className="action-card staff-action-wide staff-action-green" onClick={() => setModal('recv')}>
          <div className="action-card-icon staff-icon-box">
            <StaffBasketSolidSvg size={30} />
          </div>
          <div className="action-card-body">
            <div className="action-card-title">
              <span>รับวัสดุเข้าคลัง</span>
              {pending.length > 0 && (
                <span className="count-pill" style={{ color: '#15803d' }}>
                  {pending.length}
                </span>
              )}
            </div>
            <div className="action-card-sub">พนักงานขนส่งนำวัสดุมาถึงแล้ว กรุณาตรวจนับและยืนยันการรับ</div>
          </div>
          <StaffReceiveCratesSvg />
          <div className="action-chevron">›</div>
        </button>

        <div className="grid g2 staff-actions-pair">
          <button
            type="button"
            className="action-card staff-action-sq staff-action-red"
            onClick={() => {
              const targetBt =
                effectiveHomeBtId !== 'all'
                  ? effectiveHomeBtId
                  : basketTypes.find((b) => {
                      const c = getCounts(b.id);
                      return c.empty > 0 || c.inUse > 0;
                    })?.id ||
                    basketTypes[0]?.id ||
                    DEFAULT_BASKET_TYPE_ID;
              const counts = getCounts(targetBt);
              const nextBucket: 'empty' | 'inUse' =
                counts.empty > 0 ? 'empty' : counts.inUse > 0 ? 'inUse' : 'empty';
              const avail = nextBucket === 'inUse' ? counts.inUse : counts.empty;
              setActionBtId(targetBt);
              setDamageBucket(nextBucket);
              setQty(avail > 0 ? 1 : 0);
              setNote('');
              setPhotos([]);
              setPhotoBusy(false);
              damageIdemRef.current = null;
              setView('damage');
            }}
          >
            <div className="staff-sq-top">
              <div className="action-card-icon staff-icon-box">
                <StaffWarnTriangleSvg size={28} />
              </div>
              <div className="action-chevron">›</div>
            </div>
            <div className="action-card-body">
              <div className="action-card-title">แจ้งชำรุด</div>
              <div className="action-card-sub">วัสดุแตกหรือเสียหาย</div>
            </div>
            <StaffCrackWatermarkSvg />
          </button>

          <button
            type="button"
            className="action-card staff-action-sq staff-action-dark"
            onClick={() => {
              setHistQuery('');
              setView('hist');
            }}
          >
            <div className="staff-sq-top">
              <div className="action-card-icon staff-icon-box">
                <StaffClockSvg size={28} />
              </div>
              <div className="action-chevron">›</div>
            </div>
            <div className="action-card-body">
              <div className="action-card-title">ประวัติการรับ</div>
              <div className="action-card-sub">รับแล้ว {history.length} งาน</div>
            </div>
            <StaffClipboardWatermarkSvg />
          </button>
        </div>

        <button
          type="button"
          className="action-card staff-action-wide driver-card-amber"
          onClick={openConsumables}
        >
          <div className="action-card-icon staff-icon-box">
            <DriverActionIconSvg kind="consumable" size={28} />
          </div>
          <div className="action-card-body">
            <div className="action-card-title">📦 เบิกวัสดุสิ้นเปลือง</div>
            <div className="action-card-sub">เลือกรายการ หน่วยที่เบิก จำนวน และดูประวัติการเบิกส่วนตัว</div>
          </div>
          <div className="action-chevron">›</div>
        </button>
      </div>

      {modal === 'recv' && (
        <Modal
          title="🧺 รับวัสดุเข้าคลัง"
          color="linear-gradient(135deg, #22c55e, #15803d)"
          maxWidth="640px"
          onClose={() => setModal(null)}
        >
          {pending.length === 0 ? (
            <div className="muted" style={{ textAlign: 'center', padding: 16 }}>
              ไม่มีวัสดุที่รอรับ
            </div>
          ) : (
            pending.map((t) => (
              <div
                key={t.id}
                className="card"
                style={{
                  boxShadow: '0 6px 18px rgba(15, 23, 42, 0.08)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: 14,
                  flexWrap: 'wrap',
                }}
              >
                <StackedCratesSvg color="green" badge="check" size={84} />
                <div style={{ flex: 1, minWidth: 200 }}>
                  <span className="st" style={{ background: '#dcfce7', color: '#166534', marginBottom: 6 }}>
                    {t.id}
                  </span>
                  <RouteLine t={t} />
                  <div
                    style={{
                      display: 'inline-block',
                      background: '#dcfce7',
                      color: '#166534',
                      borderRadius: 99,
                      padding: '3px 12px',
                      fontWeight: 800,
                      margin: '6px 0',
                    }}
                  >
                    🧺 ส่งมอบ {t.delivQty} หน่วย{t.basketTypeName ? ` (${t.basketTypeName})` : ''}
                  </div>
                  <div className="muted">👤 ขนส่ง: {t.driverName}</div>
                </div>
                <button
                  type="button"
                  className="btn green sm"
                  style={{ borderRadius: 99, padding: '12px 20px', fontSize: 17 }}
                  onClick={() => {
                    setModal(null);
                    onClearExternalReview?.();
                    setReviewId(t.id);
                  }}
                >
                  ✓ ตรวจรับ ›
                </button>
              </div>
            ))
          )}
        </Modal>
      )}

      {reviewTarget && (
        <Modal
          title="📥 ตรวจรับวัสดุ"
          color="linear-gradient(135deg, #22c55e, #15803d)"
          closeOnBackdrop={false}
          onClose={() => {
            if (reviewBusy) return;
            setReviewId(null);
            onClearExternalReview?.();
          }}
        >
          <ReviewTransferBody
            transfer={reviewTarget}
            requirePhotoOnShortReceive={settings.requirePhotoOnShortReceive}
            onZoom={onZoom}
            onToast={onToast}
            onBusyChange={setReviewBusy}
            onReceived={() => {
              setReviewBusy(false);
              setReviewId(null);
              onClearExternalReview?.();
              void onRefresh();
            }}
          />
        </Modal>
      )}

      {consumableReceipt && (
        <ConsumableWithdrawReceiptModal
          summary={consumableReceipt}
          onClose={() => setConsumableReceipt(null)}
        />
      )}
    </div>
  );
}
