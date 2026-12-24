import { useEffect, useState } from 'react';
import {
  MOVEMENT_TAB_LABELS,
  STOCK_CARD_COLORS,
  resolveTypeBucketLabels,
  type BasketTypeDto,
  type BucketLabelsMap,
  type MovementDto,
  type MovementTabFilter,
  type Role,
  type SystemSettingsDto,
  type UserPublic,
  type WarehouseDto,
} from '@shared/types';
import { api, type StockCardDto } from '../lib/api';
import {
  bangkokYmd,
  buildA4StockReportHtml,
  exportStockJpeg,
  triggerPrintHtml,
} from '../lib/export';
import { BasketTypeBreakdown } from './BasketTypeBreakdown';
import { Modal } from './Modal';
import { StackedCratesSvg, StaffHeroWarehouseSvg } from './Illustrations';

const PILL_STYLES: Record<keyof typeof STOCK_CARD_COLORS, { bg: string; icon: string; textColor?: string }> = {
  title: { bg: '#4a90d9', icon: '🧺' },
  date: { bg: '#dbeafe', icon: '📅' },
  total: { bg: 'linear-gradient(90deg, #bbf7d0, #86efac)', icon: '🧺' },
  inUse: { bg: 'linear-gradient(90deg, #fed7aa, #fdba74)', icon: '✅' },
  empty: { bg: 'linear-gradient(90deg, #bae6fd, #7dd3fc)', icon: '⏳' },
  damaged: { bg: 'linear-gradient(90deg, #fef08a, #fde047)', icon: '⚠️', textColor: '#b91c1c' },
  destroy: { bg: 'linear-gradient(90deg, #e2e8f0, #cbd5e1)', icon: '🗑️' },
  transit: { bg: 'linear-gradient(90deg, #ddd6fe, #c4b5fd)', icon: '🚚' },
  review: { bg: 'linear-gradient(90deg, #fef3c7, #fde68a)', icon: '🔍' },
};

export function StockCardPreview({
  card,
  bucketLabels,
  bw = false,
}: {
  card: StockCardDto;
  bucketLabels: BucketLabelsMap;
  bw?: boolean;
}) {
  return (
    <div className={`stock-card-modern rc${bw ? ' bw' : ''}`}>
      <div className="stock-card-head">
        <StackedCratesSvg color="both" size={50} />
        <div className="stock-card-title">สต๊อกวัสดุหมุนเวียน {card.name}</div>
      </div>
      <div style={{ textAlign: 'center' }}>
        <span className="stock-card-date">📅 วันที่ {card.date}</span>
      </div>
      {card.rows.map((r) => {
        const st = PILL_STYLES[r.key];
        return (
          <div
            key={r.label}
            className={`stock-pill-row${r.key === 'total' ? ' is-total' : ''}`}
            style={{ background: st.bg }}
          >
            <div className="stock-pill-left">
              <span>{st.icon}</span>
              <span>{r.label}</span>
            </div>
            <div className="stock-pill-right" style={{ color: st.textColor || '#0f172a' }}>
              {r.value.toLocaleString('en-US')}
            </div>
          </div>
        );
      })}
      {card.perType && card.perType.length > 0 && (
        <div style={{ marginTop: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 800, color: '#1e3a8a', marginBottom: 4 }}>
            แยกตามประเภท
          </div>
          <BasketTypeBreakdown rows={card.perType} bucketLabels={bucketLabels} variant="light" />
        </div>
      )}
    </div>
  );
}

