import { useEffect, useRef, useState } from 'react';
import {
  BUCKETS,
  BUCKET_COLORS,
  resolveTypeBucketLabels,
  type BasketTypeDto,
  type Bucket,
  type MovementDto,
  type MovementTabFilter,
  type SystemSettingsDto,
  type TotalsDto,
  type UserPublic,
  type WarehouseDto,
} from '@shared/types';
import { ApiError, api } from '../lib/api';
import { resolveWarehouseTheme } from '../lib/warehouseTheme';
import { BasketTypeBreakdown } from '../components/BasketTypeBreakdown';
import { MovementTable } from '../components/TransferViews';
import {
  DashCardWarehouseIconSvg,
  DashChartIconSvg,
  DashDeliveryTruckSvg,
  DashKpiIconSvg,
  DashLegendIconSvg,
  DashMiniTruckIconSvg,
  DashRefreshIconSvg,
  DashWarehouseCratesSvg,
  DashWarehouseHeaderIconSvg,
  type DashKpiIconKind,
} from '../components/Illustrations';

function formatNum(n: number) {
  return n.toLocaleString('en-US');
}

type KpiVariant = 'total' | 'inUse' | 'empty' | 'damaged' | 'destroy' | 'transit' | 'review';

function DashKpiCard({
  label,
  value,
  kind,
  variant,
  spanWide,
  onClick,
}: {
  label: string;
  value: number;
  kind: DashKpiIconKind;
  variant: KpiVariant;
  spanWide?: boolean;
  onClick?: () => void;
}) {
  const cls = `dash-kpi-card dash-kpi-${variant}${spanWide ? ' dash-kpi-wide' : ''}${onClick ? ' clickable' : ''}`;
  if (onClick) {
    return (
      <button type="button" className={cls} onClick={onClick}>
        <div className="dash-kpi-icon">
          <DashKpiIconSvg kind={kind} size={38} />
        </div>
        <div className="dash-kpi-body">
          <b className="dash-kpi-num">{formatNum(value)}</b>
          <span className="dash-kpi-label">{label}</span>
        </div>
      </button>
    );
  }
  return (
    <div className={cls}>
      <div className="dash-kpi-icon">
        <DashKpiIconSvg kind={kind} size={38} />
      </div>
      <div className="dash-kpi-body">
        <b className="dash-kpi-num">{formatNum(value)}</b>
        <span className="dash-kpi-label">{label}</span>
      </div>
    </div>
  );
}

