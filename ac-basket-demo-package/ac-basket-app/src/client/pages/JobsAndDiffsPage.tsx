import { useEffect, useRef, useState } from 'react';
import {
  BUCKET_COLORS,
  resolveTypeBucketLabels,
  type BasketTypeDto,
  type SystemSettingsDto,
  type TransferDto,
  type TransferResolution,
  type UserPublic,
} from '@shared/types';
import { api } from '../lib/api';
import { OVERDUE_MS } from '../lib/notifications';
import { formatThaiTime } from '../lib/export';
import { Modal } from '../components/Modal';
import {
  BasketTypeBadge,
  PhotosRow,
  ReviewTransferBody,
  RouteLine,
  StatusBadge,
} from '../components/TransferViews';
import {
  DashDeliveryTruckSvg,
  HistoryHeroCratesSvg,
  MiniWarehouseBadgeSvg,
  PageBadgeIconSvg,
  StackedCratesSvg,
} from '../components/Illustrations';

export function DiffsPage({
  user,
  transfers,
  basketTypes = [],
  settings,
  initialDiffId,
  onClearInitialDiff,
  onBack,
  onRefresh,
  onZoom,
  onToast,
}: {
  user: UserPublic;
  transfers: TransferDto[];
  basketTypes?: BasketTypeDto[];
  settings?: SystemSettingsDto;
  initialDiffId: string | null;
  onClearInitialDiff: () => void;
  onBack?: () => void;
  onRefresh: () => Promise<void>;
  onZoom: (src: string) => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const scopedWh = user.role === 'manager' && user.warehouseId ? user.warehouseId : null;
  const list = transfers.filter((x) => x.status === 'diff' || x.status === 'resolved');
  const openCount = list.filter((x) => x.status === 'diff' && (!scopedWh || x.toWarehouseId === scopedWh)).length;
  const resolvedCount = list.filter((x) => x.status === 'resolved').length;
  const [viewId, setViewId] = useState<string | null>(initialDiffId);
  const [resolution, setResolution] = useState<TransferResolution>('found');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const [delTransfer, setDelTransfer] = useState<TransferDto | null>(null);
  const isAdmin = user.role === 'admin';

  useEffect(() => {
    if (initialDiffId) {
      setViewId(initialDiffId);
      setResolution('found');
      setNote('');
    }
  }, [initialDiffId]);

  const selected =
    viewId || initialDiffId ? list.find((x) => x.id === (viewId || initialDiffId)) || null : null;
  const selectedLabels = resolveTypeBucketLabels(
    selected ? basketTypes.find((b) => b.id === selected.basketTypeId) : null,
    settings?.bucketLabels,
  );

  const close = () => {
    setViewId(null);
    onClearInitialDiff();
  };

  const resolve = async (id: string) => {
    if (submittingRef.current || busy) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      await api.resolveTransfer(id, resolution, note.trim());
      onToast('บันทึกผลตรวจสอบแล้ว');
      setNote('');
      await onRefresh();
      close();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const confirmDeleteDiff = async (reason: string) => {
    if (!delTransfer || submittingRef.current || busy) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      await api.deleteTransfer(delTransfer.id, reason);
      onToast(`ลบงาน ${delTransfer.id} คืนยอดวัสดุ และบันทึก Audit Log แล้ว`);
      setDelTransfer(null);
      await onRefresh();
      close();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ลบงานไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="hist-page">
      {onBack && (
        <button type="button" className="back noprint" onClick={onBack}>
          ‹ กลับหน้าภาพรวม
        </button>
      )}
      <div className="hist-header-bar">
        <div className="hist-header-left">
          <PageBadgeIconSvg kind="diffs" size={46} />
          <div>
            <h1 className="hist-title">รายการวัสดุหาย</h1>
            <p className="hist-subtitle">ตรวจสอบรายการที่คลังนับได้น้อยกว่ายอดเบิก และบันทึกผลปิดเรื่อง</p>
          </div>
        </div>
        <div className="hist-header-right">
          <div className="page-summary-pills">
            <span className="page-pill warn">รอตรวจสอบ {openCount} รายการ</span>
            <span className="page-pill ok">ปิดเรื่องแล้ว {resolvedCount} รายการ</span>
          </div>
          <HistoryHeroCratesSvg />
        </div>
      </div>

      <div className="card hist-table-card">
        <div className="hist-info-strip">
          <span className="hist-info-badge" aria-hidden="true">
            i
          </span>
          <span>แตะรหัสงานเพื่อดูหลักฐานภาพถ่าย เปรียบเทียบยอด และบันทึกผลการตรวจสอบ</span>
        </div>

        {list.length === 0 ? (
          <div className="empty-modern-box">
            <StackedCratesSvg color="both" badge="check" size={96} />
            <div className="empty-modern-title">✓ ไม่มีรายการวัสดุหายในระบบ</div>
            <div className="muted">ยอดรับ-ส่งวัสดุทุกคลังตรงครบสมบูรณ์</div>
          </div>
        ) : (
          <div className="scroll hist-table-wrap">
            <table className="hist-table">
              <thead>
                <tr>
                  <th>🔖 งาน</th>
                  <th>📍 เส้นทาง</th>
                  <th>🚚 ขนส่ง</th>
                  <th style={{ textAlign: 'center' }}>เบิกต้นทาง</th>
                  <th style={{ textAlign: 'center' }}>รับจริง</th>
                  <th style={{ textAlign: 'center' }}>วัสดุหาย</th>
                  <th>สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {list.map((x) => {
                  const isOpen = x.status === 'diff';
                  return (
                    <tr
                      key={x.id}
                      style={{ background: isOpen ? '#fff5f5' : '#f7f4ff', cursor: 'pointer' }}
                      onClick={() => {
                        setResolution('found');
                        setNote('');
                        setViewId(x.id);
                      }}
                    >
                      <td style={{ borderLeft: `5px solid ${isOpen ? '#ef4444' : '#7c3aed'}` }}>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setResolution('found');
                            setNote('');
                            setViewId(x.id);
                          }}
                          className="hist-link-btn"
                        >
                          {x.id}
                        </button>
                      </td>
                      <td>
                        <span className="hist-wh-cell">
                          <MiniWarehouseBadgeSvg size={15} />
                          <span>
                            {x.fromWarehouseName} ➜ {x.toWarehouseName || '-'}
                          </span>
                          <BasketTypeBadge name={x.basketTypeName} color={x.basketTypeColor} />
                        </span>
                      </td>
                      <td>
                        <span className="hist-actor-cell">
                          <span className="hist-actor-icon">👤</span>
                          <span>{x.driverName}</span>
                        </span>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span className="hist-qty-pill">
                          <b>{x.pickQty}</b>
                        </span>
                        {x.delivQty !== null && x.delivQty !== x.pickQty && (
                          <div className="muted" style={{ fontSize: 11 }}>
                            แจ้งส่ง {x.delivQty}
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span className="hist-qty-pill">
                          <b>{x.recvQty ?? '-'}</b>
                        </span>
                      </td>
                      <td style={{ textAlign: 'center' }}>
                        <span className="hist-qty-pill danger">
                          <b>{x.pickQty - (x.recvQty ?? 0)}</b>
                        </span>
                      </td>
                      <td>
                        <StatusBadge status={x.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selected && (
        <Modal
          title={`⚠️ ตรวจสอบวัสดุหาย ${selected.id}`}
          color="linear-gradient(135deg, #ef4444, #b91c1c)"
          closeOnBackdrop={false}
          onClose={() => !busy && close()}
        >
          <div className="row sp">
            <b>{selected.id}</b>
            <StatusBadge status={selected.status} />
          </div>
          <RouteLine t={selected} />
          <div className="review-kpi-row" style={{ gridTemplateColumns: 'repeat(3, 1fr)', margin: '8px 0' }}>
            <div className="review-kpi" style={{ borderLeftColor: '#1d4ed8', background: '#eff6ff' }}>
              <span className="review-kpi-lbl">เบิกต้นทาง</span>
              <b style={{ color: '#1d4ed8' }}>{selected.pickQty}</b>
              {selected.delivQty !== null && selected.delivQty !== selected.pickQty && (
                <div className="muted" style={{ fontSize: 11 }}>
                  แจ้งส่ง {selected.delivQty}
                </div>
              )}
            </div>
            <div className="review-kpi" style={{ borderLeftColor: '#16a34a', background: '#f0fdf4' }}>
              <span className="review-kpi-lbl">รับจริง</span>
              <b style={{ color: '#16a34a' }}>{selected.recvQty ?? 0}</b>
            </div>
            <div
              className="review-kpi"
              style={{ borderLeftColor: BUCKET_COLORS.damaged, background: '#fef2f2' }}
            >
              <span className="review-kpi-lbl">วัสดุหาย</span>
              <b style={{ color: BUCKET_COLORS.damaged }}>{selected.pickQty - (selected.recvQty ?? 0)}</b>
            </div>
          </div>
          <div className="muted" style={{ fontSize: 13 }}>
            ขนส่ง: {selected.driverName} · ผู้รับ: {selected.recvByName || '-'} ·{' '}
            {selected.receivedAt ? formatThaiTime(selected.receivedAt) : ''}
          </div>
          {selected.recvNote && (
            <div className="warn" style={{ margin: '8px 0', textAlign: 'left', fontSize: 14, padding: '8px 12px' }}>
              📝 หมายเหตุจากผู้รับ: {selected.recvNote}
            </div>
          )}
          <div className="review-photos-grid" style={{ marginTop: 8 }}>
            <div className="review-photo-col">
              <div className="review-photo-lbl">📷 รูปตอนเบิก</div>
              <PhotosRow photos={selected.pickPhotos} onZoom={onZoom} />
            </div>
            <div className="review-photo-col">
              <div className="review-photo-lbl">📷 รูปตอนส่งมอบ</div>
              <PhotosRow photos={selected.deliverPhotos} onZoom={onZoom} />
            </div>
          </div>
          {selected.receivePhotos.length > 0 && (
            <div className="review-photo-col" style={{ marginTop: 8 }}>
              <div className="review-photo-lbl">📷 รูปตอนตรวจรับ</div>
              <PhotosRow photos={selected.receivePhotos} onZoom={onZoom} />
            </div>
          )}

          {selected.status === 'diff' ? (
            !scopedWh || selected.toWarehouseId === scopedWh ? (
              <div className="form" style={{ marginTop: 12 }}>
                <div>
                  <label>ผลการตรวจสอบ</label>
                  <select
                    value={resolution}
                    onChange={(e) => setResolution(e.target.value as TransferResolution)}
                  >
                    <option value="found">พบวัสดุ — นำเข้าคลังปลายทาง ({selectedLabels.inUse})</option>
                    <option value="damaged">พบสภาพเสียหาย — บันทึกสถานะ ({selectedLabels.damaged})</option>
                    <option value="lost">สูญหาย — ตัดยอดออกจากระบบ</option>
                  </select>
                </div>
                <div>
                  <label>หมายเหตุ</label>
                  <input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="เช่น ตรวจสอบกับขนส่งแล้ว"
                  />
                </div>
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  onClick={() => void resolve(selected.id)}
                >
                  {busy ? 'กำลังบันทึก...' : '✓ บันทึกผล'}
                </button>
              </div>
            ) : (
              <div
                className="warn"
                style={{ marginTop: 12, textAlign: 'left', fontSize: 14, padding: '10px 14px' }}
              >
                ⏳ รายการนี้อยู่ระหว่างรอผู้จัดการคลังปลายทาง ({selected.toWarehouseName || '-'})
                หรือส่วนกลางตรวจสอบปิดเรื่อง
              </div>
            )
          ) : (
            <div className="ok" style={{ marginTop: 10 }}>
              ผล:{' '}
              {selected.resolution === 'found'
                ? `พบวัสดุ เข้าคลังปลายทาง (${selectedLabels.inUse})`
                : selected.resolution === 'damaged'
                  ? selectedLabels.damaged
                  : 'สูญหาย ตัดออกจากระบบ'}
              {selected.resolutionNote ? ` (${selected.resolutionNote})` : ''} · {selected.resolvedByName}
            </div>
          )}
          {isAdmin && (
            <div style={{ marginTop: 12, borderTop: '1px solid var(--line)', paddingTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn red sm"
                disabled={busy}
                onClick={() => setDelTransfer(selected)}
              >
                🗑️ ลบงานนี้ถาวร (เฉพาะ Admin)
              </button>
            </div>
          )}
        </Modal>
      )}
      {delTransfer && (
        <DeleteTransferModal
          transfer={delTransfer}
          busy={busy}
          onClose={() => !busy && setDelTransfer(null)}
          onConfirm={(reason) => void confirmDeleteDiff(reason)}
        />
      )}
    </div>
  );
}

function DeleteTransferModal({
  transfer,
  busy,
  onClose,
  onConfirm,
}: {
  transfer: TransferDto;
  busy: boolean;
  onClose: () => void;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = useState('');
  return (
    <Modal
      title={`🗑️ ลบงานขนส่งถาวร ${transfer.id}`}
      color="linear-gradient(135deg, #b91c1c, #7f1d1d)"
      closeOnBackdrop={false}
      onClose={onClose}
    >
      <div className="card" style={{ boxShadow: 'none', background: '#f8fafc', marginBottom: 12 }}>
        <RouteLine t={transfer} />
        <div className="row" style={{ gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
          <StatusBadge status={transfer.status} />
          <span style={{ fontSize: 15 }}>
            เบิก <b>{transfer.pickQty}</b>
            {transfer.recvQty !== null ? ` · รับจริง ${transfer.recvQty}` : ''}
          </span>
        </div>
      </div>
      <div className="warn" style={{ marginBottom: 12, textAlign: 'left', fontSize: 14, padding: '10px 12px' }}>
        ⚠️ การลบถาวรจะลบงานนี้ ประวัติการเคลื่อนไหว และรูปภาพที่แนบทั้งหมด พร้อมคืนยอดสต๊อกต้นทาง/หักคืนปลายทางโดยอัตโนมัติ (ถ้าสต็อกปลายทางถูกเบิกใช้ไปแล้วระบบจะไม่อนุญาตให้ลบ) และบันทึกไว้ใน Audit Log
      </div>
      <div className="form" style={{ gridTemplateColumns: '1fr', gap: 12 }}>
        <div>
          <label>เหตุผลในการลบ (จำเป็น) *</label>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="เช่น สร้างรายการซ้ำ / บันทึกตัวเลขคลาดเคลื่อนหลังตรวจรับ"
          />
        </div>
        <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
          <button
            type="button"
            className="btn red sm"
            disabled={busy || !reason.trim()}
            onClick={() => onConfirm(reason.trim())}
          >
            {busy ? 'กำลังลบ...' : '✓ ยืนยันลบถาวร'}
          </button>
          <button type="button" className="btn sec sm" disabled={busy} onClick={onClose}>
            ปิด
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function JobsPage({
  user,
  transfers,
  basketTypes = [],
  settings,
  onBack,
  onRefresh,
  onZoom,
  onToast,
}: {
  user: UserPublic;
  transfers: TransferDto[];
  basketTypes?: BasketTypeDto[];
  settings: SystemSettingsDto;
  onBack?: () => void;
  onRefresh: () => Promise<void>;
  onZoom: (src: string) => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [sub, setSub] = useState<'pend' | 'way' | 'all'>('pend');
  const [btFilter, setBtFilter] = useState<string>('all');
  const [reviewId, setReviewId] = useState<string | null>(null);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [cancelId, setCancelId] = useState<string | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelBusy, setCancelBusy] = useState(false);
  const [drivers, setDrivers] = useState<{ id: string; name: string; username: string }[]>([]);
  const [reassignId, setReassignId] = useState<string | null>(null);
  const [newDriverId, setNewDriverId] = useState('');
  const [reassignNote, setReassignNote] = useState('');
  const [reassignBusy, setReassignBusy] = useState(false);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const actionSubmittingRef = useRef(false);

  const isAdmin = user.role === 'admin';
  const scopedWh = user.role === 'manager' && user.warehouseId ? user.warehouseId : null;

  useEffect(() => {
    if (!isAdmin) return;
    let active = true;
    api
      .getTransferDrivers()
      .then((res) => {
        if (active) setDrivers(res.drivers || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isAdmin]);

  const filtered = btFilter === 'all' ? transfers : transfers.filter((x) => x.basketTypeId === btFilter);
  const pend = filtered.filter((x) => x.status === 'mgr' && (!scopedWh || x.toWarehouseId === scopedWh));
  const way = filtered.filter(
    (x) =>
      (x.status === 'transit' &&
        (!scopedWh || x.fromWarehouseId === scopedWh || x.toWarehouseId === scopedWh || !x.toWarehouseId)) ||
      (scopedWh !== null && x.status === 'mgr' && x.fromWarehouseId === scopedWh && x.toWarehouseId !== scopedWh),
  );
  const reviewTarget = reviewId ? transfers.find((x) => x.id === reviewId && x.status === 'mgr') || null : null;
  const cancelTarget =
    isAdmin && cancelId
      ? transfers.find((x) => x.id === cancelId && (x.status === 'transit' || x.status === 'mgr')) || null
      : null;
  const reassignTarget =
    isAdmin && reassignId
      ? transfers.find((x) => x.id === reassignId && x.status === 'transit') || null
      : null;
  const deleteTarget = isAdmin && deleteId ? transfers.find((x) => x.id === deleteId) || null : null;
  const canReassign = (t: TransferDto) => isAdmin && t.status === 'transit';
  const cancelLabels = resolveTypeBucketLabels(
    cancelTarget ? basketTypes.find((b) => b.id === cancelTarget.basketTypeId) : null,
    settings.bucketLabels,
  );

  const openCancel = (id: string) => {
    setCancelReason('');
    setCancelId(id);
  };

  const openReassign = (t: TransferDto) => {
    setNewDriverId('');
    setReassignNote('');
    setReassignId(t.id);
    if (isAdmin) {
      api
        .getTransferDrivers()
        .then((res) => setDrivers(res.drivers))
        .catch(() => {});
    }
  };

  const confirmReassign = async () => {
    if (!reassignTarget || !newDriverId || actionSubmittingRef.current || reassignBusy) return;
    if (!reassignNote.trim()) {
      onToast('กรุณาระบุเหตุผลในการเปลี่ยนพนักงานขนส่ง', true);
      return;
    }
    actionSubmittingRef.current = true;
    setReassignBusy(true);
    try {
      const res = await api.reassignTransfer(reassignTarget.id, {
        driverId: newDriverId,
        note: reassignNote.trim(),
      });
      onToast(`โอนงาน ${reassignTarget.id} ให้ ${res.transfer.driverName} เรียบร้อยแล้ว`);
      await onRefresh();
      setReassignId(null);
      setReassignNote('');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เปลี่ยนพนักงานขนส่งไม่สำเร็จ', true);
    } finally {
      actionSubmittingRef.current = false;
      setReassignBusy(false);
    }
  };

  const confirmCancel = async () => {
    if (!cancelTarget || actionSubmittingRef.current || cancelBusy) return;
    if (!cancelReason.trim()) {
      onToast('กรุณาระบุเหตุผลในการยกเลิก/ตีกลับงาน', true);
      return;
    }
    actionSubmittingRef.current = true;
    setCancelBusy(true);
    try {
      await api.cancelTransfer(cancelTarget.id, cancelReason.trim(), `cancel-${cancelTarget.id}`);
      onToast(`ยกเลิกงาน ${cancelTarget.id} และคืน ${cancelTarget.pickQty} หน่วยกลับ ${cancelTarget.fromWarehouseName} แล้ว`);
      await onRefresh();
      setCancelId(null);
      setCancelReason('');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ยกเลิกงานไม่สำเร็จ', true);
    } finally {
      actionSubmittingRef.current = false;
      setCancelBusy(false);
    }
  };

  const confirmDelete = async (reason: string) => {
    if (!deleteTarget || actionSubmittingRef.current || deleteBusy) return;
    actionSubmittingRef.current = true;
    setDeleteBusy(true);
    try {
      await api.deleteTransfer(deleteTarget.id, reason);
      onToast(`ลบงาน ${deleteTarget.id} และคืนยอดวัสดุ (Zero-Sum) พร้อมบันทึก Audit Log แล้ว`);
      setDeleteId(null);
      await onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ลบงานไม่สำเร็จ', true);
    } finally {
      actionSubmittingRef.current = false;
      setDeleteBusy(false);
    }
  };

  return (
    <div className="hist-page">
      {onBack && (
        <button type="button" className="back noprint" onClick={onBack}>
          ‹ กลับหน้าภาพรวม
        </button>
      )}
      <div className="hist-header-bar">
        <div className="hist-header-left">
          <PageBadgeIconSvg kind="jobs" size={46} />
          <div>
            <h1 className="hist-title">งานขนส่ง</h1>
            <p className="hist-subtitle">ติดตามการเบิก-ส่งมอบวัสดุระหว่างคลัง และกดตรวจรับงานที่ถึงปลายทาง</p>
          </div>
        </div>
        <div className="hist-header-right">
          <div className="jobs-header-art">
            <DashDeliveryTruckSvg />
          </div>
        </div>
      </div>

      <div className="hist-filter-bar">
        <div className="hist-tabs-group">
          {(
            [
              ['pend', '📥 รอตรวจรับ', pend.length, '#7c3aed'],
              ['way', '⇄ โอนย้ายวัสดุ', way.length, '#0891b2'],
              ['all', '📋 ทั้งหมด', filtered.length, '#2563eb'],
            ] as const
          ).map(([k, lbl, cnt, color]) => (
            <button
              type="button"
              key={k}
              className={`hist-tab-pill${sub === k ? ' active' : ''}`}
              onClick={() => setSub(k)}
            >
              <span>{lbl}</span>
              {cnt > 0 && (
                <span
                  className="badge"
                  style={{
                    background: sub === k ? 'rgba(255,255,255,0.28)' : color,
                    boxShadow: 'none',
                  }}
                >
                  {cnt}
                </span>
              )}
            </button>
          ))}
        </div>

        {basketTypes.length > 1 && (
          <div className="hist-date-group">
            <label className="hist-date-label">
              <span>🧺 ประเภทวัสดุ</span>
              <select
                aria-label="กรองประเภทในงานขนส่ง"
                value={btFilter}
                onChange={(e) => setBtFilter(e.target.value)}
                style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
              >
                <option value="all">ทุกประเภท</option>
                {basketTypes.map((bt) => (
                  <option key={bt.id} value={bt.id}>
                    {bt.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
      </div>

      {sub === 'pend' &&
        (pend.length === 0 ? (
          <div className="card hist-table-card empty-modern-box">
            <StackedCratesSvg color="green" badge="check" size={92} />
            <div className="empty-modern-title">✓ ไม่มีงานรอตรวจรับ</div>
            <div className="muted">เมื่อขนส่งแจ้งส่งมอบวัสดุถึงคลัง รายการจะแสดงที่นี่ทันที</div>
          </div>
        ) : (
          <div className="grid" style={{ gap: 12 }}>
            {pend.map((x) => (
              <div key={x.id} className="card job-card job-card-purple">
                <div className="row sp">
                  <div className="row" style={{ gap: 8 }}>
                    <b className="job-id-chip">{x.id}</b>
                    <StatusBadge status={x.status} />
                  </div>
                  <div className="row" style={{ gap: 8 }}>
                    {isAdmin && (
                      <button
                        type="button"
                        className="dash-pill-btn white"
                        style={{ color: '#b91c1c', borderColor: '#fecaca' }}
                        onClick={() => openCancel(x.id)}
                      >
                        ↩ ยกเลิก
                      </button>
                    )}
                    {isAdmin && (
                      <button
                        type="button"
                        className="dash-pill-btn white"
                        style={{ color: '#991b1b', borderColor: '#fca5a5', background: '#fef2f2' }}
                        onClick={() => setDeleteId(x.id)}
                      >
                        🗑️ ลบ
                      </button>
                    )}
                    <button
                      type="button"
                      className="dash-pill-btn primary"
                      style={{ background: 'linear-gradient(135deg, #8b5cf6, #6d28d9)' }}
                      onClick={() => setReviewId(x.id)}
                    >
                      ✓ ตรวจรับ ›
                    </button>
                  </div>
                </div>
                <div style={{ marginTop: 8 }}>
                  <RouteLine t={x} />
                </div>
                <div className="job-meta-pills">
                  <span className="hist-qty-pill">
                    เบิก <b>{x.pickQty}</b>
                  </span>
                  {x.delivQty !== null && (
                    <span className="hist-qty-pill" style={{ background: '#f5f3ff', borderColor: '#c4b5fd' }}>
                      ส่งมอบ <b style={{ color: '#6d28d9' }}>{x.delivQty}</b>
                    </span>
                  )}
                  <span className="muted">👤 ขนส่ง: {x.driverName}</span>
                </div>
              </div>
            ))}
          </div>
        ))}

      {sub === 'way' &&
        (way.length === 0 ? (
          <div className="card hist-table-card empty-modern-box">
            <DashDeliveryTruckSvg />
            <div className="empty-modern-title">ไม่มีงานโอนย้ายที่กำลังดำเนินการ</div>
            <div className="muted">ยังไม่มีวัสดุที่อยู่ระหว่างการขนส่งในขณะนี้</div>
          </div>
        ) : (
          <div className="grid" style={{ gap: 12 }}>
            {way.map((x) => {
              const isOverdue = x.status === 'transit' && Date.now() - x.createdAt >= OVERDUE_MS;
              return (
                <div key={x.id} className="card job-card job-card-teal">
                  <div className="row sp">
                    <div className="row" style={{ gap: 8 }}>
                      <b className="job-id-chip">{x.id}</b>
                      <StatusBadge status={x.status} />
                      {isOverdue && (
                        <span className="st" style={{ background: '#fee2e2', color: '#b91c1c' }}>
                          ⏰ ค้างเกิน 24 ชม.
                        </span>
                      )}
                    </div>
                    <div className="row" style={{ gap: 8 }}>
                      <span className="muted">{formatThaiTime(x.createdAt)}</span>
                      {canReassign(x) && (
                        <button
                          type="button"
                          className="dash-pill-btn soft"
                          onClick={() => openReassign(x)}
                        >
                          🔄 โอนงานขนส่ง
                        </button>
                      )}
                      {isAdmin && x.status === 'transit' && (
                        <button
                          type="button"
                          className="dash-pill-btn white"
                          style={{ color: '#b91c1c', borderColor: '#fecaca' }}
                          onClick={() => openCancel(x.id)}
                        >
                          ↩ ตีกลับ / ยกเลิก
                        </button>
                      )}
                      {isAdmin && (
                        <button
                          type="button"
                          className="dash-pill-btn white"
                          style={{ color: '#991b1b', borderColor: '#fca5a5', background: '#fef2f2' }}
                          onClick={() => setDeleteId(x.id)}
                        >
                          🗑️ ลบ
                        </button>
                      )}
                    </div>
                  </div>
                  <div style={{ marginTop: 8 }}>
                    <RouteLine t={x} />
                  </div>
                  <div className="job-meta-pills">
                    <span className="hist-qty-pill">
                      เบิก <b>{x.pickQty}</b>
                    </span>
                    <span className="muted">👤 ขนส่ง: {x.driverName}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ))}

      {sub === 'all' && (
        <div className="card hist-table-card">
          <div className="hist-info-strip">
            <span className="hist-info-badge" aria-hidden="true">
              i
            </span>
            <span>รายการงานขนส่งวัสดุทั้งหมด ({filtered.length} งาน)</span>
          </div>
          <div className="scroll hist-table-wrap">
            <table className="hist-table">
              <thead>
                <tr>
                  <th>🔖 งาน</th>
                  <th>📍 เส้นทาง</th>
                  <th>🚚 รถ</th>
                  <th style={{ textAlign: 'center' }}>เบิก</th>
                  <th style={{ textAlign: 'center' }}>ส่งมอบ</th>
                  <th style={{ textAlign: 'center' }}>รับจริง</th>
                  <th>สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {filtered.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: '24px 12px' }}>
                      ยังไม่มีประวัติงานขนส่ง
                    </td>
                  </tr>
                ) : (
                  filtered.map((x) => {
                    const stripe =
                      x.status === 'diff'
                        ? '#ef4444'
                        : x.status === 'mgr'
                          ? '#7c3aed'
                          : x.status === 'transit'
                            ? '#0891b2'
                            : x.status === 'cancelled'
                              ? '#94a3b8'
                              : '#16a34a';
                    const canCancel = isAdmin && (x.status === 'transit' || x.status === 'mgr');
                    return (
                      <tr key={x.id}>
                        <td style={{ borderLeft: `5px solid ${stripe}`, fontWeight: 800, color: '#1e3a8a' }}>
                          {x.id}
                        </td>
                        <td>
                          <span className="hist-wh-cell">
                            <MiniWarehouseBadgeSvg size={15} />
                            <span>
                              {x.fromWarehouseName} ➜ {x.toWarehouseName || '-'}
                            </span>
                            <BasketTypeBadge name={x.basketTypeName} color={x.basketTypeColor} />
                          </span>
                        </td>
                        <td>{x.vehicleLabel}</td>
                        <td style={{ textAlign: 'center' }}>
                          <span className="hist-qty-pill">
                            <b>{x.pickQty}</b>
                          </span>
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {x.delivQty !== null ? (
                            <span className="hist-qty-pill">
                              <b>{x.delivQty}</b>
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          {x.recvQty !== null ? (
                            <span className="hist-qty-pill">
                              <b>{x.recvQty}</b>
                            </span>
                          ) : (
                            <span className="muted">—</span>
                          )}
                        </td>
                        <td>
                          <div className="row" style={{ gap: 6 }}>
                            <StatusBadge status={x.status} />
                            {x.status === 'transit' && Date.now() - x.createdAt >= OVERDUE_MS && (
                              <span className="st" style={{ background: '#fee2e2', color: '#b91c1c' }}>
                                ⏰ &gt;24 ชม.
                              </span>
                            )}
                            {canReassign(x) && (
                              <button
                                type="button"
                                className="hist-clear-btn"
                                style={{ color: '#1d4ed8', borderColor: '#bfdbfe', background: '#eff6ff' }}
                                onClick={() => openReassign(x)}
                              >
                                🔄 โอนงานขนส่ง
                              </button>
                            )}
                            {canCancel && (
                              <button
                                type="button"
                                className="hist-clear-btn"
                                style={{ color: '#b91c1c', borderColor: '#fecaca', background: '#fff5f5' }}
                                onClick={() => openCancel(x.id)}
                              >
                                ↩ ยกเลิก
                              </button>
                            )}
                            {isAdmin && (
                              <button
                                type="button"
                                className="hist-clear-btn"
                                style={{ color: '#991b1b', borderColor: '#fca5a5', background: '#fef2f2' }}
                                onClick={() => setDeleteId(x.id)}
                              >
                                🗑️ ลบ
                              </button>
                            )}
                          </div>
                          {x.status === 'cancelled' && x.cancelReason && (
                            <div className="muted" style={{ fontSize: 12, marginTop: 3 }}>
                              เหตุผล: {x.cancelReason} {x.cancelledByName ? `(${x.cancelledByName})` : ''}
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {reviewTarget && (
        <Modal
          title="📥 ตรวจรับวัสดุ"
          color="linear-gradient(135deg, #8b5cf6, #6d28d9)"
          closeOnBackdrop={false}
          onClose={() => !reviewBusy && setReviewId(null)}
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
              void onRefresh();
            }}
          />
        </Modal>
      )}

      {cancelTarget && (
        <Modal
          title={`↩ ตีกลับ / ยกเลิกงาน ${cancelTarget.id}`}
          color="linear-gradient(135deg, #475569, #1e293b)"
          closeOnBackdrop={false}
          onClose={() => !cancelBusy && setCancelId(null)}
        >
          <div className="card" style={{ boxShadow: 'none', background: '#f8fafc', marginBottom: 12 }}>
            <RouteLine t={cancelTarget} />
            <div style={{ marginTop: 8, fontSize: 16 }}>
              พนักงานขนส่ง: <b>{cancelTarget.driverName}</b> · เบิกออก <b>{cancelTarget.pickQty}</b>
            </div>
          </div>

          <div className="ok" style={{ marginBottom: 12, textAlign: 'left', fontSize: 15 }}>
            ↩ ระบบจะเปลี่ยนสถานะเป็น <b>ยกเลิก / ตีกลับแล้ว</b> (ยังคงประวัติไว้ในระบบ) และคืน{' '}
            <b>{cancelTarget.pickQty}</b> กลับเข้าช่อง <b>{cancelLabels.inUse}</b> ของ{' '}
            <b>{cancelTarget.fromWarehouseName}</b> ทันที
          </div>

          <div className="form" style={{ gridTemplateColumns: '1fr', gap: 12 }}>
            <div>
              <label>เหตุผลในการตีกลับ / ยกเลิกงาน (จำเป็น)</label>
              <input
                value={cancelReason}
                onChange={(e) => setCancelReason(e.target.value)}
                placeholder="เช่น บันทึกจำนวนเบิกคลาดเคลื่อน / ไม่ได้จัดส่งจริง"
              />
            </div>
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn red sm"
                disabled={cancelBusy || !cancelReason.trim()}
                onClick={() => void confirmCancel()}
              >
                {cancelBusy ? 'กำลังบันทึก...' : `✓ ยืนยันยกเลิก & คืน ${cancelTarget.pickQty}`}
              </button>
              <button
                type="button"
                className="btn sec sm"
                disabled={cancelBusy}
                onClick={() => setCancelId(null)}
              >
                ปิด
              </button>
            </div>
          </div>
        </Modal>
      )}

      {reassignTarget && (
        <Modal
          title={`🔄 โอนงานขนส่ง ${reassignTarget.id}`}
          color="linear-gradient(135deg, #2563eb, #1e3a8a)"
          closeOnBackdrop={false}
          onClose={() => !reassignBusy && setReassignId(null)}
        >
          <div className="card" style={{ boxShadow: 'none', background: '#f8fafc', marginBottom: 12 }}>
            <RouteLine t={reassignTarget} />
            <div style={{ marginTop: 8, fontSize: 15 }}>
              พนักงานขนส่งเดิม: <b>{reassignTarget.driverName}</b> · จำนวน <b>{reassignTarget.pickQty}</b>
            </div>
          </div>

          <div className="form" style={{ gridTemplateColumns: '1fr', gap: 12 }}>
            <div>
              <label>เลือกพนักงานขนส่งท่านใหม่ *</label>
              <select
                aria-label="พนักงานขนส่งท่านใหม่"
                value={newDriverId}
                onChange={(e) => setNewDriverId(e.target.value)}
              >
                <option value="">— เลือกพนักงานขนส่ง —</option>
                {drivers
                  .filter((d) => d.id !== reassignTarget.driverId)
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} (@{d.username})
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <label>เหตุผลในการเปลี่ยนพนักงานขนส่ง (จำเป็น) *</label>
              <input
                value={reassignNote}
                onChange={(e) => setReassignNote(e.target.value)}
                placeholder="เช่น รถขนส่งขัดข้องระหว่างทาง / อุปกรณ์สื่อสารชำรุด"
              />
            </div>
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn sm"
                disabled={reassignBusy || !newDriverId || !reassignNote.trim()}
                onClick={() => void confirmReassign()}
              >
                {reassignBusy ? 'กำลังบันทึก...' : '✓ ยืนยันการโอนงานให้พนักงานขนส่งท่านใหม่'}
              </button>
              <button
                type="button"
                className="btn sec sm"
                disabled={reassignBusy}
                onClick={() => setReassignId(null)}
              >
                ปิด
              </button>
            </div>
          </div>
        </Modal>
      )}
      {deleteTarget && (
        <DeleteTransferModal
          transfer={deleteTarget}
          busy={deleteBusy}
          onClose={() => !deleteBusy && setDeleteId(null)}
          onConfirm={(reason) => void confirmDelete(reason)}
        />
      )}
    </div>
  );
}
