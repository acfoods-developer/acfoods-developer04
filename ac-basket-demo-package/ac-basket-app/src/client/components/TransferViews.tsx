import { useEffect, useRef, useState } from 'react';
import {
  TRANSFER_STATUS_LABELS,
  type MovementDto,
  type PhotoRefDto,
  type TransferDto,
  type TransferStatus,
} from '@shared/types';
import { ApiError, api } from '../lib/api';
import { formatThaiTime } from '../lib/export';
import { blockNonDigitKey, sanitizeIntDraft } from '../lib/warehouseTheme';
import { PhotoCapture, type CapturedPhoto } from './PhotoCapture';
import { MiniPhotoPlaceholderSvg, MiniWarehouseBadgeSvg } from './Illustrations';

const MOVEMENT_ROW_THEME: Record<string, { rowBg: string; stripe: string; pillBg: string; icon: string }> = {
  'เบิกออก': { rowBg: '#f5f9ff', stripe: '#2563eb', pillBg: '#1d4ed8', icon: '📤' },
  'แจ้งส่งมอบ': { rowBg: '#f2fcfd', stripe: '#0891b2', pillBg: '#0e7490', icon: '🚚' },
  'รับเข้า': { rowBg: '#f2fdf5', stripe: '#16a34a', pillBg: '#15803d', icon: '📥' },
  'วัสดุหาย': { rowBg: '#fef5f5', stripe: '#ef4444', pillBg: '#dc2626', icon: '⚠️' },
  'ปิดเรื่องวัสดุหาย': { rowBg: '#f7f4ff', stripe: '#7c3aed', pillBg: '#6d28d9', icon: '✓' },
  'ยกเลิกงาน': { rowBg: '#f8fafc', stripe: '#64748b', pillBg: '#475569', icon: '↩' },
  'ปรับยอด': { rowBg: '#fffcf2', stripe: '#d97706', pillBg: '#b45309', icon: '✎' },
  'ย้ายสถานะ': { rowBg: '#fffbf0', stripe: '#f59e0b', pillBg: '#a16207', icon: '⇄' },
  'แจ้งชำรุด': { rowBg: '#fff5f5', stripe: '#f43f5e', pillBg: '#be123c', icon: '🔧' },
  'แจ้งขนส่ง': { rowBg: '#fef5f5', stripe: '#ef4444', pillBg: '#b91c1c', icon: '🔔' },
};

const PHOTO_FALLBACK_DATA_URL =
  'data:image/svg+xml,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120"><rect width="120" height="120" fill="#f1f5f9"/><text x="60" y="46" font-size="26" text-anchor="middle" dominant-baseline="central">📷</text><text x="60" y="82" font-size="15" text-anchor="middle" dominant-baseline="central" fill="#64748b" font-family="sans-serif">ไม่พร้อม</text></svg>',
  );

export function SafePhotoImg({
  src,
  alt,
  onZoom,
}: {
  src: string;
  alt: string;
  onZoom?: (src: string) => void;
}) {
  const [errored, setErrored] = useState(false);
  const failedOnceRef = useRef(false);
  return (
    <img
      src={errored ? PHOTO_FALLBACK_DATA_URL : src}
      alt={errored ? '📷 ไม่พร้อม' : alt}
      onError={() => {
        if (!failedOnceRef.current) {
          failedOnceRef.current = true;
          setErrored(true);
        }
      }}
      onClick={errored || !onZoom ? undefined : () => onZoom(src)}
      style={errored ? { cursor: 'default' } : undefined}
    />
  );
}

export function StatusBadge({ status }: { status: TransferStatus }) {
  return <span className={`st s-${status}`}>{TRANSFER_STATUS_LABELS[status]}</span>;
}

export function BasketTypeBadge({ name, color }: { name?: string; color?: string }) {
  if (!name) return null;
  const c = color || '#1d4ed8';
  return (
    <span
      className="btype-chip"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 5,
        padding: '2px 9px',
        borderRadius: 99,
        fontSize: 12,
        fontWeight: 700,
        background: `${c}16`,
        color: c,
        border: `1px solid ${c}44`,
        whiteSpace: 'nowrap',
      }}
    >
      <span style={{ width: 7, height: 7, borderRadius: 99, background: c, display: 'inline-block' }} />
      <span>{name}</span>
    </span>
  );
}

