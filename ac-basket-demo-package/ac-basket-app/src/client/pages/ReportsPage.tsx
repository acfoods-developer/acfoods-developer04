import { useState } from 'react';
import {
  BUCKETS,
  resolveTypeBucketLabels,
  type BasketTypeDto,
  type Bucket,
  type BucketLabelsMap,
  type StockCardPerTypeRow,
  type SystemSettingsDto,
  type TotalsDto,
  type TransferDto,
  type UserPublic,
  type WarehouseDto,
} from '@shared/types';
import { BasketTypeBreakdown } from '../components/BasketTypeBreakdown';

function bucketAccentColor(b: Bucket): string {
  return { inUse: '#1d4ed8', empty: '#0d9488', damaged: '#dc2626', destroy: '#6b7280' }[b];
}

function bucketAccentBg(b: Bucket): string {
  return { inUse: '#dbeafe', empty: '#ccfbf1', damaged: '#fee2e2', destroy: '#f3f4f6' }[b];
}

export function computeScopedReportSummary({
  visibleWarehouses,
  selectedWhId,
  selectedBtId,
  basketTypes,
  settingsBucketLabels,
  transfers,
  branchScopedWh,
  fallbackTotals,
}: {
  visibleWarehouses: WarehouseDto[];
  selectedWhId: string;
  selectedBtId: string;
  basketTypes: BasketTypeDto[];
  settingsBucketLabels?: BucketLabelsMap;
  transfers?: TransferDto[];
  branchScopedWh: string | null;
  fallbackTotals: TotalsDto;
}) {
  const isTypeFiltered = selectedBtId !== 'all';
  const activeTypeObj = isTypeFiltered
    ? basketTypes.find((b) => b.id === selectedBtId) ?? null
    : basketTypes.length === 1
      ? basketTypes[0]
      : null;
  const bucketLabels = resolveTypeBucketLabels(activeTypeObj, settingsBucketLabels);

  const whPool =
    selectedWhId === 'all' ? visibleWarehouses : visibleWarehouses.filter((w) => w.id === selectedWhId);

  const scopedWarehouses = whPool.map((w) => {
    const byType = w.byType || [];
    if (!isTypeFiltered) {
      return {
        id: w.id,
        name: w.name,
        colorHex: w.colorHex,
        inUse: w.inUse,
        empty: w.empty,
        damaged: w.damaged,
        destroy: w.destroy,
        total: w.total,
        byType,
      };
    }
    const found = byType.find((r) => r.basketTypeId === selectedBtId);
    return {
      id: w.id,
      name: w.name,
      colorHex: w.colorHex,
      inUse: found?.inUse ?? 0,
      empty: found?.empty ?? 0,
      damaged: found?.damaged ?? 0,
      destroy: found?.destroy ?? 0,
      total: found?.total ?? 0,
      byType: found ? [found] : [],
    };
  });

  const typeMap = new Map<string, StockCardPerTypeRow>();
  for (const w of whPool) {
    for (const r of w.byType || []) {
      const acc = typeMap.get(r.basketTypeId) ?? {
        basketTypeId: r.basketTypeId,
        basketTypeName: r.basketTypeName,
        colorHex: r.basketTypeColor,
        inUse: 0,
        empty: 0,
        damaged: 0,
        destroy: 0,
        total: 0,
        bucketLabels: r.bucketLabels ?? null,
      };
      acc.inUse += r.inUse;
      acc.empty += r.empty;
      acc.damaged += r.damaged;
      acc.destroy += r.destroy;
      acc.total += r.total;
      typeMap.set(r.basketTypeId, acc);
    }
  }
  const aggregatedTypes = Array.from(typeMap.values()).sort((a, b) => b.total - a.total);
  const filteredTypes = isTypeFiltered
    ? aggregatedTypes.filter((r) => r.basketTypeId === selectedBtId)
    : aggregatedTypes;

  const scopedTotals = scopedWarehouses.reduce(
    (acc, w) => ({
      inUse: acc.inUse + w.inUse,
      empty: acc.empty + w.empty,
      damaged: acc.damaged + w.damaged,
      destroy: acc.destroy + w.destroy,
      total: acc.total + w.total,
    }),
    { inUse: 0, empty: 0, damaged: 0, destroy: 0, total: 0 },
  );

  const scopeWh = selectedWhId !== 'all' ? selectedWhId : branchScopedWh;
  let transferSummary: {
    pendingReceiveCount: number;
    diffCount: number;
    transitQty: number;
    reviewQty: number;
  };
  if (transfers && (scopeWh !== null || isTypeFiltered)) {
    const tList = isTypeFiltered ? transfers.filter((t) => t.basketTypeId === selectedBtId) : transfers;
    let pendingReceiveCount = 0;
    let diffCount = 0;
    let transitQty = 0;
    let reviewQty = 0;
    for (const t of tList) {
      const touchesSelectedWh =
        selectedWhId === 'all' || t.fromWarehouseId === selectedWhId || t.toWarehouseId === selectedWhId;
      const inDestScope = !scopeWh || t.toWarehouseId === scopeWh;
      if (t.status === 'mgr' && inDestScope) {
        pendingReceiveCount += 1;
      } else if (t.status === 'diff' && inDestScope) {
        diffCount += 1;
        reviewQty += t.pickQty - (t.recvQty ?? 0);
      }
      if (
        (t.status === 'transit' && (selectedWhId === 'all' || touchesSelectedWh || t.toWarehouseId === null)) ||
        (t.status === 'mgr' && (!scopeWh || t.fromWarehouseId === scopeWh || t.toWarehouseId === scopeWh))
      ) {
        transitQty += t.pickQty;
      }
    }
    transferSummary = { pendingReceiveCount, diffCount, transitQty, reviewQty };
  } else {
    transferSummary = {
      pendingReceiveCount: fallbackTotals.pendingReceiveCount,
      diffCount: fallbackTotals.diffCount,
      transitQty: fallbackTotals.transit,
      reviewQty: fallbackTotals.review,
    };
  }

  return {
    bucketLabels,
    scopedWarehouses,
    aggregatedTypes,
    filteredTypes,
    scopedTotals,
    transferSummary,
  };
}