export function ExportModal({
  user,
  settings,
  warehouses,
  basketTypes,
  initialWh,
  initialBasketTypeId = 'all',
  initialActorName = 'all',
  locked,
  dateFrom,
  dateTo,
  initialTab = 'all',
  onClose,
  onToast,
}: {
  user: UserPublic;
  settings: SystemSettingsDto;
  warehouses: WarehouseDto[];
  basketTypes: BasketTypeDto[];
  initialWh: string;
  initialBasketTypeId?: string;
  initialActorName?: string;
  locked: boolean;
  dateFrom?: string;
  dateTo?: string;
  initialTab?: MovementTabFilter;
  onClose: () => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const isStaff = user.role === 'staff';
  const isBranchManager = user.role === 'manager' && Boolean(user.warehouseId);
  const staffActiveWh = isStaff
    ? (settings.staffCanSwitchWarehouse ? user.lastWarehouseId || user.warehouseId : user.warehouseId) || ''
    : '';
  const forcedWh = staffActiveWh || (isBranchManager ? user.warehouseId || '' : '');
  const effectiveLocked = locked || isStaff || isBranchManager;
  const safeInitWh =
    forcedWh ||
    (initialWh === 'all' || warehouses.some((w) => w.id === initialWh)
      ? initialWh
      : isStaff || isBranchManager
        ? warehouses[0]?.id || ''
        : 'all');
  const safeInitBt =
    !initialBasketTypeId || initialBasketTypeId === 'all' || basketTypes.some((b) => b.id === initialBasketTypeId)
      ? initialBasketTypeId || 'all'
      : 'all';
  const [selectedWh, setSelectedWh] = useState<string>(safeInitWh);
  const [selectedBtId, setSelectedBtId] = useState<string>(safeInitBt);
  const [actorFilter, setActorFilter] = useState<string>(initialActorName || 'all');
  const [fromVal, setFromVal] = useState(dateFrom || '');
  const [toVal, setToVal] = useState(dateTo || '');
  const [tabVal, setTabVal] = useState<MovementTabFilter>(initialTab);
  const [cards, setCards] = useState<StockCardDto[]>([]);
  const [movements, setMovements] = useState<MovementDto[]>([]);
  const [previewIdx, setPreviewIdx] = useState(0);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [bwMode, setBwMode] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setPreviewLoading(true);
    setPreviewIdx(0);
    setCards([]);
    setMovements([]);
    api
      .getStockReportData({
        warehouse: selectedWh || 'all',
        basketTypeId: selectedBtId,
        actorName: actorFilter,
        tab: tabVal,
        from: fromVal || undefined,
        to: toVal || undefined,
      })
      .then((res) => {
        if (!active) return;
        setCards(res.cards);
        setMovements(res.movements);
      })
      .catch((e) => {
        if (!active) return;
        onToast(e instanceof Error ? e.message : 'โหลดข้อมูลรายงานไม่สำเร็จ', true);
      })
      .finally(() => {
        if (active) setPreviewLoading(false);
      });
    return () => {
      active = false;
    };
  }, [selectedWh, selectedBtId, actorFilter, tabVal, fromVal, toVal]);

  const basketTypeLabel =
    selectedBtId === 'all'
      ? 'ทุกประเภท'
      : basketTypes.find((b) => b.id === selectedBtId)?.name || selectedBtId;

  const scopeName =
    selectedWh === 'all' ? 'ทุกคลังสินค้า' : warehouses.find((w) => w.id === selectedWh)?.name || selectedWh;

  const canFullFormats: Role[] = ['manager', 'admin'];
  const isManagerOrAdmin = canFullFormats.includes(user.role);
  const singleType =
    selectedBtId !== 'all'
      ? basketTypes.find((b) => b.id === selectedBtId) || null
      : basketTypes.length === 1
        ? basketTypes[0]
        : null;
  const bucketLabels = resolveTypeBucketLabels(singleType, settings?.bucketLabels);

  const handleExport = async (mode: 'xlsx' | 'pdf' | 'jpg' | 'card') => {
    setBusy(true);
    try {
      if (mode === 'xlsx') {
        const q = new URLSearchParams({ format: 'xlsx', warehouse: selectedWh || 'all' });
        if (selectedBtId && selectedBtId !== 'all') q.set('basketTypeId', selectedBtId);
        if (actorFilter && actorFilter !== 'all') q.set('actorName', actorFilter);
        if (tabVal !== 'all') q.set('tab', tabVal);
        if (fromVal) q.set('from', fromVal);
        if (toVal) q.set('to', toVal);
        if (bwMode) q.set('bw', '1');
        const res = await fetch(`/api/reports/stock?${q.toString()}`, { credentials: 'include' });
        if (!res.ok) {
          const errJson = await res.json().catch(() => null);
          throw new Error((errJson && typeof errJson.error === 'string' && errJson.error) || 'ส่งออก Excel ไม่สำเร็จ');
        }
        const blob = await res.blob();
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `ac-basket-report${bwMode ? '-BW' : ''}-${bangkokYmd()}.xlsx`;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
          URL.revokeObjectURL(a.href);
          a.remove();
        }, 500);
        onToast(
          bwMode
            ? 'ส่งออก Excel (.xlsx) ขาวดำทางการ พร้อมสูตรคำนวณอัตโนมัติแล้ว'
            : 'ส่งออก Excel (.xlsx) พร้อมสูตรคำนวณอัตโนมัติแล้ว',
        );
        return;
      }

      const fresh = await api.getStockReportData({
        warehouse: selectedWh || 'all',
        basketTypeId: selectedBtId,
        actorName: actorFilter,
        tab: tabVal,
        from: fromVal || undefined,
        to: toVal || undefined,
      });
      const activeCards = fresh.cards;
      const activeMoves = fresh.movements;
      setCards(activeCards);
      setMovements(activeMoves);

      if (mode === 'jpg' || mode === 'card') {
        await exportStockJpeg(activeCards, mode === 'jpg' ? activeMoves : null, user.name, bwMode, {
          dateFrom: fromVal || undefined,
          dateTo: toVal || undefined,
          tab: tabVal,
          basketTypeLabel,
          bucketLabels,
        });
        const bwSuffix = bwMode ? ' (ขาวดำทางการ)' : '';
        onToast(
          mode === 'jpg'
            ? `ส่งออกรูปภาพรายงาน${bwSuffix} แล้ว`
            : `ส่งออกใบสรุปสต๊อก${bwSuffix} แล้ว`,
        );
        return;
      }

      if (mode === 'pdf') {
        const html = buildA4StockReportHtml(activeCards, activeMoves, {
          scopeName,
          actorName: user.name,
          dateFrom: fromVal || undefined,
          dateTo: toVal || undefined,
          tab: tabVal,
          basketTypeLabel,
          bucketLabels,
          bw: bwMode,
        });
        await triggerPrintHtml(html);
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ส่งออกไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const activeCard = cards[previewIdx] || cards[0];

  return (
    <Modal
      title="📋 ส่งออกรายงานวัสดุหมุนเวียน"
      color="linear-gradient(135deg, #1d4ed8 0%, #1e40af 58%, #0f296b 100%)"
      headerArt={<StaffHeroWarehouseSvg width={104} height={60} />}
      maxWidth="580px"
      onClose={onClose}
    >
      <div className="export-filter-box">
        <div className="export-filter-row">
          <span className="export-filter-lbl">🏭 {effectiveLocked ? 'คลัง' : 'เลือกคลัง'}</span>
          <select
            value={selectedWh}
            disabled={effectiveLocked}
            onChange={(e) => setSelectedWh(e.target.value)}
            className="export-select"
          >
            {((!isStaff && !isBranchManager && !effectiveLocked) || selectedWh === 'all') && (
              <option value="all">ทุกคลังสินค้า</option>
            )}
            {warehouses
              .filter((w) => !forcedWh || w.id === forcedWh)
              .map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
          </select>
        </div>

        {basketTypes.length > 1 && (
          <div className="export-filter-row" style={{ marginTop: 8 }}>
            <span className="export-filter-lbl">🧺 ประเภทวัสดุ</span>
            <select
              aria-label="เลือกประเภทที่จะส่งออก"
              value={selectedBtId}
              onChange={(e) => setSelectedBtId(e.target.value)}
              className="export-select"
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

        <div className="export-dates-row">
          <label className="export-date-item">
            <span>จากวันที่</span>
            <input type="date" value={fromVal} onChange={(e) => setFromVal(e.target.value)} />
          </label>
          <label className="export-date-item">
            <span>ถึงวันที่</span>
            <input type="date" value={toVal} onChange={(e) => setToVal(e.target.value)} />
          </label>
        </div>

        <div className="export-filter-row" style={{ marginTop: 8 }}>
          <span className="export-filter-lbl">🗂️ ประเภทความเคลื่อนไหว</span>
          <select
            aria-label="ประเภทความเคลื่อนไหว"
            value={tabVal}
            onChange={(e) => setTabVal(e.target.value as MovementTabFilter)}
            className="export-select"
          >
            {(Object.keys(MOVEMENT_TAB_LABELS) as MovementTabFilter[]).map((k) => (
              <option key={k} value={k}>
                {MOVEMENT_TAB_LABELS[k]}
              </option>
            ))}
          </select>
        </div>

        {actorFilter !== 'all' && (
          <div className="export-filter-row" style={{ marginTop: 8 }}>
            <span className="export-filter-lbl">👤 ผู้ดำเนินการ</span>
            <div className="row" style={{ gap: 8, alignItems: 'center' }}>
              <b>{actorFilter}</b>
              <button
                type="button"
                className="hist-clear-btn"
                onClick={() => setActorFilter('all')}
              >
                แสดงทุกคน
              </button>
            </div>
          </div>
        )}

        <div className="export-theme-row">
          <span className="export-filter-lbl">🖨️ รูปแบบเอกสาร</span>
          <div className="export-theme-seg" role="group" aria-label="เลือกรูปแบบสีหรือขาวดำทางการ">
            <button
              type="button"
              className={`export-theme-btn${!bwMode ? ' active' : ''}`}
              onClick={() => setBwMode(false)}
            >
              🎨 รูปแบบสีมาตรฐาน
            </button>
            <button
              type="button"
              className={`export-theme-btn bw${bwMode ? ' active' : ''}`}
              onClick={() => setBwMode(true)}
            >
              🖨️ รูปแบบขาวดำ (เอกสารทางการ)
            </button>
          </div>
        </div>
      </div>

      <div className={`grid g2 export-btn-grid${bwMode ? ' bw' : ''}`}>
        {isManagerOrAdmin && (
          <>
            <button
              type="button"
              className="export-fmt-btn export-fmt-green"
              disabled={busy}
              onClick={() => void handleExport('xlsx')}
            >
              <span className="export-fmt-title">📊 Excel (.xlsx)</span>
              <span className="export-fmt-sub">
                {bwMode ? 'ขาวดำทางการ · ไทยสารบัญ · สูตรคำนวณ' : 'ไทยสารบัญ · สูตรคำนวณอัตโนมัติ'}
              </span>
            </button>
            <button
              type="button"
              className="export-fmt-btn export-fmt-red"
              disabled={busy}
              onClick={() => void handleExport('pdf')}
            >
              <span className="export-fmt-title">📄 PDF (พิมพ์)</span>
              <span className="export-fmt-sub">
                {bwMode ? 'ขาวดำกรอบคู่ทางการ พร้อมลงนาม 3 ฝ่าย' : 'แบบฟอร์มกรอบทางการ พร้อมลงนาม 3 ฝ่าย'}
              </span>
            </button>
          </>
        )}
        <button
          type="button"
          className="export-fmt-btn export-fmt-blue"
          disabled={busy}
          onClick={() => void handleExport('jpg')}
        >
          <span className="export-fmt-title">🖼️ JPEG (รายงานทั้งหมด)</span>
          <span className="export-fmt-sub">
            {bwMode ? 'เอกสารภาพขาวดำครบตาราง' : 'เอกสารภาพครบตาราง'}
          </span>
        </button>
        <button
          type="button"
          className="export-fmt-btn export-fmt-orange"
          disabled={busy}
          onClick={() => void handleExport('card')}
        >
          <span className="export-fmt-title">🧾 รูปสต๊อกวัสดุหมุนเวียน (แบบสรุป)</span>
          <span className="export-fmt-sub">
            {bwMode ? 'ใบสรุปสต๊อกขาวดำ พร้อมพิมพ์หรือส่งต่อ' : 'ใบสรุปสต๊อก พร้อมพิมพ์หรือส่งต่อ'}
          </span>
        </button>
      </div>

      <div className="export-edit-bar">
        <span className="export-edit-heading">ตัวอย่างยอดสต๊อก (ข้อมูลจริงจากระบบ)</span>
      </div>

      {cards.length > 1 && (
        <div className="export-wh-chips">
          {cards.map((c, idx) => (
            <button
              type="button"
              key={c.name}
              className={`export-wh-chip${previewIdx === idx ? ' active' : ''}`}
              onClick={() => setPreviewIdx(idx)}
            >
              {c.name}
            </button>
          ))}
        </div>
      )}

      {previewLoading ? (
        <div className="muted" style={{ textAlign: 'center', padding: 20 }}>
          กำลังโหลดตัวอย่างรายงาน...
        </div>
      ) : (
        activeCard && <StockCardPreview card={activeCard} bucketLabels={bucketLabels} bw={bwMode} />
      )}
    </Modal>
  );
}