export function RouteLine({ t }: { t: TransferDto }) {
  return (
    <div>
      <div className="route">
        <span>{t.fromWarehouseName}</span>
        <i>➜</i>
        {t.toWarehouseName ? <span>{t.toWarehouseName}</span> : <span className="muted">(ยังไม่ระบุปลายทาง)</span>}
      </div>
      <div className="row" style={{ gap: 6, marginTop: 3 }}>
        {t.vehicleLabel && <span className="muted">🚚 {t.vehicleLabel}</span>}
        <BasketTypeBadge name={t.basketTypeName} color={t.basketTypeColor} />
      </div>
    </div>
  );
}

export function PhotosRow({ photos, onZoom }: { photos: PhotoRefDto[]; onZoom: (src: string) => void }) {
  if (!photos || photos.length === 0) return null;
  return (
    <div className="photos">
      {photos.map((p) => (
        <SafePhotoImg key={p.id} src={p.url} alt="รูปหลักฐาน" onZoom={onZoom} />
      ))}
    </div>
  );
}

export function MovementTable({
  movements,
  hideActorCol = false,
  onZoom,
}: {
  movements: MovementDto[];
  hideActorCol?: boolean;
  onZoom: (src: string) => void;
}) {
  return (
    <div className="scroll hist-table-wrap">
      <table className="lt hist-table">
        <colgroup>
          <col style={{ width: hideActorCol ? '16%' : '15%' }} />
          <col style={{ width: hideActorCol ? '28%' : '24%' }} />
          <col style={{ width: hideActorCol ? '16%' : '15%' }} />
          <col style={{ width: hideActorCol ? '16%' : '15%' }} />
          <col style={{ width: hideActorCol ? '12%' : '10%' }} />
          {!hideActorCol && <col style={{ width: '12%' }} />}
          <col style={{ width: hideActorCol ? '12%' : '9%' }} />
        </colgroup>
        <thead>
          <tr>
            <th>📅 เวลา</th>
            <th>📋 รายการ</th>
            <th>📍 ต้นทาง</th>
            <th>🏁 ปลายทาง</th>
            <th style={{ textAlign: 'center' }}>📚 จำนวน</th>
            {!hideActorCol && <th>👤 ผู้ดำเนินการ</th>}
            <th style={{ textAlign: 'center' }}>🖼️ รูป</th>
          </tr>
        </thead>
        <tbody>
          {movements.length === 0 ? (
            <tr>
              <td colSpan={hideActorCol ? 6 : 7} className="muted" style={{ textAlign: 'center', padding: '26px 12px' }}>
                ไม่มีข้อมูลรายการเคลื่อนไหวในช่วงที่เลือก
              </td>
            </tr>
          ) : (
            movements.map((m) => {
              const theme = MOVEMENT_ROW_THEME[m.type] || {
                rowBg: '#f8fafc',
                stripe: '#64748b',
                pillBg: '#475569',
                icon: '•',
              };
              return (
                <tr key={m.id} style={{ background: theme.rowBg }}>
                  <td className="hist-td-time" style={{ borderLeft: `5px solid ${theme.stripe}` }}>
                    <span className="hist-time-wrap">
                      <span className="hist-cal-dot" style={{ color: theme.stripe }} aria-hidden="true">
                        📅
                      </span>
                      <span>{formatThaiTime(m.at)}</span>
                    </span>
                  </td>
                  <td>
                    <div className="row" style={{ gap: 5 }}>
                      <span className="hist-type-pill" style={{ background: theme.pillBg }}>
                        <span>{theme.icon}</span>
                        <span>{m.type}</span>
                      </span>
                      <BasketTypeBadge name={m.basketTypeName} color={m.basketTypeColor} />
                    </div>
                    {m.transferId && <div className="hist-meta-id">{m.transferId}</div>}
                    {hideActorCol && m.actorName && <div className="hist-meta-id">👤 {m.actorName}</div>}
                    {m.note && <div className="hist-meta-note">{m.note}</div>}
                  </td>
                  <td>
                    <span className="hist-wh-cell">
                      <MiniWarehouseBadgeSvg size={16} />
                      <span>{m.fromWarehouseName}</span>
                    </span>
                  </td>
                  <td>
                    {m.toWarehouseName ? (
                      <span className="hist-wh-cell">
                        <MiniWarehouseBadgeSvg size={16} />
                        <span>{m.toWarehouseName}</span>
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    <span className="hist-qty-pill">
                      <b>{m.qty.toLocaleString('en-US')}</b>
                    </span>
                  </td>
                  {!hideActorCol && (
                    <td>
                      <span className="hist-actor-cell">
                        <span className="hist-actor-icon" aria-hidden="true">
                          👤
                        </span>
                        <span>{m.actorName}</span>
                      </span>
                    </td>
                  )}
                  <td style={{ textAlign: 'center' }}>
                    {m.photos && m.photos.length > 0 ? (
                      <div className="photos compact-photos" style={{ justifyContent: 'center' }}>
                        {m.photos.map((p) => (
                          <SafePhotoImg key={p.id} src={p.url} alt="รูปหลักฐาน" onZoom={onZoom} />
                        ))}
                      </div>
                    ) : (
                      <span className="hist-photo-empty" title="ไม่มีรูปแนบ">
                        <MiniPhotoPlaceholderSvg size={18} />
                      </span>
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );
}

export function ReviewTransferBody({
  transfer,
  requirePhotoOnShortReceive,
  onZoom,
  onToast,
  onBusyChange,
  onReceived,
}: {
  transfer: TransferDto;
  requirePhotoOnShortReceive: boolean;
  onZoom: (src: string) => void;
  onToast: (msg: string, err?: boolean) => void;
  onBusyChange?: (busy: boolean) => void;
  onReceived: (updated: TransferDto) => void;
}) {
  const initialQty = transfer.delivQty ?? transfer.pickQty;
  const [qty, setQty] = useState<number>(initialQty);
  const [qtyDraft, setQtyDraft] = useState<string>(String(initialQty));
  const [damagedQty, setDamagedQty] = useState<number>(0);
  const [damagedDraft, setDamagedDraft] = useState<string>('0');
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const submittingRef = useRef(false);
  const idemKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const next = transfer.delivQty ?? transfer.pickQty;
    idemKeyRef.current = null;
    setQty(next);
    setQtyDraft(String(next));
    setDamagedQty(0);
    setDamagedDraft('0');
  }, [transfer.id, transfer.delivQty, transfer.pickQty]);

  useEffect(() => {
    onBusyChange?.(busy || photoBusy);
  }, [busy, photoBusy, onBusyChange]);

  useEffect(() => {
    return () => {
      onBusyChange?.(false);
    };
  }, [onBusyChange]);

  const applyQty = (next: number) => {
    const clamped = Math.min(transfer.pickQty, Math.max(0, Math.floor(next)));
    setQty(clamped);
    setQtyDraft(String(clamped));
    if (damagedQty > clamped) {
      setDamagedQty(clamped);
      setDamagedDraft(String(clamped));
    }
  };

  const applyDamagedQty = (next: number) => {
    const clamped = Math.min(qty, Math.max(0, Math.floor(next)));
    setDamagedQty(clamped);
    setDamagedDraft(String(clamped));
  };

  const diff = transfer.pickQty - qty;
  const goodQty = Math.max(0, qty - damagedQty);
  const needPhoto = diff > 0 && requirePhotoOnShortReceive;

  const submit = async () => {
    if (submittingRef.current || photoBusy) return;
    if (needPhoto && photos.length === 0) {
      onToast('กรุณาถ่ายรูปหลักฐานเมื่อนับวัสดุไม่ครบ', true);
      return;
    }
    submittingRef.current = true;
    if (!idemKeyRef.current) {
      idemKeyRef.current = `recv-${transfer.id}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }
    setBusy(true);
    try {
      const nextPhotos = [...photos];
      const photoIds: string[] = [];
      for (let idx = 0; idx < nextPhotos.length; idx++) {
        const p = nextPhotos[idx];
        if (p.uploadedId) {
          photoIds.push(p.uploadedId);
        } else {
          const up = await api.uploadPhoto(p.blob, 'receive');
          nextPhotos[idx] = { ...p, uploadedId: up.id };
          photoIds.push(up.id);
        }
      }
      setPhotos(nextPhotos);
      const res = await api.receiveTransfer(transfer.id, {
        qty,
        damagedQty,
        note: note.trim(),
        photoIds,
        idempotencyKey: idemKeyRef.current,
      });
      idemKeyRef.current = null;
      const typeTag = transfer.basketTypeName ? ` (${transfer.basketTypeName})` : '';
      const dmgSuffix = damagedQty > 0 ? ` (ดี ${goodQty} · ชำรุด ${damagedQty})` : '';
      onToast(
        diff > 0
          ? `รับ ${qty} หน่วย${typeTag}${dmgSuffix} — วัสดุหาย ${diff} หน่วย แจ้งพนักงานขนส่งแล้ว`
          : `รับครบ ${qty} หน่วย${typeTag}${dmgSuffix} เพิ่มเข้าคลังเรียบร้อยแล้ว`,
      );
      onReceived(res.transfer);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'รับวัสดุไม่สำเร็จ', true);
      if (e instanceof ApiError && e.status === 409) {
        onReceived(transfer);
      }
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="review-compact">
      {/* Compact Route & Meta Header */}
      <div className="review-meta-box">
        <div className="row sp" style={{ gap: 6, flexWrap: 'nowrap' }}>
          <div className="review-route-line">
            <span>{transfer.fromWarehouseName}</span>
            <i>➜</i>
            <span>{transfer.toWarehouseName || '-'}</span>
          </div>
          <StatusBadge status={transfer.status} />
        </div>
        <div className="review-sub-meta">
          <span>
            <b>{transfer.id}</b>
          </span>
          <BasketTypeBadge name={transfer.basketTypeName} color={transfer.basketTypeColor} />
          {transfer.vehicleLabel && <span>· 🚚 {transfer.vehicleLabel}</span>}
          <span>· 👤 {transfer.driverName}</span>
        </div>
      </div>

      {/* 2 KPI Cards Side-by-Side */}
      <div className="review-kpi-row">
        <div className="review-kpi" style={{ borderLeftColor: '#1d4ed8', background: '#eff6ff' }}>
          <span className="review-kpi-lbl">เบิกจากต้นทาง</span>
          <b style={{ color: '#1d4ed8' }}>{transfer.pickQty}</b>
        </div>
        <div className="review-kpi" style={{ borderLeftColor: '#7c3aed', background: '#f5f3ff' }}>
          <span className="review-kpi-lbl">ขนส่งแจ้งส่งมอบ</span>
          <b style={{ color: '#7c3aed' }}>{transfer.delivQty ?? '-'}</b>
        </div>
      </div>

      {/* Pick & Deliver Photos Side-by-Side */}
      {(transfer.pickPhotos.length > 0 || transfer.deliverPhotos.length > 0) && (
        <div className="review-photos-grid">
          <div className="review-photo-col">
            <div className="review-photo-lbl">📷 รูปตอนเบิก</div>
            {transfer.pickPhotos.length > 0 ? (
              <div className="photos compact-photos">
                {transfer.pickPhotos.map((p) => (
                  <SafePhotoImg key={p.id} src={p.url} alt="รูปตอนเบิก" onZoom={onZoom} />
                ))}
              </div>
            ) : (
              <div className="muted" style={{ fontSize: 12 }}>
                ไม่มีรูป
              </div>
            )}
          </div>
          <div className="review-photo-col">
            <div className="review-photo-lbl">📷 รูปตอนส่งมอบ</div>
            {transfer.deliverPhotos.length > 0 ? (
              <div className="photos compact-photos">
                {transfer.deliverPhotos.map((p) => (
                  <SafePhotoImg key={p.id} src={p.url} alt="รูปตอนส่งมอบ" onZoom={onZoom} />
                ))}
              </div>
            ) : (
              <div className="muted" style={{ fontSize: 12 }}>
                ไม่มีรูป
              </div>
            )}
          </div>
        </div>
      )}

      {/* Count Stepper + Inline Status Badge */}
      <div className="review-count-box">
        <div className="row sp" style={{ gap: 8 }}>
          <span style={{ fontWeight: 800, fontSize: 16, color: '#0f172a' }}>จำนวนที่ตรวจนับได้จริง</span>
          {diff > 0 ? (
            <span className="review-pill-warn">⚠️ วัสดุหาย {diff}</span>
          ) : (
            <span className="review-pill-ok">✓ ครบจำนวน</span>
          )}
        </div>
        <div className="stepper compact">
          <button type="button" disabled={qty <= 0} onClick={() => applyQty(qty - 1)} aria-label="ลด">
            −
          </button>
          <div className="n">
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={qtyDraft}
              aria-label="จำนวนที่นับได้จริง"
              className="stepper-input compact"
              onFocus={(e) => e.currentTarget.select()}
              onKeyDown={blockNonDigitKey}
              onChange={(e) => {
                const cleaned = sanitizeIntDraft(e.target.value, 0);
                setQtyDraft(cleaned);
                if (cleaned === '') {
                  setQty(0);
                  return;
                }
                const n = Math.floor(Number(cleaned));
                if (Number.isFinite(n)) {
                  const clamped = Math.min(transfer.pickQty, Math.max(0, n));
                  setQty(clamped);
                  if (clamped !== n) setQtyDraft(String(clamped));
                  if (damagedQty > clamped) {
                    setDamagedQty(clamped);
                    setDamagedDraft(String(clamped));
                  }
                }
              }}
              onBlur={() => {
                if (qtyDraft === '') applyQty(0);
              }}
            />
            <small>หน่วย</small>
          </div>
          <button
            type="button"
            disabled={qty >= transfer.pickQty}
            onClick={() => applyQty(qty + 1)}
            aria-label="เพิ่ม"
          >
            +
          </button>
        </div>

        {qty > 0 && (
          <div
            style={{
              marginTop: 10,
              paddingTop: 10,
              borderTop: '1px dashed #cbd5e1',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: 8,
            }}
          >
            <div>
              <div style={{ fontWeight: 700, fontSize: 14.5, color: '#334155' }}>
                💔 ในจำนวนที่รับ มีชำรุดกี่หน่วย?
              </div>
              <div style={{ fontSize: 12.5, color: '#64748b' }}>
                เข้ากำลังใช้งาน <b style={{ color: '#1d4ed8' }}>{goodQty}</b>
                {damagedQty > 0 && (
                  <>
                    {' '}
                    · แยกเข้าชำรุด <b style={{ color: '#dc2626' }}>{damagedQty}</b>
                  </>
                )}
              </div>
            </div>
            <div className="row" style={{ gap: 6, alignItems: 'center' }}>
              <button
                type="button"
                className="btn sm sec"
                disabled={damagedQty <= 0}
                onClick={() => applyDamagedQty(damagedQty - 1)}
                aria-label="ลดจำนวนชำรุด"
                style={{ width: 34, height: 34, padding: 0, fontSize: 18, fontWeight: 800 }}
              >
                −
              </button>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                aria-label="จำนวนชำรุดตอนรับเข้า"
                value={damagedDraft}
                onFocus={(e) => e.currentTarget.select()}
                onKeyDown={blockNonDigitKey}
                onChange={(e) => {
                  const cleaned = sanitizeIntDraft(e.target.value, 0);
                  setDamagedDraft(cleaned);
                  if (cleaned === '') {
                    setDamagedQty(0);
                    return;
                  }
                  const n = Math.floor(Number(cleaned));
                  if (Number.isFinite(n)) {
                    const clamped = Math.min(qty, Math.max(0, n));
                    setDamagedQty(clamped);
                    if (clamped !== n) setDamagedDraft(String(clamped));
                  }
                }}
                onBlur={() => {
                  if (damagedDraft === '') applyDamagedQty(0);
                }}
                style={{
                  width: 58,
                  textAlign: 'center',
                  fontSize: 16,
                  fontWeight: 800,
                  padding: '4px 6px',
                  borderRadius: 10,
                  border: damagedQty > 0 ? '1.5px solid #ef4444' : '1.5px solid #cbd5e1',
                  color: damagedQty > 0 ? '#dc2626' : '#0f172a',
                }}
              />
              <button
                type="button"
                className="btn sm sec"
                disabled={damagedQty >= qty}
                onClick={() => applyDamagedQty(damagedQty + 1)}
                aria-label="เพิ่มจำนวนชำรุด"
                style={{ width: 34, height: 34, padding: 0, fontSize: 18, fontWeight: 800 }}
              >
                +
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Note + Compact Camera Button on SAME Row */}
      <div className="review-note-row">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="📝 หมายเหตุ (ถ้ามี) เช่น วัสดุชำรุด / บรรจุภัณฑ์เปียกชื้น"
          className="review-note-input"
        />
        <PhotoCapture
          kind="receive"
          compact
          required={needPhoto}
          photos={photos}
          onChange={setPhotos}
          onBusyChange={setPhotoBusy}
          onZoom={onZoom}
          onToast={onToast}
        />
      </div>

      {/* Confirm Button */}
      <button
        type="button"
        className="btn green review-submit-btn"
        disabled={busy || photoBusy || (needPhoto && photos.length === 0)}
        onClick={() => void submit()}
      >
        {photoBusy
          ? '⏳ กำลังอัปโหลดรูป...'
          : busy
            ? 'กำลังบันทึก...'
            : `✓ ยืนยันรับเข้า ${transfer.toWarehouseName}`}
      </button>
    </div>
  );
}