function SummaryKpiCard({
  label,
  value,
  color,
  bg,
}: {
  label: string;
  value: number;
  color: string;
  bg: string;
}) {
  return (
    <div style={{ background: bg, borderRadius: 10, padding: '12px 14px', borderLeft: `4px solid ${color}` }}>
      <div style={{ fontSize: 12.5, color: '#64748b', fontWeight: 600, marginBottom: 4 }}>{label}</div>
      <div style={{ fontSize: 24, fontWeight: 800, color }}>{value.toLocaleString('en-US')}</div>
    </div>
  );
}

function TransportStatCard({
  label,
  value,
  unit,
  color,
  bg,
}: {
  label: string;
  value: number;
  unit: string;
  color: string;
  bg: string;
}) {
  return (
    <div style={{ background: bg, borderRadius: 8, padding: '10px 12px', border: `1px solid ${color}22` }}>
      <div style={{ fontSize: 13, color: '#64748b', fontWeight: 600, marginBottom: 2 }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 800, color }}>
        {value.toLocaleString('en-US')} {unit}
      </div>
    </div>
  );
}

export function ReportsPage({
  user,
  settings,
  totals,
  warehouses,
  basketTypes,
  transfers,
  onOpenExport,
}: {
  user: UserPublic;
  settings: SystemSettingsDto;
  totals: TotalsDto;
  warehouses: WarehouseDto[];
  basketTypes: BasketTypeDto[];
  transfers: TransferDto[];
  onOpenExport?: (whId: string, lock?: boolean, basketTypeId?: string) => void;
}) {
  const [selectedWhId, setSelectedWhId] = useState<string>('all');
  const [selectedBtId, setSelectedBtId] = useState<string>('all');

  const branchScopedWh = user.role === 'manager' && user.warehouseId ? user.warehouseId : null;
  const effectiveWhId = branchScopedWh || selectedWhId;
  const visibleWarehouses = warehouses.filter((w) => w.isActive && (!branchScopedWh || w.id === branchScopedWh));

  const {
    bucketLabels,
    scopedWarehouses,
    aggregatedTypes,
    filteredTypes,
    scopedTotals,
    transferSummary,
  } = computeScopedReportSummary({
    visibleWarehouses,
    selectedWhId: effectiveWhId,
    selectedBtId,
    basketTypes,
    settingsBucketLabels: settings.bucketLabels,
    transfers,
    branchScopedWh,
    fallbackTotals: totals,
  });

  return (
    <div style={{ maxWidth: 1100, margin: '0 auto', paddingBottom: 40 }}>
      <div className="card" style={{ marginBottom: 14, padding: '16px 18px' }}>
        <div className="row sp" style={{ flexWrap: 'wrap', gap: 8 }}>
          <span style={{ fontWeight: 800, fontSize: 18, color: '#1e3a8a' }}>
            📋 รายงานสรุปยอดวัสดุหมุนเวียน
          </span>
          {onOpenExport && (
            <button
              type="button"
              className="btn sec sm"
              onClick={() =>
                onOpenExport(
                  effectiveWhId !== 'all' ? effectiveWhId : 'all',
                  Boolean(branchScopedWh),
                  selectedBtId === 'all' ? undefined : selectedBtId,
                )
              }
            >
              ⬇ ส่งออกรายงาน
            </button>
          )}
        </div>
      </div>

      <div className="card" style={{ marginBottom: 14, padding: '12px 14px' }}>
        <div className="row" style={{ flexWrap: 'wrap', gap: 16, alignItems: 'flex-end' }}>
          <div>
            <label className="muted" style={{ fontSize: 13, display: 'block', marginBottom: 4 }}>
              คลังสินค้า
            </label>
            <select
              value={effectiveWhId}
              onChange={(e) => setSelectedWhId(e.target.value)}
              disabled={Boolean(branchScopedWh)}
              style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 14 }}
            >
              {!branchScopedWh && <option value="all">ทุกคลัง (รวมทั้งหมด)</option>}
              {visibleWarehouses.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="muted" style={{ fontSize: 13, display: 'block', marginBottom: 4 }}>
              ประเภทวัสดุ
            </label>
            <select
              value={selectedBtId}
              onChange={(e) => setSelectedBtId(e.target.value)}
              style={{ padding: '6px 10px', borderRadius: 6, border: '1px solid #cbd5e1', fontSize: 14 }}
            >
              <option value="all">ทุกประเภทวัสดุ</option>
              {basketTypes
                .filter((b) => b.isActive)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </div>
        </div>
      </div>

      <div
        className="dash-kpi-row"
        style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(140px, 1fr))', gap: 10, marginBottom: 14 }}
      >
        <SummaryKpiCard label="ยอดในคลัง" value={scopedTotals.total} color="#1e3a8a" bg="#eff6ff" />
        {BUCKETS.map((b) => (
          <SummaryKpiCard
            key={b}
            label={bucketLabels[b]}
            value={scopedTotals[b]}
            color={bucketAccentColor(b)}
            bg={bucketAccentBg(b)}
          />
        ))}
        <SummaryKpiCard label="ระหว่างขนส่ง" value={transferSummary.transitQty} color="#7c3aed" bg="#f5f3ff" />
        <SummaryKpiCard label="รอตรวจสอบ" value={transferSummary.reviewQty} color="#dc2626" bg="#fef2f2" />
        <SummaryKpiCard
          label={
            effectiveWhId === 'all' && selectedBtId === 'all' && !branchScopedWh
              ? 'ยอดรวมทั้งระบบ'
              : 'ยอดรวมตามตัวกรอง'
          }
          value={scopedTotals.total + transferSummary.transitQty + transferSummary.reviewQty}
          color="#059669"
          bg="#ecfdf5"
        />
      </div>

      {effectiveWhId === 'all' && (
        <div className="card" style={{ marginBottom: 14, padding: '14px' }}>
          <div style={{ fontWeight: 800, fontSize: 15, color: '#1e3a8a', marginBottom: 10 }}>
            🏪 สรุปยอดแยกตามคลัง
            {selectedBtId !== 'all'
              ? ` (${basketTypes.find((b) => b.id === selectedBtId)?.name || selectedBtId})`
              : ''}
          </div>
          <div className="scroll">
            <table className="lt" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>คลังสินค้า</th>
                  {BUCKETS.map((b) => (
                    <th key={b} style={{ textAlign: 'center' }}>
                      {bucketLabels[b]}
                    </th>
                  ))}
                  <th style={{ textAlign: 'center' }}>รวม</th>
                </tr>
              </thead>
              <tbody>
                {scopedWarehouses.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <i
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: '50%',
                            background: w.colorHex,
                            display: 'inline-block',
                          }}
                        />
                        {w.name}
                      </span>
                    </td>
                    {BUCKETS.map((b) => (
                      <td key={b} style={{ textAlign: 'center' }}>
                        {w[b].toLocaleString('en-US')}
                      </td>
                    ))}
                    <td style={{ textAlign: 'center' }}>
                      <b>{w.total.toLocaleString('en-US')}</b>
                    </td>
                  </tr>
                ))}
                <tr style={{ background: '#f1f5f9', fontWeight: 700 }}>
                  <td>รวมทั้งหมด</td>
                  {BUCKETS.map((b) => (
                    <td key={b} style={{ textAlign: 'center' }}>
                      {scopedTotals[b].toLocaleString('en-US')}
                    </td>
                  ))}
                  <td style={{ textAlign: 'center' }}>{scopedTotals.total.toLocaleString('en-US')}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {aggregatedTypes.length > 1 && (
        <div className="card" style={{ marginBottom: 14, padding: '14px' }}>
          <div className="row sp" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
            <span style={{ fontWeight: 800, fontSize: 15, color: '#1e3a8a' }}>
              🧺 สรุปยอดแยกตามประเภทวัสดุ
              {effectiveWhId !== 'all'
                ? ` ใน ${visibleWarehouses.find((w) => w.id === effectiveWhId)?.name ?? ''}`
                : ' (ทุกคลัง)'}
            </span>
            {selectedBtId !== 'all' && (
              <button
                type="button"
                className="btn sec sm"
                onClick={() => setSelectedBtId('all')}
              >
                ← ดูทุกประเภท
              </button>
            )}
          </div>
          <BasketTypeBreakdown
            rows={filteredTypes}
            bucketLabels={bucketLabels}
            variant="light"
            showSingleType
            onSelectType={selectedBtId === 'all' ? setSelectedBtId : undefined}
          />
        </div>
      )}

      {effectiveWhId !== 'all' && scopedWarehouses.length === 1 && aggregatedTypes.length <= 1 && (
        <div className="card" style={{ marginBottom: 14, padding: '14px' }}>
          <div style={{ fontWeight: 800, fontSize: 15, color: '#1e3a8a', marginBottom: 10 }}>
            📊 รายละเอียดยอดแยกตามประเภทใน {scopedWarehouses[0].name}
          </div>
          <div className="scroll">
            <table className="lt" style={{ width: '100%' }}>
              <thead>
                <tr>
                  <th>ประเภทวัสดุ</th>
                  {BUCKETS.map((b) => (
                    <th key={b} style={{ textAlign: 'center' }}>
                      {bucketLabels[b]}
                    </th>
                  ))}
                  <th style={{ textAlign: 'center' }}>รวม</th>
                </tr>
              </thead>
              <tbody>
                {scopedWarehouses[0].byType.map((bt) => {
                  const rowLabels = resolveTypeBucketLabels(bt.bucketLabels, bucketLabels);
                  return (
                    <tr key={bt.basketTypeId}>
                      <td>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <i
                            style={{
                              width: 10,
                              height: 10,
                              borderRadius: '50%',
                              background: bt.basketTypeColor,
                              display: 'inline-block',
                            }}
                          />
                          {bt.basketTypeName}
                        </span>
                      </td>
                      {BUCKETS.map((b) => (
                        <td key={b} style={{ textAlign: 'center' }} title={rowLabels[b]}>
                          {bt[b].toLocaleString('en-US')}
                        </td>
                      ))}
                      <td style={{ textAlign: 'center' }}>
                        <b>{bt.total.toLocaleString('en-US')}</b>
                      </td>
                    </tr>
                  );
                })}
                <tr style={{ background: '#f1f5f9', fontWeight: 700 }}>
                  <td>รวมคลัง</td>
                  {BUCKETS.map((b) => (
                    <td key={b} style={{ textAlign: 'center' }}>
                      {scopedWarehouses[0][b].toLocaleString('en-US')}
                    </td>
                  ))}
                  <td style={{ textAlign: 'center' }}>{scopedWarehouses[0].total.toLocaleString('en-US')}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card" style={{ padding: '14px' }}>
        <div style={{ fontWeight: 800, fontSize: 15, color: '#1e3a8a', marginBottom: 10 }}>
          🚚 งานขนส่งและวัสดุหาย
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
          <TransportStatCard
            label="รอคลังตรวจรับ"
            value={transferSummary.pendingReceiveCount}
            unit="รายการ"
            color="#7c3aed"
            bg="#f5f3ff"
          />
          <TransportStatCard
            label="พบวัสดุหายรอตรวจสอบ"
            value={transferSummary.diffCount}
            unit="รายการ"
            color="#dc2626"
            bg="#fef2f2"
          />
          <TransportStatCard
            label="กำลังขนส่งทั้งหมด"
            value={transferSummary.transitQty}
            unit="หน่วย"
            color="#0891b2"
            bg="#ecfeff"
          />
          <TransportStatCard
            label="ยอดวัสดุหายรอตรวจสอบ"
            value={transferSummary.reviewQty}
            unit="หน่วย"
            color="#ca8a04"
            bg="#fefce8"
          />
        </div>
      </div>
    </div>
  );
}