export function ManagerDashPage({
  user,
  settings,
  totals,
  warehouses,
  basketTypes,
  selectedBasketTypeId,
  refreshKey = 0,
  onSelectBasketType,
  onNavigate,
  onOpenWarehouse,
  onOpenExport,
  onRefresh,
  onToast,
}: {
  user: UserPublic;
  settings?: SystemSettingsDto | null;
  totals: TotalsDto;
  warehouses: WarehouseDto[];
  basketTypes: BasketTypeDto[];
  selectedBasketTypeId: string;
  refreshKey?: number;
  onSelectBasketType: (basketTypeId: string) => void;
  onNavigate: (tab: string) => void;
  onOpenWarehouse: (whId: string) => void;
  onOpenExport: (whId?: string, lock?: boolean, basketTypeId?: string) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [refreshing, setRefreshing] = useState(false);
  const [filteredState, setFilteredState] = useState<{
    typeId: string;
    totals: TotalsDto | null;
    warehouses: WarehouseDto[];
  } | null>(null);

  const isBranchManager = user.role === 'manager' && Boolean(user.warehouseId);
  const isTypeFiltered =
    selectedBasketTypeId !== 'all' && basketTypes.some((b) => b.id === selectedBasketTypeId);
  const activeBtObj = isTypeFiltered
    ? basketTypes.find((b) => b.id === selectedBasketTypeId) || null
    : basketTypes.length === 1
      ? basketTypes[0]
      : null;
  const bucketLabels = resolveTypeBucketLabels(activeBtObj, settings?.bucketLabels);

  useEffect(() => {
    if (!isTypeFiltered) {
      setFilteredState(null);
      return;
    }
    let active = true;
    api
      .getDashboardSummary(selectedBasketTypeId)
      .then((res) => {
        if (!active) return;
        setFilteredState({
          typeId: selectedBasketTypeId,
          totals: res.totals,
          warehouses: res.warehouses,
        });
      })
      .catch((e) => {
        if (!active) return;
        onToast(e instanceof Error ? e.message : 'โหลดสรุปตามประเภทไม่สำเร็จ', true);
      });
    return () => {
      active = false;
    };
  }, [isTypeFiltered, selectedBasketTypeId, refreshKey]);

  const matchedFiltered =
    isTypeFiltered && filteredState?.typeId === selectedBasketTypeId ? filteredState : null;
  const fallbackFiltered = (() => {
    if (!isTypeFiltered || (matchedFiltered && matchedFiltered.totals)) return null;
    const fWarehouses = warehouses.map((w) => {
      const bt = w.byType?.find((b) => b.basketTypeId === selectedBasketTypeId);
      const inUse = bt?.inUse ?? 0;
      const empty = bt?.empty ?? 0;
      const damaged = bt?.damaged ?? 0;
      const destroy = bt?.destroy ?? 0;
      return {
        ...w,
        inUse,
        empty,
        damaged,
        destroy,
        total: bt?.total ?? 0,
        byType: bt ? [bt] : [],
      };
    });
    const inUse = fWarehouses.reduce((s, w) => s + w.inUse, 0);
    const empty = fWarehouses.reduce((s, w) => s + w.empty, 0);
    const damaged = fWarehouses.reduce((s, w) => s + w.damaged, 0);
    const destroy = fWarehouses.reduce((s, w) => s + w.destroy, 0);
    return {
      totals: {
        inUse,
        empty,
        damaged,
        destroy,
        transit: 0,
        review: 0,
        total: inUse + empty + damaged + destroy,
        pendingReceiveCount: totals.pendingReceiveCount,
        diffCount: totals.diffCount,
      } satisfies TotalsDto,
      warehouses: fWarehouses,
    };
  })();

  const activeTotals = isTypeFiltered
    ? matchedFiltered?.totals || fallbackFiltered!.totals
    : totals;
  const sourceWarehouses = isTypeFiltered
    ? matchedFiltered?.warehouses || fallbackFiltered!.warehouses
    : warehouses;
  const visibleWarehouses = isBranchManager
    ? sourceWarehouses.filter((w) => w.id === user.warehouseId)
    : sourceWarehouses;
  const exportScopeWh = (isBranchManager && (user.warehouseId || visibleWarehouses[0]?.id)) || 'all';

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await onRefresh();
      onToast('อัปเดตข้อมูลล่าสุดเรียบร้อยแล้ว');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'อัปเดตข้อมูลไม่สำเร็จ', true);
    } finally {
      setTimeout(() => setRefreshing(false), 320);
    }
  };

  return (
    <div className="dash-page">
      {/* Title & Action Pills */}
      <div className="dash-title-bar noprint">
        <div className="dash-title-left">
          <DashChartIconSvg size={28} />
          <h1>
            {isBranchManager
              ? `ภาพรวม${visibleWarehouses[0]?.name ? ` — ${visibleWarehouses[0].name}` : 'คลังที่รับผิดชอบ'}`
              : 'ภาพรวมทุกคลัง'}
          </h1>
        </div>
        <div className="dash-title-actions">
          <button type="button" className="dash-pill-btn primary" onClick={() => onNavigate('whs')}>
            {isBranchManager ? (
              '⚙️ ตั้งค่า / ปรับยอดคลัง'
            ) : (
              <>
                <span className="dash-pill-plus">＋</span> เพิ่ม/แก้ไข/ปรับยอดคลัง
              </>
            )}
          </button>
          <button
            type="button"
            className="dash-pill-btn white"
            disabled={refreshing}
            onClick={() => void handleRefresh()}
          >
            <DashRefreshIconSvg size={16} spinning={refreshing} />
            <span>{refreshing ? 'กำลังอัปเดต...' : 'อัปเดตข้อมูล'}</span>
          </button>
          <button
            type="button"
            className="dash-pill-btn soft"
            onClick={() => onOpenExport(exportScopeWh, isBranchManager, selectedBasketTypeId)}
          >
            ⬇ ส่งออกรายงาน
          </button>
        </div>
      </div>

      {basketTypes.length > 1 && (
        <div
          className="hist-filter-bar noprint"
          style={{ marginBottom: 12, padding: '8px 12px', justifyContent: 'flex-start', gap: 8 }}
        >
          <span style={{ fontWeight: 800, color: '#1e3a8a', fontSize: 14 }}>🧺 ประเภทวัสดุ:</span>
          <div className="hist-tabs-group">
            <button
              type="button"
              className={`hist-tab-pill${!isTypeFiltered ? ' active' : ''}`}
              onClick={() => onSelectBasketType('all')}
            >
              ทุกประเภท
            </button>
            {basketTypes.map((bt) => (
              <button
                key={bt.id}
                type="button"
                className={`hist-tab-pill${selectedBasketTypeId === bt.id ? ' active' : ''}`}
                style={
                  selectedBasketTypeId === bt.id
                    ? { background: bt.colorHex, borderColor: bt.colorHex, color: '#fff' }
                    : undefined
                }
                onClick={() => onSelectBasketType(bt.id)}
              >
                <span
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 99,
                    background: selectedBasketTypeId === bt.id ? '#fff' : bt.colorHex,
                    display: 'inline-block',
                  }}
                />
                <span>{bt.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Alerts (preserve exact navigation) */}
      {activeTotals.pendingReceiveCount > 0 && (
        <button
          type="button"
          className="dash-alert dash-alert-purple"
          onClick={() => onNavigate('jobs')}
        >
          <span>
            📥 ขนส่งแจ้งส่งมอบ {activeTotals.pendingReceiveCount} รายการ รอรับเข้าคลัง — คลิกเพื่อดูรายละเอียด
          </span>
          <span className="dash-alert-arrow">›</span>
        </button>
      )}
      {activeTotals.diffCount > 0 && (
        <button
          type="button"
          className="dash-alert dash-alert-red"
          onClick={() => onNavigate('diffs')}
        >
          <span>
            ⚠️ มีรายการวัสดุหาย {activeTotals.diffCount} รายการ รอตรวจสอบ ({formatNum(activeTotals.review)}) — คลิกเพื่อดูรายละเอียด
          </span>
          <span className="dash-alert-arrow">›</span>
        </button>
      )}

      {/* Top KPI Row */}
      <div className="dash-kpi-grid">
        <DashKpiCard label="วัสดุทั้งหมด" value={activeTotals.total} kind="total" variant="total" />
        <DashKpiCard label={bucketLabels.inUse} value={activeTotals.inUse} kind="inUse" variant="inUse" />
        <DashKpiCard label={bucketLabels.empty} value={activeTotals.empty} kind="empty" variant="empty" />
        <DashKpiCard
          label={bucketLabels.damaged}
          value={activeTotals.damaged}
          kind="damaged"
          variant="damaged"
        />
        <DashKpiCard
          label={bucketLabels.destroy}
          value={activeTotals.destroy}
          kind="destroy"
          variant="destroy"
        />
        <DashKpiCard
          label="ระหว่างขนส่ง"
          value={activeTotals.transit}
          kind="transit"
          variant="transit"
          onClick={() => onNavigate('jobs')}
        />
        <DashKpiCard
          label="รอตรวจสอบ (วัสดุหาย)"
          value={activeTotals.review}
          kind="review"
          variant="review"
          spanWide
          onClick={() => onNavigate('diffs')}
        />
      </div>

      {/* Section Heading: Warehouses */}
      <div className="dash-section-head">
        <DashWarehouseHeaderIconSvg size={28} />
        <h2>{isBranchManager ? 'คลังที่รับผิดชอบ และระหว่างจัดส่ง' : 'คลังทั้งหมด'}</h2>
        <span className="dash-section-sub">
          {isBranchManager
            ? 'แสดงเฉพาะคลังที่รับผิดชอบและรายการระหว่างขนส่ง · คลิกเพื่อดูรายละเอียด'
            : 'แสดงสรุปข้อมูลรายคลัง · คลิกเพื่อดูรายละเอียด'}
        </span>
      </div>

      {/* Warehouse Gradient Cards Grid */}
      <div className="dash-wh-grid">
        {visibleWarehouses.map((w) => {
          const denom = w.total || 1;
          const theme = resolveWarehouseTheme(w.colorHex);
          const segments: { key: Bucket; qty: number; bg: string; ink: string }[] = [
            { key: 'inUse', qty: w.inUse, bg: theme.barInUse, ink: '#ffffff' },
            { key: 'empty', qty: w.empty, bg: theme.barEmpty, ink: theme.barEmptyInk },
            { key: 'damaged', qty: w.damaged, bg: BUCKET_COLORS.damaged, ink: '#ffffff' },
            { key: 'destroy', qty: w.destroy, bg: BUCKET_COLORS.destroy, ink: '#ffffff' },
          ];
          const typeRows = (w.byType || [])
            .filter(
              (bt) =>
                (!isTypeFiltered || bt.basketTypeId === selectedBasketTypeId) &&
                (bt.total > 0 || isTypeFiltered || (w.byType?.length ?? 0) === 1),
            )
            .map((bt) => ({
              basketTypeId: bt.basketTypeId,
              basketTypeName: bt.basketTypeName,
              colorHex: bt.basketTypeColor,
              inUse: bt.inUse,
              empty: bt.empty,
              damaged: bt.damaged,
              destroy: bt.destroy,
              total: bt.total,
              bucketLabels: bt.bucketLabels ?? null,
            }));
          return (
            <div
              role="button"
              tabIndex={0}
              key={w.id}
              className="dash-wh-card"
              onClick={() => onOpenWarehouse(w.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenWarehouse(w.id);
                }
              }}
              style={{ background: theme.gradient, boxShadow: theme.shadow }}
            >
              <div className="dash-wh-top">
                <div className="dash-wh-name-wrap">
                  <DashCardWarehouseIconSvg size={24} />
                  <span className="dash-wh-name">{w.name}</span>
                </div>
                <span className="dash-wh-chev" aria-hidden="true">
                  ›
                </span>
              </div>

              <div className="dash-wh-hero">
                <div className="dash-wh-total">
                  <b>{formatNum(w.total)}</b>
                </div>
                <DashWarehouseCratesSvg variant={theme.crates} />
              </div>

              <div className="dash-wh-bar" role="img" aria-label={`สัดส่วนวัสดุ ${w.name}`}>
                {segments.map((seg) => {
                  if (seg.qty <= 0) return null;
                  const pct = (seg.qty / denom) * 100;
                  return (
                    <div
                      key={seg.key}
                      className="dash-wh-bar-seg"
                      style={{ width: `${pct}%`, background: seg.bg, color: seg.ink }}
                      title={`${bucketLabels[seg.key]} ${formatNum(seg.qty)}`}
                    >
                      {pct >= 11 ? formatNum(seg.qty) : ''}
                    </div>
                  );
                })}
              </div>

              <div className="dash-wh-legend">
                {BUCKETS.map((b) => (
                  <span key={b} className="dash-wh-legend-item">
                    <DashLegendIconSvg kind={b} size={17} />
                    <span>
                      {bucketLabels[b]} <b>{formatNum(w[b])}</b>
                    </span>
                  </span>
                ))}
              </div>

              {typeRows.length > 0 && (
                <BasketTypeBreakdown
                  rows={typeRows}
                  bucketLabels={bucketLabels}
                  variant="glass"
                  showSingleType
                  title="รายการวัสดุในคลัง"
                  onSelectType={!isTypeFiltered && basketTypes.length > 1 ? onSelectBasketType : undefined}
                />
              )}
            </div>
          );
        })}

        {/* In-Transit Dark Slate Card */}
        <button type="button" className="dash-wh-card dash-transit-card" onClick={() => onNavigate('jobs')}>
          <div className="dash-wh-top">
            <div className="dash-wh-name-wrap">
              <DashMiniTruckIconSvg size={25} />
              <span className="dash-wh-name">ระหว่างขนส่ง</span>
            </div>
            <span className="dash-wh-chev" aria-hidden="true">
              ›
            </span>
          </div>

          <div className="dash-wh-hero dash-transit-hero">
            <div className="dash-wh-total">
              <b>{formatNum(activeTotals.transit)}</b>
            </div>
            <DashDeliveryTruckSvg />
          </div>

          <div className="dash-transit-foot">
            <span className="dash-transit-foot-icon" aria-hidden="true">
              ⏳
            </span>
            <span>
              รอตรวจสอบ (วัสดุหาย) <b>{formatNum(activeTotals.review)}</b>
            </span>
          </div>
        </button>
      </div>
    </div>
  );
}

export function WarehouseDetailPage({
  warehouseId,
  settings,
  basketTypes,
  initialBasketTypeId = 'all',
  refreshKey = 0,
  onBack,
  onNavigateDiffs,
  onOpenExport,
  onZoom,
}: {
  warehouseId: string;
  settings?: SystemSettingsDto | null;
  basketTypes: BasketTypeDto[];
  initialBasketTypeId?: string;
  refreshKey?: number;
  onBack: () => void;
  onNavigateDiffs: () => void;
  onOpenExport: (
    whId: string,
    lock: boolean,
    from?: string,
    to?: string,
    tab?: MovementTabFilter,
    basketTypeId?: string,
  ) => void;
  onZoom: (src: string) => void;
}) {
  const [wh, setWh] = useState<WarehouseDto | null>(null);
  const [diffCount, setDiffCount] = useState(0);
  const [tab, setTab] = useState<MovementTabFilter>('all');
  const [selectedBtId, setSelectedBtId] = useState<string>(initialBasketTypeId);
  const [dfrom, setDfrom] = useState('');
  const [dto, setDto] = useState('');
  const [movements, setMovements] = useState<MovementDto[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  const activeBtObj =
    selectedBtId !== 'all'
      ? basketTypes.find((b) => b.id === selectedBtId) || null
      : basketTypes.length === 1
        ? basketTypes[0]
        : null;
  const bucketLabels = resolveTypeBucketLabels(activeBtObj, settings?.bucketLabels);

  useEffect(() => {
    setWh(null);
    setErrorMsg(null);
    let active = true;
    api
      .getWarehouseSummary(warehouseId, selectedBtId)
      .then((res) => {
        if (!active) return;
        setWh(res.warehouse);
        setDiffCount(res.diffCount);
      })
      .catch((e) => {
        if (!active) return;
        if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
          onBack();
          return;
        }
        setErrorMsg(e instanceof Error ? e.message : 'ไม่สามารถโหลดข้อมูลคลังสินค้าได้');
      });
    return () => {
      active = false;
    };
  }, [warehouseId, selectedBtId, refreshKey, retryTick]);

  useEffect(() => {
    setMovements([]);
    let active = true;
    api
      .getMovements({
        warehouseId,
        basketTypeId: selectedBtId,
        tab,
        from: dfrom || undefined,
        to: dto || undefined,
      })
      .then((res) => {
        if (active) setMovements(res.movements);
      })
      .catch(() => {
        if (active) setMovements([]);
      });
    return () => {
      active = false;
    };
  }, [warehouseId, selectedBtId, tab, dfrom, dto, refreshKey, retryTick]);

  if (errorMsg) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 24 }}>
        <div className="warn" style={{ marginBottom: 12 }}>
          ⚠️ {errorMsg}
        </div>
        <div className="row" style={{ gap: 8, justifyContent: 'center' }}>
          <button type="button" className="btn sec sm" onClick={onBack}>
            ‹ ภาพรวม
          </button>
          <button type="button" className="btn sm" onClick={() => setRetryTick((n) => n + 1)}>
            ↻ โหลดซ้ำ
          </button>
        </div>
      </div>
    );
  }

  if (!wh) return <div className="card muted">กำลังโหลดข้อมูลคลัง...</div>;

  return (
    <div>
      <button type="button" className="back noprint" onClick={onBack}>
        ‹ ภาพรวม
      </button>
      <div className="dash-title-left" style={{ marginBottom: 14 }}>
        <DashWarehouseHeaderIconSvg size={28} />
        <h1>{wh.name}</h1>
      </div>

      {basketTypes.length > 1 && (
        <div
          className="hist-filter-bar noprint"
          style={{ marginBottom: 12, padding: '8px 12px', justifyContent: 'flex-start', gap: 8 }}
        >
          <span style={{ fontWeight: 800, color: '#1e3a8a', fontSize: 14 }}>🧺 ประเภทวัสดุ:</span>
          <div className="hist-tabs-group">
            <button
              type="button"
              className={`hist-tab-pill${selectedBtId === 'all' ? ' active' : ''}`}
              onClick={() => setSelectedBtId('all')}
            >
              ทุกประเภท
            </button>
            {basketTypes.map((bt) => (
              <button
                key={bt.id}
                type="button"
                className={`hist-tab-pill${selectedBtId === bt.id ? ' active' : ''}`}
                style={
                  selectedBtId === bt.id
                    ? { background: bt.colorHex, borderColor: bt.colorHex, color: '#fff' }
                    : undefined
                }
                onClick={() => setSelectedBtId(bt.id)}
              >
                {bt.name}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="dash-kpi-grid dash-kpi-detail-grid">
        <DashKpiCard label="รวมในคลัง" value={wh.total} kind="total" variant="total" />
        <DashKpiCard label={bucketLabels.inUse} value={wh.inUse} kind="inUse" variant="inUse" />
        <DashKpiCard label={bucketLabels.empty} value={wh.empty} kind="empty" variant="empty" />
        <DashKpiCard
          label={bucketLabels.damaged}
          value={wh.damaged}
          kind="damaged"
          variant="damaged"
        />
        <DashKpiCard
          label={bucketLabels.destroy}
          value={wh.destroy}
          kind="destroy"
          variant="destroy"
        />
        <DashKpiCard label="กำลังมาถึง" value={wh.incomingQty ?? 0} kind="incoming" variant="transit" />
        <DashKpiCard
          label="กำลังส่งออก"
          value={wh.outgoingQty ?? 0}
          kind="outgoing"
          variant="review"
          spanWide
        />
      </div>

      {selectedBtId === 'all' && basketTypes.length > 1 && (wh.byType?.length ?? 0) > 1 && (
        <div
          className="muted"
          style={{
            marginTop: 14,
            fontSize: 13,
            textAlign: 'center',
            padding: '8px 12px',
            background: '#f8fafc',
            borderRadius: 8,
          }}
        >
          📋 ดูสรุปยอดแยกตามประเภทวัสดุได้ที่แท็บ «รายงาน»
        </div>
      )}

      {diffCount > 0 && (
        <button
          type="button"
          className="dash-alert dash-alert-red"
          style={{ marginTop: 14 }}
          onClick={onNavigateDiffs}
        >
          <span>⚠️ วัสดุหายรอตรวจสอบ {diffCount} รายการ — คลิกเพื่อดูรายละเอียด</span>
          <span className="dash-alert-arrow">›</span>
        </button>
      )}

      <div className="hist-filter-bar noprint" style={{ marginTop: 16 }}>
        <div className="hist-tabs-group">
          {(
            [
              ['all', '🕘 ทั้งหมด'],
              ['out', '📤 ส่งออก'],
              ['in', '📥 รับเข้า'],
              ['lost', '⚠️ วัสดุหาย'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              type="button"
              key={k}
              className={`hist-tab-pill${tab === k ? ' active' : ''}`}
              onClick={() => setTab(k)}
            >
              {lbl}
            </button>
          ))}
        </div>
        <div className="hist-date-group">
          <label className="hist-date-label">
            <span>จากวันที่</span>
            <input type="date" value={dfrom} onChange={(e) => setDfrom(e.target.value)} />
          </label>
          <label className="hist-date-label">
            <span>ถึงวันที่</span>
            <input type="date" value={dto} onChange={(e) => setDto(e.target.value)} />
          </label>
          {(dfrom || dto) && (
            <button
              type="button"
              className="hist-clear-btn"
              onClick={() => {
                setDfrom('');
                setDto('');
              }}
            >
              ล้าง
            </button>
          )}
          <button
            type="button"
            className="dash-pill-btn white"
            onClick={() => onOpenExport(wh.id, true, dfrom, dto, tab, selectedBtId)}
          >
            ⬇ ส่งออก
          </button>
        </div>
      </div>

      <div className="card hist-table-card">
        <MovementTable movements={movements} onZoom={onZoom} />
      </div>
    </div>
  );
}
