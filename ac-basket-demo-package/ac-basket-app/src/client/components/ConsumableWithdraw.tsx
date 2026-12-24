import { useEffect, useState } from 'react';
import {
  computeConsumableLineCalc,
  getConsumableStockTolerance,
  getMaxWithdrawQtyInUnit,
  roundConsumableMoney,
  type ConsumableDto,
  type ConsumableWarehouseStockDto,
  type VehicleDto,
  type WarehouseDto,
} from '@shared/types';
import { api } from '../lib/api';
import { blockNonDigitKey, formatQty, sanitizeIntDraft } from '../lib/warehouseTheme';
import { Modal } from './Modal';
import { PhotoCapture, type CapturedPhoto } from './PhotoCapture';

const AVATAR_PALETTE = [
  { bg: '#fee2e2', fg: '#b91c1c' },
  { bg: '#dcfce7', fg: '#15803d' },
  { bg: '#dbeafe', fg: '#1d4ed8' },
  { bg: '#fef3c7', fg: '#b45309' },
  { bg: '#f3e8ff', fg: '#7e22ce' },
];

function avatarChar(name: string): string {
  const s = name.trim();
  const thai = s.match(/[ก-ฮ]/);
  if (thai) return thai[0];
  const alnum = s.match(/[A-Za-z0-9]/);
  return alnum ? alnum[0].toUpperCase() : 'ว';
}

function avatarStyle(id: string): { bg: string; fg: string } {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (h * 31 + id.charCodeAt(i)) | 0;
  }
  return AVATAR_PALETTE[Math.abs(h) % AVATAR_PALETTE.length];
}

