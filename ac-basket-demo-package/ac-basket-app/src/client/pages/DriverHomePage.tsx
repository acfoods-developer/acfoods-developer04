import { useEffect, useRef, useState } from 'react';
import {
  DEFAULT_BASKET_TYPE_ID,
  resolveTypeBucketLabels,
  type BasketTypeDto,
  type ConsumableDto,
  type ConsumableRequisitionDto,
  type SystemSettingsDto,
  type TransferDto,
  type UserPublic,
  type VehicleDto,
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
import { PhotosRow, RouteLine, StatusBadge } from '../components/TransferViews';
import {
  DriverActionIconSvg,
  PageBadgeIconSvg,
  StaffWarnTriangleSvg,
} from '../components/Illustrations';

type DriverView = 'home' | 'new' | 'trip' | 'consumable' | 'done';

export function DriverHomePage({
  user,
  settings,
  warehouses,
  basketTypes,
  consumables = [],
  vehicles,
  transfers,
  openLostSignal,
  openWaySignal,
  onRefresh,
  onOfflineQueued,
  onZoom,
  onToast,
}: {
  user: UserPublic;
  settings?: SystemSettingsDto | null;
  warehouses: WarehouseDto[];
  basketTypes: BasketTypeDto[];
  consumables?: ConsumableDto[];
  vehicles: VehicleDto[];
  transfers: TransferDto[];
  openLostSignal?: number;
  openWaySignal?: number;
  onRefresh: () => Promise<void>;
  onOfflineQueued: () => void;
  onZoom: (src: string) => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [view, setView] = useState<DriverView>('home');
  const [modal, setModal] = useState<'lost' | 'way' | 'wait2' | null>(null);
  const [activeTransfer, setActiveTransfer] = useState<TransferDto | null>(null);
  const [consumableSubTab, setConsumableSubTab] = useState<'new' | 'hist'>('new');
  const [myReqs, setMyReqs] = useState<ConsumableRequisitionDto[]>([]);
  const [reqsLoading, setReqsLoading] = useState(false);
  const [consumableReceipt, setConsumableReceipt] = useState<ConsumableReceiptSummary | null>(null);

  const defaultVeh = vehicles.find((v) => v.defaultDriverId === user.id)?.id || '';
  const vehicleManuallyChangedRef = useRef(false);
  const [fromWhId, setFromWhId] = useState<string>(warehouses[0]?.id || '');
  const [basketTypeId, setBasketTypeId] = useState<string>(basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID);
  const [toWhId, setToWhId] = useState<string>('');
  const [vehicleId, setVehicleId] = useState<string>(defaultVeh);
  const [qty, setQty] = useState<number>(10);
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [doneState, setDoneState] = useState<{ title: string; sub: string; detail?: string; warn?: string }>({
    title: 'บันทึกเรียบร้อย',
    sub: '',
  });
  const [busy, setBusy] = useState(false);

  const submittingRef = useRef(false);
  const pickupIdemRef = useRef<string | null>(null);
  const deliverIdemRef = useRef<string | null>(null);
  const consumableIdemRef = useRef<string | null>(null);

  useEffect(() => {
    if (view !== 'new' && view !== 'trip') setPhotoBusy(false);
  }, [view]);

  const requirePhoto = settings?.requirePhotoOnTransferDamage ?? true;
  const effectiveFromWhId = warehouses.some((w) => w.id === fromWhId) ? fromWhId : warehouses[0]?.id || '';
  const effectivePickupToWhId = warehouses.some((w) => w.id === toWhId) ? toWhId : '';
  const effectiveDeliverToWhId = warehouses.some((w) => w.id === toWhId) ? toWhId : '';

  useEffect(() => {
    if (defaultVeh && !vehicleManuallyChangedRef.current) {
      vehicleManuallyChangedRef.current = true;
      setVehicleId((prev) => prev || defaultVeh);
    }
  }, [defaultVeh]);

  const effectiveBtId = basketTypes.some((b) => b.id === basketTypeId)
    ? basketTypeId
    : basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID;

  const activeBtObj = basketTypes.find((b) => b.id === effectiveBtId) || null;
  const inUseLabel = resolveTypeBucketLabels(activeBtObj, settings?.bucketLabels).inUse;

  const getWhTypeInUse = (w: WarehouseDto | undefined, btId: string): number => {
    if (!w) return 0;
    if (w.byType && w.byType.length > 0) {
      return w.byType.find((r) => r.basketTypeId === btId)?.inUse ?? 0;
    }
    return btId === DEFAULT_BASKET_TYPE_ID ? w.inUse : 0;
  };

  const inTransit = transfers.filter((t) => t.status === 'transit' && t.driverId === user.id);
  const waitingMgr = transfers.filter((t) => t.status === 'mgr' && t.driverId === user.id);
  const lostAlerts = transfers.filter(
    (t) =>
      t.driverId === user.id &&
      (t.status === 'diff' || t.status === 'resolved') &&
      t.notifyDriver &&
      !t.driverAck,
  );

  useEffect(() => {
    if (openLostSignal && openLostSignal > 0) {
      setView('home');
      setModal('lost');
    }
  }, [openLostSignal]);

  useEffect(() => {
    if (openWaySignal && openWaySignal > 0) {
      setView('home');
      setModal('way');
    }
  }, [openWaySignal]);

  const openNew = () => {
    const firstWhObj = warehouses[0];
    const firstWh = firstWhObj?.id || '';
    const firstAvailBt =
      basketTypes.find((bt) => getWhTypeInUse(firstWhObj, bt.id) > 0)?.id ||
      basketTypes[0]?.id ||
      DEFAULT_BASKET_TYPE_ID;
    pickupIdemRef.current = null;
    setPhotoBusy(false);
    setFromWhId(firstWh);
    setToWhId('');
    setBasketTypeId(firstAvailBt);
    setVehicleId(defaultVeh);
    setQty(Math.min(10, Math.max(1, getWhTypeInUse(firstWhObj, firstAvailBt) || 1)));
    setPhotos([]);
    setView('new');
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
    if (submittingRef.current) return;
    const whObj = warehouses.find((w) => w.id === payload.warehouseId) || warehouses[0];
    if (!whObj || payload.items.length === 0) return;

    submittingRef.current = true;
    if (!consumableIdemRef.current) {
      consumableIdemRef.current = `creq-${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const idem = consumableIdemRef.current;
    const vehLabel = (payload.vehicleId && vehicles.find((v) => v.id === payload.vehicleId)?.label) || '';
    const summaryText = payload.resolvedItems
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
            warehouseId: whObj.id,
            vehicleId: payload.vehicleId,
            items: payload.items,
            note: payload.note,
          },
          photos: payload.photos.map((p) => ({ blob: p.blob, kind: 'pick' })),
          idempotencyKey: idem,
          label: `เบิกวัสดุสิ้นเปลือง (${whObj.name}): ${summaryText}`,
        });
        consumableIdemRef.current = null;
        onOfflineQueued();
        setConsumableReceipt({
          reqId: 'OFFLINE',
          warehouseName: whObj.name,
          vehicleLabel: vehLabel || undefined,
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
        warehouseId: whObj.id,
        vehicleId: payload.vehicleId,
        items: payload.items,
        note: payload.note,
        photoIds,
        idempotencyKey: idem,
      });
      consumableIdemRef.current = null;
      await onRefresh();
      const respItems = res.requisition?.items || [];
      setConsumableReceipt({
        reqId: res.requisition?.id || '-',
        warehouseName: whObj.name,
        vehicleLabel: vehLabel || undefined,
        items:
          respItems.length > 0
            ? respItems.map((line) => ({
                name: line.consumableName,
                qty: line.qty,
                unit: line.unit,
                lineTotal: line.lineTotal,
              }))
            : payload.resolvedItems.map((line) => ({
                name: line.item.name,
                qty: line.qty,
                unit: line.unit,
                lineTotal: line.lineTotal,
              })),
        totalAmount: res.requisition?.totalAmount ?? payload.totalAmount,
        note: payload.note,
      });
      onToast(`เบิกวัสดุสิ้นเปลือง ${payload.items.length} รายการแล้ว`);
      setView('home');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เบิกวัสดุสิ้นเปลืองไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const openDeliverTrip = (t: TransferDto) => {
    const destId = t.toWarehouseId && warehouses.some((w) => w.id === t.toWarehouseId) ? t.toWarehouseId : '';
    deliverIdemRef.current = null;
    setPhotoBusy(false);
    setActiveTransfer(t);
    setToWhId(destId);
    setQty(t.pickQty);
    setPhotos([]);
    setModal(null);
    setView('trip');
  };

  const submitPickup = async () => {
    if (submittingRef.current || photoBusy) return;
    const fromWh = warehouses.find((w) => w.id === effectiveFromWhId);
    const toWh = effectivePickupToWhId ? warehouses.find((w) => w.id === effectivePickupToWhId) : null;
    const veh = vehicles.find((v) => v.id === vehicleId);
    const availInUse = getWhTypeInUse(fromWh, effectiveBtId);
    if (!fromWh || !veh || qty < 1 || qty > availInUse || (requirePhoto && photos.length === 0)) return;

    const btObj = basketTypes.find((b) => b.id === effectiveBtId);
    const btLabel = btObj ? ` (${btObj.name})` : '';
    const destName = toWh ? toWh.name : '(ยังไม่ระบุปลายทาง)';
    submittingRef.current = true;
    if (!pickupIdemRef.current) {
      pickupIdemRef.current = `pick-${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const idem = pickupIdemRef.current;
    setBusy(true);
    try {
      if (!navigator.onLine) {
        await enqueueOfflineJob({
          id: idem,
          userId: user.id,
          createdAt: Date.now(),
          kind: 'pickup',
          payload: {
            fromWarehouseId: fromWh.id,
            toWarehouseId: toWh?.id || null,
            vehicleId: veh.id,
            basketTypeId: effectiveBtId,
            qty,
          },
          photos: photos.map((p) => ({ blob: p.blob, kind: 'pick' })),
          idempotencyKey: idem,
          label: `เบิก ${qty} หน่วย${btLabel} (${fromWh.name} → ${destName})`,
        });
        pickupIdemRef.current = null;
        onOfflineQueued();
        setDoneState({
          title: 'บันทึกคิวออฟไลน์แล้ว',
          sub: `เบิก ${qty} หน่วย${btLabel} จาก ${fromWh.name} → ${destName}`,
          detail: `รถขนส่ง: ${veh.label}`,
          warn: 'ไม่มีสัญญาณ — ระบบจะอัปโหลดรูปและซิงก์อัตโนมัติเมื่อออนไลน์',
        });
        setPhotos([]);
        setPhotoBusy(false);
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
          const up = await api.uploadPhoto(p.blob, 'pick');
          nextPhotos[idx] = { ...p, uploadedId: up.id };
          photoIds.push(up.id);
        }
      }
      setPhotos(nextPhotos);
      await api.createTransfer({
        fromWarehouseId: fromWh.id,
        toWarehouseId: toWh?.id || null,
        vehicleId: veh.id,
        basketTypeId: effectiveBtId,
        qty,
        photoIds,
        idempotencyKey: idem,
      });
      pickupIdemRef.current = null;
      await onRefresh();
      setDoneState({
        title: 'เบิกแล้ว',
        sub: `เบิก ${qty} หน่วย${btLabel} จาก ${fromWh.name} → ${destName}`,
        detail: `รถขนส่ง: ${veh.label} — กรุณากดส่งมอบเมื่อถึงปลายทาง`,
      });
      setPhotos([]);
      setPhotoBusy(false);
      setView('done');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เบิกไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const submitDeliver = async () => {
    if (
      submittingRef.current ||
      photoBusy ||
      !activeTransfer ||
      !effectiveDeliverToWhId ||
      qty < 1 ||
      (requirePhoto && photos.length === 0)
    ) {
      return;
    }

    const elapsedMs = Date.now() - activeTransfer.createdAt;
    if (elapsedMs < 180_000 && activeTransfer.fromWarehouseId !== effectiveDeliverToWhId) {
      const secs = Math.max(1, Math.round(elapsedMs / 1000));
      if (
        !window.confirm(
          `รายการนี้เบิกออกเมื่อ ${secs < 60 ? `${secs} วินาที` : `${Math.round(secs / 60)} นาที`}ที่ผ่านมา\n\nกรุณากด "ส่งมอบ" เมื่อรถเดินทางถึงคลังปลายทางจริงเท่านั้น\nยืนยันว่าเดินทางถึงคลังปลายทางแล้วใช่หรือไม่?`,
        )
      ) {
        return;
      }
    }

    const destWh = warehouses.find((w) => w.id === effectiveDeliverToWhId);
    const deliverBtName =
      activeTransfer.basketTypeName || basketTypes.find((b) => b.id === activeTransfer.basketTypeId)?.name || '';
    const deliverBtLabel = deliverBtName ? ` (${deliverBtName})` : '';
    const deliverDetail = [
      `เลขที่งาน ${activeTransfer.id}`,
      activeTransfer.fromWarehouseName ? `จาก ${activeTransfer.fromWarehouseName}` : '',
      activeTransfer.vehicleLabel ? `🚚 ${activeTransfer.vehicleLabel}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    submittingRef.current = true;
    if (!deliverIdemRef.current) {
      deliverIdemRef.current = `deliv-${activeTransfer.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const idem = deliverIdemRef.current;
    setBusy(true);
    try {
      if (!navigator.onLine) {
        await enqueueOfflineJob({
          id: idem,
          userId: user.id,
          createdAt: Date.now(),
          kind: 'deliver',
          payload: { transferId: activeTransfer.id, toWarehouseId: effectiveDeliverToWhId, qty },
          photos: photos.map((p) => ({ blob: p.blob, kind: 'deliver' })),
          idempotencyKey: idem,
          label: `ส่งมอบ ${activeTransfer.id}: ${qty} หน่วย${deliverBtLabel}`,
        });
        deliverIdemRef.current = null;
        onOfflineQueued();
        setDoneState({
          title: 'บันทึกคิวออฟไลน์แล้ว',
          sub: `ส่งมอบ ${qty} หน่วย${deliverBtLabel} ที่ ${destWh?.name || effectiveDeliverToWhId}`,
          detail: deliverDetail,
          warn: 'ไม่มีสัญญาณ — ระบบจะส่งข้อมูลอัตโนมัติเมื่อกลับมาออนไลน์',
        });
        setPhotos([]);
        setPhotoBusy(false);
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
          const up = await api.uploadPhoto(p.blob, 'deliver');
          nextPhotos[idx] = { ...p, uploadedId: up.id };
          photoIds.push(up.id);
        }
      }
      setPhotos(nextPhotos);
      await api.deliverTransfer(activeTransfer.id, {
        toWarehouseId: effectiveDeliverToWhId,
        qty,
        photoIds,
        idempotencyKey: idem,
      });
      deliverIdemRef.current = null;
      await onRefresh();
      setDoneState({
        title: 'ส่งมอบแล้ว',
        sub: `ส่งมอบ ${qty} หน่วย${deliverBtLabel} ที่ ${destWh?.name || effectiveDeliverToWhId}`,
        detail: deliverDetail,
        warn: 'รอคลังปลายทางหรือผู้จัดการตรวจรับและเพิ่มเข้าคลัง',
      });
      setPhotos([]);
      setPhotoBusy(false);
      setView('done');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ส่งมอบไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const handleAckLost = async (id: string) => {
    if (submittingRef.current || busy) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      await api.ackLost(id);
      onToast('รับทราบแล้ว');
      await onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ไม่สามารถรับทราบได้', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  if (view === 'done') {
    return (
      <div className="success">
        <div className="tick">✓</div>
        <h1>{doneState.title}</h1>
        <p style={{ fontSize: 22, fontWeight: 700, marginBottom: doneState.detail ? 6 : undefined }}>{doneState.sub}</p>
        {doneState.detail && (
          <div className="muted" style={{ fontSize: 15, marginBottom: 12 }}>
            {doneState.detail}
          </div>
        )}
        {doneState.warn && <div className="warn">{doneState.warn}</div>}
        <button type="button" className="btn" style={{ marginTop: 20 }} onClick={() => setView('home')}>
          กลับหน้างาน
        </button>
      </div>
    );
  }

  if (view === 'new') {
    const fromWh = warehouses.find((w) => w.id === effectiveFromWhId);
    const availInUse = getWhTypeInUse(fromWh, effectiveBtId);
    const maxQty = Math.max(1, availInUse || 1);
    const canSubmit =
      !busy &&
      !photoBusy &&
      Boolean(fromWh && vehicleId && qty >= 1 && qty <= availInUse) &&
      (!requirePhoto || photos.length > 0);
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
        <h1>📥 เบิกวัสดุหมุนเวียน</h1>
        <div className="card">
          <div className="muted">1. เบิกจากคลัง (ต้นทาง) *</div>
          <select
            aria-label="คลังต้นทาง"
            value={effectiveFromWhId}
            onChange={(e) => {
              const nextFrom = e.target.value;
              setFromWhId(nextFrom);
              const wObj = warehouses.find((w) => w.id === nextFrom);
              if (wObj) {
                const cap = getWhTypeInUse(wObj, effectiveBtId);
                setQty((prev) => Math.min(prev, Math.max(1, cap)));
              }
            }}
            style={{ width: '100%', fontSize: 21, marginBottom: 12, marginTop: 4 }}
          >
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </select>

          <div className="muted">2. คลังปลายทาง (เลือกตอนส่งได้)</div>
          <select
            aria-label="คลังปลายทาง"
            value={effectivePickupToWhId}
            onChange={(e) => setToWhId(e.target.value)}
            style={{ width: '100%', fontSize: 20, marginBottom: 12, marginTop: 4 }}
          >
            <option value="">— ยังไม่ระบุปลายทาง (เลือกเมื่อถึงจุดส่ง) —</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.id === effectiveFromWhId ? ' (ส่งกลับคลังเดิม)' : ''}
              </option>
            ))}
          </select>

          {basketTypes.length > 1 && (
            <div style={{ marginBottom: 12 }}>
              <div className="muted">🧺 ประเภทวัสดุ</div>
              <select
                aria-label="เลือกประเภทที่จะเบิก"
                value={effectiveBtId}
                onChange={(e) => {
                  const nextBt = e.target.value;
                  setBasketTypeId(nextBt);
                  const cap = getWhTypeInUse(fromWh, nextBt);
                  setQty((prev) => Math.min(Math.max(1, prev), Math.max(1, cap)));
                }}
                style={{ width: '100%', fontSize: 20, marginTop: 4 }}
              >
                {basketTypes.map((bt) => (
                  <option key={bt.id} value={bt.id}>
                    {bt.name} ({resolveTypeBucketLabels(bt, settings?.bucketLabels).inUse}{' '}
                    {getWhTypeInUse(fromWh, bt.id)})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="muted">3. รถ *</div>
          <select
            aria-label="เลือกรถขนส่ง"
            value={vehicleId}
            onChange={(e) => {
              vehicleManuallyChangedRef.current = true;
              setVehicleId(e.target.value);
            }}
            style={{ width: '100%', fontSize: 20, marginTop: 4 }}
          >
            <option value="">— เลือกรถ —</option>
            {vehicles.map((v) => (
              <option key={v.id} value={v.id}>
                {v.label}
              </option>
            ))}
          </select>
        </div>

        <div className="card">
          <div style={{ textAlign: 'center', fontSize: 21, fontWeight: 800 }}>4. ระบุจำนวนที่เบิก</div>
          <div className="muted" style={{ textAlign: 'center' }}>
            คลังนี้มี ({inUseLabel}) {availInUse}
          </div>
          <Stepper value={qty} min={1} max={maxQty} onChange={setQty} />
        </div>

        <div className="card">
          <div style={{ fontSize: 20, fontWeight: 800 }}>
            5. 📷 ถ่ายรูปรายการที่เบิก ({requirePhoto ? 'จำเป็นอย่างน้อย 1 รูป' : 'ไม่บังคับ'})
          </div>
          <PhotoCapture
            kind="pick"
            photos={photos}
            onChange={setPhotos}
            onBusyChange={setPhotoBusy}
            onZoom={onZoom}
            onToast={onToast}
          />
        </div>

        <button type="button" className="btn green" disabled={!canSubmit} onClick={() => void submitPickup()}>
          {photoBusy
            ? '⏳ กำลังอัปโหลดรูป...'
            : busy
              ? 'กำลังบันทึก...'
              : requirePhoto && photos.length === 0
                ? '📷 กรุณาถ่ายรูปหลักฐานอย่างน้อย 1 รูป'
                : '🚚 เบิก ออกเดินทาง'}
        </button>
      </div>
    );
  }

  if (view === 'consumable') {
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
              ยังไม่มีประวัติการเบิกวัสดุสิ้นเปลือง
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
                    {r.vehicleLabel ? ` · 🚚 ${r.vehicleLabel}` : ''}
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
            warehouses={warehouses}
            initialWarehouseId={warehouses[0]?.id || ''}
            vehicles={vehicles}
            initialVehicleId={defaultVeh}
            showVehicle={true}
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

  if (view === 'trip' && activeTransfer) {
    const tooEarly =
      Date.now() - activeTransfer.createdAt < 180_000 &&
      activeTransfer.fromWarehouseId !== effectiveDeliverToWhId;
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
        <h1>📍 ส่งมอบที่ปลายทาง</h1>
        {tooEarly && (
          <div className="warn" style={{ marginBottom: 12, fontWeight: 700 }}>
            ⚠️ รายการนี้เบิกออกภายใน 3 นาทีที่ผ่านมา — กรุณากดส่งมอบเมื่อรถเดินทางถึงคลังปลายทางจริงเท่านั้น
          </div>
        )}
        <div className="card">
          <RouteLine t={activeTransfer} />
          <div style={{ fontSize: 22, marginTop: 6 }}>
            เบิกมา <b>{activeTransfer.pickQty}</b> หน่วย
            {activeTransfer.basketTypeName ? ` (${activeTransfer.basketTypeName})` : ''}
          </div>
        </div>
        <div className="card">
          <div className="muted">1. คลังปลายทาง * (เลือกหรือเปลี่ยนจุดลงของ)</div>
          <select
            aria-label="เลือกคลังปลายทางที่จะส่งมอบ"
            value={effectiveDeliverToWhId}
            onChange={(e) => setToWhId(e.target.value)}
            style={{
              width: '100%',
              fontSize: 19,
              marginTop: 4,
              borderColor: effectiveDeliverToWhId ? undefined : '#f59e0b',
            }}
          >
            <option value="">— เลือกคลังปลายทาง —</option>
            {warehouses.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
                {w.id === activeTransfer.fromWarehouseId ? ' (ส่งกลับคลังเดิม)' : ''}
              </option>
            ))}
          </select>
        </div>
        <div className="card">
          <div style={{ textAlign: 'center', fontSize: 21, fontWeight: 800 }}>2. ระบุจำนวนที่ส่งมอบ</div>
          <Stepper value={qty} min={1} max={activeTransfer.pickQty} onChange={setQty} />
        </div>
        <div className="card">
          <div style={{ fontSize: 20, fontWeight: 800 }}>
            3. 📷 ถ่ายรูปวัสดุและสินค้าที่ส่งมอบ ({requirePhoto ? 'จำเป็นอย่างน้อย 1 รูป' : 'ไม่บังคับ'})
          </div>
          <PhotoCapture
            kind="deliver"
            photos={photos}
            onChange={setPhotos}
            onBusyChange={setPhotoBusy}
            onZoom={onZoom}
            onToast={onToast}
          />
        </div>
        <button
          type="button"
          className="btn green"
          disabled={
            busy ||
            photoBusy ||
            !effectiveDeliverToWhId ||
            qty < 1 ||
            (requirePhoto && photos.length === 0)
          }
          onClick={() => void submitDeliver()}
        >
          {photoBusy
            ? '⏳ กำลังอัปโหลดรูป...'
            : busy
              ? 'กำลังส่งมอบ...'
              : effectiveDeliverToWhId
                ? requirePhoto && photos.length === 0
                  ? '📷 กรุณาถ่ายรูปหลักฐานอย่างน้อย 1 รูป'
                  : '📨 ส่งมอบ แจ้งผู้จัดการ'
                : 'กรุณาเลือกคลังปลายทาง'}
        </button>
      </div>
    );
  }

  return (
    <div>
      <div className="hist-header-bar" style={{ marginBottom: 12 }}>
        <div className="hist-header-left">
          <PageBadgeIconSvg kind="driver" size={46} />
          <div>
            <h1 className="hist-title">งานขนส่ง</h1>
            <p className="hist-subtitle">เบิก ส่งมอบปลายทาง และตรวจสอบสถานะงาน</p>
          </div>
        </div>
      </div>

      {lostAlerts.length > 0 && (
        <button type="button" className="dash-alert dash-alert-red" onClick={() => setModal('lost')}>
          <span>⚠️ คลังนับวัสดุไม่ครบ {lostAlerts.length} งาน — กดเพื่อดูรายละเอียด</span>
          <span className="dash-alert-arrow">›</span>
        </button>
      )}

      <div className="grid staff-actions-grid">
        {lostAlerts.length > 0 && (
          <button
            type="button"
            className="action-card staff-action-wide staff-action-red"
            onClick={() => setModal('lost')}
          >
            <div className="action-card-icon staff-icon-box">
              <StaffWarnTriangleSvg size={28} />
            </div>
            <div className="action-card-body">
              <div className="action-card-title">
                <span>⚠️ วัสดุไม่ครบ</span>
                <span className="count-pill" style={{ color: '#b91c1c' }}>
                  {lostAlerts.length}
                </span>
              </div>
              <div className="action-card-sub">คลังตรวจนับได้น้อยกว่าที่ส่งมอบ กรุณาเปิดดูและรับทราบ</div>
            </div>
            <div className="action-chevron">›</div>
          </button>
        )}

        <button type="button" className="action-card staff-action-wide driver-card-blue" onClick={openNew}>
          <div className="action-card-icon staff-icon-box">
            <DriverActionIconSvg kind="pick" size={28} />
          </div>
          <div className="action-card-body">
            <div className="action-card-title">📥 เบิกวัสดุหมุนเวียน</div>
            <div className="action-card-sub">เลือกคลังต้นทาง รถ และถ่ายรูปรายการที่เบิก</div>
          </div>
          <div className="action-chevron">›</div>
        </button>

        <button
          type="button"
          className="action-card staff-action-wide driver-card-teal"
          onClick={() => setModal('way')}
        >
          <div className="action-card-icon staff-icon-box">
            <DriverActionIconSvg kind="deliver" size={28} />
          </div>
          <div className="action-card-body">
            <div className="action-card-title">
              <span>📤 ส่งวัสดุหมุนเวียน</span>
              {inTransit.length > 0 && (
                <span className="count-pill" style={{ color: '#0e7490' }}>
                  {inTransit.length}
                </span>
              )}
            </div>
            <div className="action-card-sub">ถึงปลายทางแล้ว ถ่ายรูปตอนส่งวัสดุ</div>
          </div>
          <div className="action-chevron">›</div>
        </button>

        <button
          type="button"
          className="action-card staff-action-wide driver-card-purple"
          onClick={() => setModal('wait2')}
        >
          <div className="action-card-icon staff-icon-box">
            <DriverActionIconSvg kind="wait" size={28} />
          </div>
          <div className="action-card-body">
            <div className="action-card-title">
              <span>⏳ รอคลังรับวัสดุหมุนเวียน</span>
              {waitingMgr.length > 0 && (
                <span className="count-pill" style={{ color: '#6d28d9' }}>
                  {waitingMgr.length}
                </span>
              )}
            </div>
            <div className="action-card-sub">ส่งมอบแล้ว รอเจ้าหน้าที่คลังหรือผู้จัดการยืนยันการรับเข้าคลัง</div>
          </div>
          <div className="action-chevron">›</div>
        </button>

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
            <div className="action-card-sub">เลือกคลัง รถ รายการวัสดุสิ้นเปลือง และจำนวนที่เบิก</div>
          </div>
          <div className="action-chevron">›</div>
        </button>
      </div>

      {modal === 'lost' && (
        <Modal
          title="⚠️ วัสดุไม่ครบ"
          color="linear-gradient(135deg, #ef4444, #b91c1c)"
          onClose={() => {
            if (!busy) setModal(null);
          }}
        >
          {lostAlerts.length === 0 ? (
            <div className="muted">ไม่มีแจ้งเตือน</div>
          ) : (
            lostAlerts.map((t) => (
              <div key={t.id} className="card" style={{ boxShadow: 'none', borderColor: '#dc2626' }}>
                <div className="row sp">
                  <b>{t.id}</b>
                  <StatusBadge status={t.status} />
                </div>
                <RouteLine t={t} />
                <div style={{ fontSize: 20, margin: '6px 0' }}>
                  รับตอนเบิก <b>{t.pickQty}</b> หน่วย · คลังนับได้ <b>{t.recvQty}</b> หน่วย
                  {t.basketTypeName ? ` (${t.basketTypeName})` : ''}
                </div>
                <div className="warn">
                  ⚠️ ไม่ครบ {t.pickQty - (t.recvQty ?? 0)} หน่วย{t.basketTypeName ? ` (${t.basketTypeName})` : ''}
                </div>
                <div className="muted" style={{ margin: '6px 0' }}>
                  ผู้รับ: {t.recvByName || '-'} · {t.receivedAt ? formatThaiTime(t.receivedAt) : ''}
                </div>
                {t.recvNote && (
                  <div className="muted" style={{ marginBottom: 8 }}>
                    📝 หมายเหตุ: {t.recvNote}
                  </div>
                )}
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => void handleAckLost(t.id)}
                >
                  {busy ? 'กำลังบันทึก...' : '✓ รับทราบ'}
                </button>
              </div>
            ))
          )}
        </Modal>
      )}

      {modal === 'way' && (
        <Modal
          title="📤 ส่งวัสดุหมุนเวียน"
          color="linear-gradient(135deg, #06b6d4, #0e7490)"
          onClose={() => setModal(null)}
        >
          {inTransit.length === 0 ? (
            <div className="muted">ไม่มีวัสดุที่ต้องส่ง</div>
          ) : (
            inTransit.map((t) => (
              <div key={t.id} className="card" style={{ boxShadow: 'none' }}>
                <div className="row sp">
                  <b>{t.id}</b>
                  <StatusBadge status={t.status} />
                </div>
                <RouteLine t={t} />
                <div style={{ fontSize: 22, margin: '6px 0' }}>
                  รับมา <b>{t.pickQty}</b> หน่วย{t.basketTypeName ? ` (${t.basketTypeName})` : ''}
                </div>
                <PhotosRow photos={t.pickPhotos} onZoom={onZoom} />
                <button type="button" className="btn green" onClick={() => openDeliverTrip(t)}>
                  📍 ส่งวัสดุ
                </button>
              </div>
            ))
          )}
        </Modal>
      )}

      {modal === 'wait2' && (
        <Modal
          title="⏳ รอคลังรับวัสดุหมุนเวียน"
          color="linear-gradient(135deg, #8b5cf6, #6d28d9)"
          onClose={() => setModal(null)}
        >
          {waitingMgr.length === 0 ? (
            <div className="muted">ไม่มีงานค้าง</div>
          ) : (
            waitingMgr.map((t) => (
              <div key={t.id} className="card" style={{ boxShadow: 'none' }}>
                <div className="row sp">
                  <b>{t.id}</b>
                  <StatusBadge status={t.status} />
                </div>
                <RouteLine t={t} />
                <div style={{ fontSize: 20 }}>
                  ส่งมอบ <b>{t.delivQty}</b> หน่วย{t.basketTypeName ? ` (${t.basketTypeName})` : ''}
                </div>
                <PhotosRow photos={t.deliverPhotos} onZoom={onZoom} />
              </div>
            ))
          )}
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