function fmtMoney(n: number): string {
  return n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export interface ConsumableResolvedLine {
  item: ConsumableDto;
  qty: number;
  unit: string;
  lineTotal: number;
}

export interface ConsumableWithdrawSubmitPayload {
  warehouseId: string;
  vehicleId: string | null;
  items: { consumableId: string; qty: number; withdrawUnit: string }[];
  resolvedItems: ConsumableResolvedLine[];
  totalAmount: number;
  note: string;
  photos: CapturedPhoto[];
}

export interface ConsumableReceiptSummary {
  reqId?: string;
  offlineWarn?: string;
  warehouseName: string;
  vehicleLabel?: string;
  items: { name: string; qty: number; unit: string; lineTotal: number }[];
  totalAmount: number;
  note?: string;
}

export function ConsumableWithdrawPanel({
  warehouses,
  initialWarehouseId,
  lockWarehouse = false,
  vehicles = [],
  initialVehicleId = '',
  showVehicle = false,
  consumables,
  warehouseStocks,
  showPrices = false,
  busy = false,
  onCancel,
  onZoom,
  onToast,
  onSubmit,
}: {
  warehouses: WarehouseDto[];
  initialWarehouseId?: string;
  lockWarehouse?: boolean;
  vehicles?: VehicleDto[];
  initialVehicleId?: string;
  showVehicle?: boolean;
  consumables: ConsumableDto[];
  warehouseStocks?: ConsumableWarehouseStockDto[];
  showPrices?: boolean;
  busy?: boolean;
  onCancel?: () => void;
  onZoom: (src: string) => void;
  onToast: (msg: string, err?: boolean) => void;
  onSubmit: (payload: ConsumableWithdrawSubmitPayload) => Promise<void> | void;
}) {
  const [selectedWhId, setSelectedWhId] = useState(initialWarehouseId || warehouses[0]?.id || '');
  const [vehicleId, setVehicleId] = useState(initialVehicleId);
  const [search, setSearch] = useState('');
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [qtyMap, setQtyMap] = useState<Record<string, number>>({});
  const [draftMap, setDraftMap] = useState<Record<string, string>>({});
  const [unitMap, setUnitMap] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [photos, setPhotos] = useState<CapturedPhoto[]>([]);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [step, setStep] = useState<'form' | 'review'>('form');

  const whId = lockWarehouse
    ? initialWarehouseId || warehouses[0]?.id || ''
    : selectedWhId || warehouses[0]?.id || '';

  const [fetchedStocks, setFetchedStocks] = useState<ConsumableWarehouseStockDto[] | undefined>();
  const [stocksReady, setStocksReady] = useState(Boolean(warehouseStocks));
  useEffect(() => {
    if (warehouseStocks) {
      setStocksReady(true);
      return;
    }
    let active = true;
    api
      .getConsumableWarehouseStocks()
      .then(({ stocks }) => {
        if (active) {
          setFetchedStocks(stocks);
          setStocksReady(true);
        }
      })
      .catch(() => {
        if (active) {
          setFetchedStocks([]);
          setStocksReady(true);
          onToast('โหลดสต็อกคลังไม่สำเร็จ', true);
        }
      });
    return () => {
      active = false;
    };
  }, [warehouseStocks, onToast]);

  const stocks = warehouseStocks ?? fetchedStocks ?? [];
  const activeItems = consumables
    .filter((c) => c.isActive)
    .map((c) => {
      const found = stocks.find((s) => s.warehouseId === whId && s.consumableId === c.id);
      const rawQty = found?.qty ?? 0;
      return {
        ...c,
        enforceStock: true,
        stockQty: Number.isFinite(rawQty) && rawQty > 0 ? rawQty : 0,
      };
    });

  const handleWarehouseChange = (nextWhId: string) => {
    setSelectedWhId(nextWhId);
    const nextQtyMap: Record<string, number> = {};
    const nextDraftMap: Record<string, string> = {};
    for (const c of consumables) {
      if (!c.isActive) continue;
      const curQty = qtyMap[c.id];
      if (!curQty || curQty <= 0) continue;
      const found = stocks.find((s) => s.warehouseId === nextWhId && s.consumableId === c.id);
      const nextStockQty = found && Number.isFinite(found.qty) && found.qty > 0 ? found.qty : 0;
      const nextItem: ConsumableDto = { ...c, enforceStock: true, stockQty: nextStockQty };
      const unit = unitMap[c.id] || c.unit;
      const cap = getMaxWithdrawQtyInUnit(nextItem, unit);
      if (cap > 0) {
        const clamped = Math.min(curQty, cap);
        nextQtyMap[c.id] = clamped;
        nextDraftMap[c.id] = String(clamped);
      }
    }
    setQtyMap(nextQtyMap);
    setDraftMap(nextDraftMap);
    if (focusedId) {
      const c = consumables.find((x) => x.id === focusedId && x.isActive);
      const found = stocks.find((s) => s.warehouseId === nextWhId && s.consumableId === focusedId);
      const nextStockQty = found && Number.isFinite(found.qty) && found.qty > 0 ? found.qty : 0;
      if (!c || nextStockQty <= 0) {
        setFocusedId(null);
      } else {
        const nextItem: ConsumableDto = { ...c, enforceStock: true, stockQty: nextStockQty };
        const hasPiece = c.piecesPerUnit > 1 && c.pieceUnit !== c.unit;
        const curUnit = unitMap[c.id] || c.unit;
        const curMax = getMaxWithdrawQtyInUnit(nextItem, curUnit);
        if (curMax <= 0) {
          const pieceMax = hasPiece ? getMaxWithdrawQtyInUnit(nextItem, c.pieceUnit) : 0;
          if (hasPiece && pieceMax > 0) {
            setUnitMap((prev) => ({ ...prev, [c.id]: c.pieceUnit }));
          } else {
            setFocusedId(null);
          }
        }
      }
    }
    setStep('form');
  };

  const whName = warehouses.find((w) => w.id === whId)?.name || whId || '-';
  const vehLabel = (vehicleId && vehicles.find((v) => v.id === vehicleId)?.label) || '';
  const unitFor = (item: ConsumableDto) => unitMap[item.id] || item.unit;
  const maxFor = (item: ConsumableDto, unit: string) => getMaxWithdrawQtyInUnit(item, unit);

  const pickItem = (item: ConsumableDto) => {
    const hasPiece = item.piecesPerUnit > 1 && item.pieceUnit !== item.unit;
    const maxBase = maxFor(item, item.unit);
    const maxPiece = hasPiece ? maxFor(item, item.pieceUnit) : 0;
    if (item.enforceStock && Math.max(maxBase, maxPiece) <= 0) return;

    let unit = unitFor(item);
    if (hasPiece && item.enforceStock && maxFor(item, unit) <= 0) {
      unit = maxPiece > 0 ? item.pieceUnit : item.unit;
      setUnitMap((prev) => ({ ...prev, [item.id]: unit }));
    }
    if (!qtyMap[item.id] || qtyMap[item.id] <= 0) {
      setQtyMap((prev) => ({ ...prev, [item.id]: 1 }));
      setDraftMap((prev) => ({ ...prev, [item.id]: '1' }));
    }
    setFocusedId(item.id);
    setStep('form');
  };

  const cartLines: ConsumableResolvedLine[] = Object.entries(qtyMap)
    .filter(([, q]) => q > 0)
    .map(([id, q]) => {
      const item = activeItems.find((x) => x.id === id);
      if (!item) return null;
      const unit = unitFor(item);
      const calc = computeConsumableLineCalc(item, q, unit);
      return { item, qty: q, unit, lineTotal: calc.lineTotal };
    })
    .filter((x): x is ConsumableResolvedLine => Boolean(x));

  const totalAmount = roundConsumableMoney(cartLines.reduce((sum, x) => sum + x.lineTotal, 0));
  const query = search.trim().toLowerCase();
  const filteredItems = query
    ? activeItems.filter((item) =>
        [item.name, item.code, item.unit, item.pieceUnit].join(' ').toLowerCase().includes(query),
      )
    : [];
  const focusedItem = (focusedId && activeItems.find((x) => x.id === focusedId)) || null;

  const setItemQty = (item: ConsumableDto, next: number | null) => {
    const unit = unitFor(item);
    const max = maxFor(item, unit);
    if (next === null || next <= 0 || (item.enforceStock && max <= 0)) {
      setQtyMap((prev) => {
        const copy = { ...prev };
        delete copy[item.id];
        return copy;
      });
      setDraftMap((prev) => ({ ...prev, [item.id]: '' }));
      return;
    }
    const clamped = item.enforceStock ? Math.min(next, max) : next;
    setQtyMap((prev) => ({ ...prev, [item.id]: clamped }));
    setDraftMap((prev) => ({ ...prev, [item.id]: String(clamped) }));
  };

  const handleConfirm = async () => {
    if (!whId || cartLines.length === 0 || busy || photoBusy) return;
    await onSubmit({
      warehouseId: whId,
      vehicleId: (showVehicle && vehicleId) || null,
      items: cartLines.map((x) => ({
        consumableId: x.item.id,
        qty: x.qty,
        withdrawUnit: x.unit,
      })),
      resolvedItems: cartLines,
      totalAmount,
      note: note.trim(),
      photos,
    });
  };

  if (step === 'review') {
    return (
      <div className="cw-wrap">
        <div className="cw-section-card">
          <div className="cw-review-head">
            <span className="cw-review-badge">ตรวจสอบก่อนยืนยัน</span>
            <h2 className="cw-review-title">สรุปรายการเบิกวัสดุสิ้นเปลือง</h2>
          </div>

          <div className="cw-review-meta">
            <div>
              <span className="muted">คลังที่เบิก:</span> <b>{whName}</b>
            </div>
            {vehLabel && (
              <div>
                <span className="muted">รถขนส่ง:</span> <b>{vehLabel}</b>
              </div>
            )}
          </div>

          <div className="cw-review-lines">
            {cartLines.map((line) => {
              const av = avatarStyle(line.item.id);
              const ch = avatarChar(line.item.name);
              const baseNeeded =
                line.item.piecesPerUnit > 1 &&
                line.item.pieceUnit !== line.item.unit &&
                line.unit === line.item.pieceUnit
                  ? line.qty / Math.max(1, line.item.piecesPerUnit)
                  : line.qty;
              const overStock =
                !line.item.enforceStock &&
                baseNeeded > line.item.stockQty + getConsumableStockTolerance(line.item.piecesPerUnit);
              return (
                <div key={line.item.id} className="cw-review-line">
                  <div className="cw-item-left">
                    <span className="cw-avatar" style={{ background: av.bg, color: av.fg }}>
                      {ch}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div className="cw-item-name">{line.item.name}</div>
                      <div className="cw-item-sub">
                        {line.item.code}
                        {overStock ? ` · เบิกเกินสต๊อก (${formatQty(line.item.stockQty)} ${line.item.unit})` : ''}
                      </div>
                    </div>
                  </div>
                  <div className="cw-review-right">
                    <b>
                      {line.qty.toLocaleString('en-US')} {line.unit}
                    </b>
                    {showPrices && <div className="cw-review-price">฿{fmtMoney(line.lineTotal)}</div>}
                  </div>
                </div>
              );
            })}
          </div>

          {showPrices && (
            <div className="cw-review-total">
              <span>รวมมูลค่าทั้งหมด</span>
              <b>฿{fmtMoney(totalAmount)}</b>
            </div>
          )}

          {note.trim() && (
            <div className="cw-review-note">
              <span className="muted">หมายเหตุ:</span> {note.trim()}
            </div>
          )}

          {photos.length > 0 && (
            <div className="muted" style={{ fontSize: 13.5, marginTop: 8 }}>
              แนบรูปหลักฐาน {photos.length} รูป
            </div>
          )}
        </div>

        <div className="cw-actions-row">
          <button
            type="button"
            className="cw-back-pill"
            disabled={busy || photoBusy}
            onClick={() => setStep('form')}
          >
            ‹ ย้อนกลับแก้ไข
          </button>
          <button
            type="button"
            className="cw-green-pill"
            disabled={busy || photoBusy || cartLines.length === 0}
            onClick={() => void handleConfirm()}
          >
            {photoBusy ? 'กำลังอัปโหลดรูป...' : busy ? 'กำลังบันทึก...' : '✓ ยืนยันเบิกวัสดุสิ้นเปลือง'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="cw-wrap">
      {(!lockWarehouse || showVehicle) && (
        <div className="cw-section-card cw-scope-card">
          {!lockWarehouse && (
            <div style={{ marginBottom: showVehicle ? 10 : 0 }}>
              <label className="cw-field-lbl" htmlFor="cw-wh-select">
                คลังที่เบิก
              </label>
              <select
                id="cw-wh-select"
                value={whId}
                onChange={(e) => handleWarehouseChange(e.target.value)}
                className="cw-select"
              >
                {warehouses.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {lockWarehouse && (
            <div style={{ marginBottom: showVehicle ? 10 : 0 }}>
              <span className="cw-field-lbl">คลังที่เบิก</span>
              <div className="cw-locked-wh">{whName}</div>
            </div>
          )}

          {showVehicle && (
            <div>
              <label className="cw-field-lbl" htmlFor="cw-veh-select">
                รถขนส่ง (ไม่บังคับ)
              </label>
              <select
                id="cw-veh-select"
                value={vehicleId}
                onChange={(e) => setVehicleId(e.target.value)}
                className="cw-select"
              >
                <option value="">— ไม่ระบุรถ —</option>
                {vehicles.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.label}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      )}

      {lockWarehouse && !showVehicle && (
        <div className="cw-locked-bar">
          <span className="muted" style={{ fontSize: 13.5 }}>
            คลังที่เบิก:
          </span>
          <b>{whName}</b>
        </div>
      )}

      {activeItems.length === 0 ? (
        <div className="cw-section-card muted" style={{ textAlign: 'center', padding: 24 }}>
          ยังไม่มีรายการวัสดุสิ้นเปลืองในระบบ กรุณาแจ้งผู้จัดการหรือ Admin เพิ่มรายการในหมวด{' '}
          <b>วัสดุสิ้นเปลือง</b> ก่อน
        </div>
      ) : focusedItem ? (
        (() => {
          const av = avatarStyle(focusedItem.id);
          const ch = avatarChar(focusedItem.name);
          const qty = qtyMap[focusedItem.id] || 0;
          const draft = Object.prototype.hasOwnProperty.call(draftMap, focusedItem.id)
            ? draftMap[focusedItem.id]
            : qty > 0
              ? String(qty)
              : '';
          const hasPiece =
            focusedItem.piecesPerUnit > 1 && focusedItem.pieceUnit !== focusedItem.unit;
          const unitOptions = hasPiece ? [focusedItem.unit, focusedItem.pieceUnit] : [focusedItem.unit];
          const unit = unitFor(focusedItem);
          const maxQty = maxFor(focusedItem, unit);
          const baseNeeded =
            hasPiece && unit === focusedItem.pieceUnit
              ? qty / Math.max(1, focusedItem.piecesPerUnit)
              : qty;
          const overStock =
            !focusedItem.enforceStock &&
            qty > 0 &&
            baseNeeded > focusedItem.stockQty + getConsumableStockTolerance(focusedItem.piecesPerUnit);
          const lineCalc = qty > 0 ? computeConsumableLineCalc(focusedItem, qty, unit) : null;

          return (
            <>
              <div className="cw-section-card">
                <div className="cw-selected-row">
                  <div className="cw-item-left">
                    <span className="cw-avatar" style={{ background: av.bg, color: av.fg }}>
                      {ch}
                    </span>
                    <div style={{ minWidth: 0 }}>
                      <div className="cw-item-name">{focusedItem.name}</div>
                      <div className="cw-item-sub">
                        หน่วยหลัก: {focusedItem.unit}
                        {hasPiece ? ` (${focusedItem.piecesPerUnit} ${focusedItem.pieceUnit}/${focusedItem.unit})` : ''}
                        {showPrices
                          ? ` · ฿${fmtMoney(computeConsumableLineCalc(focusedItem, 1, unit).unitPrice)}/${unit}`
                          : ''}
                      </div>
                    </div>
                  </div>
                  <span className="cw-item-code">{focusedItem.code}</span>
                </div>

                <div className="cw-selected-foot">
                  <button
                    type="button"
                    className="cw-switch-btn"
                    onClick={() => setFocusedId(null)}
                  >
                    + เลือกเพิ่ม / เปลี่ยนรายการ
                  </button>
                  {qty > 0 && (
                    <button
                      type="button"
                      className="cw-remove-btn"
                      onClick={() => {
                        setItemQty(focusedItem, null);
                        setFocusedId(null);
                      }}
                    >
                      ลบรายการนี้
                    </button>
                  )}
                </div>

                {focusedItem.stockQty <= 0 && !focusedItem.enforceStock && (
                  <div className="cw-soft-warn">สต๊อกในระบบปัจจุบันเป็น 0 (เบิกบันทึกยอดได้)</div>
                )}
                {overStock && focusedItem.stockQty > 0 && (
                  <div className="cw-soft-warn">
                    เบิกเกินสต๊อกคงเหลือ ({formatQty(focusedItem.stockQty)} {focusedItem.unit})
                  </div>
                )}
              </div>

              <div className="cw-section-card">
                <div className="cw-card-lbl">หน่วยที่เบิก</div>
                <div
                  className="cw-unit-pills"
                  role="radiogroup"
                  aria-label={`เลือกหน่วยสำหรับ ${focusedItem.name}`}
                >
                  {unitOptions.map((opt) => {
                    const active = unit === opt;
                    const optMax = maxFor(focusedItem, opt);
                    const disabled = focusedItem.enforceStock && optMax <= 0;
                    return (
                      <button
                        key={opt}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={disabled}
                        className={`cw-unit-pill${active ? ' active' : ''}`}
                        onClick={() => {
                          setUnitMap((prev) => ({ ...prev, [focusedItem.id]: opt }));
                          if (focusedItem.enforceStock && qty > optMax) {
                            setItemQty(focusedItem, optMax > 0 ? optMax : null);
                          }
                        }}
                      >
                        {opt}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="cw-section-card">
                <div className="cw-card-lbl">จำนวน</div>
                <div className="cw-qty-row">
                  <button
                    type="button"
                    aria-label="ลดจำนวน"
                    className="cw-step-btn"
                    disabled={qty <= 0}
                    onClick={() => {
                      const next = qty - 1;
                      setItemQty(focusedItem, next > 0 ? next : null);
                    }}
                  >
                    −
                  </button>
                  <input
                    type="text"
                    size={1}
                    inputMode="numeric"
                    pattern="[0-9]*"
                    aria-label={`จำนวนเบิก ${focusedItem.name}`}
                    className="cw-qty-input"
                    placeholder="จำนวน"
                    value={draft}
                    onKeyDown={blockNonDigitKey}
                    onChange={(e) => {
                      const cleaned = sanitizeIntDraft(e.target.value, 1);
                      if (!cleaned) {
                        setItemQty(focusedItem, null);
                        return;
                      }
                      const num = Number(cleaned);
                      if (focusedItem.enforceStock && maxQty <= 0) {
                        setItemQty(focusedItem, null);
                        return;
                      }
                      const clamped = focusedItem.enforceStock ? Math.min(num, maxQty) : num;
                      setQtyMap((prev) => ({ ...prev, [focusedItem.id]: clamped }));
                      setDraftMap((prev) => ({ ...prev, [focusedItem.id]: String(clamped) }));
                    }}
                    onBlur={() => {
                      setDraftMap((prev) => {
                        const copy = { ...prev };
                        delete copy[focusedItem.id];
                        return copy;
                      });
                    }}
                  />
                  <button
                    type="button"
                    aria-label="เพิ่มจำนวน"
                    className="cw-step-btn"
                    disabled={focusedItem.enforceStock && qty >= maxQty}
                    onClick={() => setItemQty(focusedItem, qty + 1)}
                  >
                    +
                  </button>
                </div>
                <div className="cw-qty-unit-row">
                  <span className="cw-qty-unit-lbl">{unit}</span>
                  {showPrices && lineCalc && (
                    <span className="cw-qty-est">มูลค่ารายการนี้ ฿{fmtMoney(lineCalc.lineTotal)}</span>
                  )}
                </div>
              </div>
            </>
          );
        })()
      ) : (
        <div className="cw-section-card">
          <div
            className="cw-card-lbl"
            style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', marginBottom: 8 }}
          >
            เลือกรายการวัสดุสิ้นเปลือง
          </div>
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="🔍 ค้นหาชื่อวัสดุ / รหัส / หน่วย..."
            className="cw-search-input"
          />
          {!stocksReady ? (
            <div className="muted" style={{ textAlign: 'center', padding: 18 }}>
              กำลังโหลดข้อมูลวัสดุ...
            </div>
          ) : !query ? (
            <div className="muted" style={{ textAlign: 'center', padding: 18 }}>
              🔍 กรุณาพิมพ์ชื่อวัสดุ รหัส หรือหน่วยเพื่อค้นหา
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="muted" style={{ textAlign: 'center', padding: 18 }}>
              ไม่พบรายการที่ตรงกับคำค้นหา "{search}"
            </div>
          ) : (
            <div className="cw-item-list">
              {filteredItems.map((item) => {
                const av = avatarStyle(item.id);
                const ch = avatarChar(item.name);
                const pickedQty = qtyMap[item.id] || 0;
                const hasPiece = item.piecesPerUnit > 1 && item.pieceUnit !== item.unit;
                const maxBase = maxFor(item, item.unit);
                const maxPiece = hasPiece ? maxFor(item, item.pieceUnit) : 0;
                const blocked = item.enforceStock && Math.max(maxBase, maxPiece) <= 0;
                const unit = unitFor(item);
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={blocked}
                    className={`cw-picker-item${pickedQty > 0 ? ' has-qty' : ''}`}
                    onClick={() => pickItem(item)}
                  >
                    <div className="cw-item-left">
                      <span className="cw-avatar" style={{ background: av.bg, color: av.fg }}>
                        {ch}
                      </span>
                      <div style={{ minWidth: 0, textAlign: 'left' }}>
                        <div className="cw-item-name">{item.name}</div>
                        <div className="cw-item-sub">
                          หน่วย: {item.unit}
                          {hasPiece ? ` (${item.piecesPerUnit} ${item.pieceUnit}/${item.unit})` : ''}
                          {showPrices ? ` · ฿${fmtMoney(item.unitPrice)}/${item.unit}` : ''}
                        </div>
                      </div>
                    </div>
                    <div className="cw-picker-right">
                      <span className="cw-item-code">{item.code}</span>
                      {blocked ? (
                        <span className="cw-badge-blocked">ไม่มีในสต๊อก (0)</span>
                      ) : pickedQty > 0 ? (
                        <span className="cw-badge-picked">
                          ✓ {pickedQty.toLocaleString('en-US')} {unit}
                        </span>
                      ) : (
                        <span className="cw-badge-pick">พร้อมเบิก · เลือก ›</span>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {cartLines.length > 0 && (
        <div className="cw-cart-summary">
          <div className="cw-cart-head">
            <span>รายการที่จะเบิก ({cartLines.length} รายการ)</span>
            {showPrices && <span>รวม ฿{fmtMoney(totalAmount)}</span>}
          </div>
          {cartLines.map((line) => (
            <div key={line.item.id} className="cw-cart-line">
              <button
                type="button"
                className="cw-cart-line-btn"
                onClick={() => pickItem(line.item)}
                title="แตะเพื่อแก้ไขจำนวน/หน่วย"
              >
                <span>• {line.item.name}</span>
                <b>
                  {line.qty.toLocaleString('en-US')} {line.unit}
                </b>
              </button>
            </div>
          ))}
        </div>
      )}

      {activeItems.length > 0 && (
        <div className="cw-section-card">
          <label className="cw-card-lbl" htmlFor="cw-note-input">
            หมายเหตุ
          </label>
          <input
            id="cw-note-input"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="เช่น ถุงใส่คอหมูย่าง / เบิกใช้รอบเช้า"
            className="cw-note-input"
          />
        </div>
      )}

      {activeItems.length > 0 && (
        <div className="cw-section-card">
          <div className="cw-card-lbl">รูปถ่ายหลักฐาน (ไม่บังคับ)</div>
          <PhotoCapture
            kind="pick"
            photos={photos}
            onChange={setPhotos}
            onBusyChange={setPhotoBusy}
            onZoom={onZoom}
            onToast={onToast}
          />
        </div>
      )}

      <div className="cw-bottom-actions">
        {onCancel && (
          <button
            type="button"
            className="cw-back-pill"
            disabled={busy || photoBusy}
            onClick={onCancel}
          >
            ยกเลิก
          </button>
        )}
        <button
          type="button"
          className="cw-green-pill"
          disabled={busy || photoBusy || cartLines.length === 0}
          onClick={() => setStep('review')}
        >
          {photoBusy
            ? 'กำลังอัปโหลดรูป...'
            : cartLines.length > 0
              ? `✓ ตรวจสอบ (${cartLines.length} รายการ) ›`
              : '✓ ตรวจสอบ ›'}
        </button>
      </div>
    </div>
  );
}

export function ConsumableWithdrawReceiptModal({
  summary,
  showPrices = false,
  onClose,
}: {
  summary: ConsumableReceiptSummary;
  showPrices?: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      title="✓ เบิกวัสดุสิ้นเปลืองสำเร็จ"
      color="linear-gradient(135deg, #16a34a, #15803d)"
      maxWidth="520px"
      onClose={onClose}
    >
      <div style={{ textAlign: 'center', marginBottom: 14 }}>
        <div style={{ fontSize: 44, fontWeight: 800, color: '#15803d', lineHeight: 1 }}>✓</div>
        <div style={{ fontSize: 21, fontWeight: 800, color: '#15803d', marginTop: 6 }}>
          {summary.offlineWarn ? 'บันทึกคิวออฟไลน์แล้ว' : 'บันทึกการเบิกเรียบร้อย'}
        </div>
        {summary.reqId && (
          <div className="muted" style={{ fontSize: 14, marginTop: 4 }}>
            เลขใบเบิก: <b style={{ color: '#9a3412' }}>{summary.reqId}</b>
          </div>
        )}
      </div>

      {summary.offlineWarn && (
        <div className="warn" style={{ fontSize: 13.5, padding: '8px 12px', marginBottom: 10 }}>
          {summary.offlineWarn}
        </div>
      )}

      <div
        className="card"
        style={{ boxShadow: 'none', background: '#f8fafc', padding: '12px 14px', marginBottom: 10 }}
      >
        <div className="muted" style={{ fontSize: 13, marginBottom: 4 }}>
          คลังที่เบิก
        </div>
        <b style={{ fontSize: 17 }}>{summary.warehouseName}</b>
        {summary.vehicleLabel && (
          <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
            รถขนส่ง: {summary.vehicleLabel}
          </div>
        )}
      </div>

      <div
        style={{
          borderRadius: 12,
          border: '1.5px solid #fde68a',
          background: '#fffbeb',
          padding: '10px 14px',
          marginBottom: 10,
        }}
      >
        <div style={{ fontWeight: 800, color: '#9a3412', marginBottom: 6 }}>
          สรุปรายการที่เบิก ({summary.items.length} รายการ):
        </div>
        {summary.items.map((item, idx) => (
          <div
            key={idx}
            className="row sp"
            style={{ fontSize: 15, padding: '4px 0', gap: 8 }}
          >
            <span>• {item.name}</span>
            <b>
              {item.qty.toLocaleString('en-US')} {item.unit}
              {showPrices ? ` · ฿${fmtMoney(item.lineTotal)}` : ''}
            </b>
          </div>
        ))}
        {showPrices && (
          <div
            className="row sp"
            style={{ marginTop: 8, borderTop: '1px solid #fde68a', paddingTop: 8 }}
          >
            <b>รวมมูลค่าทั้งหมด</b>
            <b style={{ color: '#b45309', fontSize: 20 }}>฿{fmtMoney(summary.totalAmount)}</b>
          </div>
        )}
      </div>

      {summary.note && (
        <div className="warn" style={{ fontSize: 14, padding: '8px 12px', marginBottom: 10 }}>
          หมายเหตุ: {summary.note}
        </div>
      )}

      <div className="row" style={{ gap: 8, justifyContent: 'center', marginTop: 12 }}>
        <button
          type="button"
          className="cw-green-pill"
          style={{ minWidth: 180 }}
          onClick={onClose}
        >
          ✓ เสร็จสิ้น
        </button>
      </div>
    </Modal>
  );
}
