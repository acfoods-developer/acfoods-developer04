import { useCallback, useEffect, useRef, useState } from 'react';
import type { BasketTypeDto, MovementDto, MovementTabFilter, TransferDto, UserPublic } from '@shared/types';
import { api } from '../lib/api';
import { BasketTypeBadge, MovementTable, StatusBadge } from '../components/TransferViews';
import { HistoryClipboardIconSvg, HistoryHeroCratesSvg } from '../components/Illustrations';

const TABS = [
  ['all', '🕘 ทั้งหมด', 'ทุกรายการเคลื่อนไหวของวัสดุ เรียงจากใหม่ไปเก่า'],
  ['out', '📤 ส่งออก', 'วัสดุที่ขนส่งเบิกออกจากคลังต้นทาง — ยอดต้นทางลด และไปอยู่ในสถานะ “ระหว่างขนส่ง”'],
  ['in', '📥 รับเข้า', 'วัสดุที่คลังปลายทางหรือผู้จัดการยืนยันรับแล้ว — ยอดคลังปลายทางเพิ่มตามจำนวนที่รับจริง'],
  ['diff', '⚠️ รายการที่มีวัสดุหาย', 'งานที่นับได้น้อยกว่าที่เบิก วัสดุที่หายอยู่ในสถานะ “รอตรวจสอบ” กดแถวเพื่อไปตรวจสอบ'],
] as const;

export function HistoryPage({
  user,
  transfers,
  basketTypes,
  refreshKey = 0,
  onOpenDiff,
  onOpenExport,
  onZoom,
  onToast,
}: {
  user: UserPublic;
  transfers: TransferDto[];
  basketTypes: BasketTypeDto[];
  refreshKey?: number;
  onOpenDiff: (id: string) => void;
  onOpenExport: (
    whId: string,
    lock: boolean,
    from?: string,
    to?: string,
    tab?: MovementTabFilter,
    basketTypeId?: string,
    actorName?: string,
  ) => void;
  onZoom: (src: string) => void;
  onToast?: (msg: string, err?: boolean) => void;
}) {
  const scopedWh = user.role === 'manager' && user.warehouseId ? user.warehouseId : null;
  const [tab, setTab] = useState<'all' | 'out' | 'in' | 'diff'>('all');
  const [btFilter, setBtFilter] = useState<string>('all');
  const [actorFilter, setActorFilter] = useState<string>('all');
  const [actors, setActors] = useState<string[]>([]);
  const [dfrom, setDfrom] = useState('');
  const [dto, setDto] = useState('');
  const [movements, setMovements] = useState<MovementDto[]>([]);
  const [loading, setLoading] = useState(false);
  const reqSeqRef = useRef(0);
  const prevFilterKeyRef = useRef('');

  const loadMovements = useCallback(() => {
    if (tab === 'diff') return;
    const filterKey = `${tab}|${btFilter}|${actorFilter}|${dfrom}|${dto}`;
    if (prevFilterKeyRef.current !== filterKey) {
      prevFilterKeyRef.current = filterKey;
      setMovements([]);
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    api
      .getMovements({
        tab,
        basketTypeId: btFilter,
        actorName: actorFilter,
        from: dfrom || undefined,
        to: dto || undefined,
      })
      .then((res) => {
        if (seq !== reqSeqRef.current) return;
        setMovements(res.movements);
        const list =
          res.actors && res.actors.length > 0
            ? res.actors
            : Array.from(new Set(res.movements.map((m) => m.actorName).filter(Boolean))).sort((a, b) =>
                a.localeCompare(b, 'th'),
              );
        setActors((prev) => {
          const merged = new Set([...prev, ...list]);
          if (actorFilter !== 'all') merged.add(actorFilter);
          return Array.from(merged).sort((a, b) => a.localeCompare(b, 'th'));
        });
      })
      .catch((e) => {
        if (seq === reqSeqRef.current) {
          setMovements([]);
          onToast?.(e instanceof Error ? e.message : 'โหลดประวัติการเคลื่อนไหวไม่สำเร็จ', true);
        }
      })
      .finally(() => {
        if (seq === reqSeqRef.current) setLoading(false);
      });
  }, [tab, btFilter, actorFilter, dfrom, dto, onToast]);

  useEffect(() => {
    loadMovements();
  }, [loadMovements, refreshKey]);

  const cur = TABS.find((t) => t[0] === tab)!;
  const fromMs = dfrom ? new Date(`${dfrom}T00:00:00+07:00`).getTime() : null;
  const toMs = dto ? new Date(`${dto}T23:59:59.999+07:00`).getTime() : null;
  const diffList = transfers.filter((x) => {
    if (x.status !== 'diff' && x.status !== 'resolved') return false;
    if (btFilter !== 'all' && x.basketTypeId !== btFilter) return false;
    if (
      actorFilter !== 'all' &&
      x.driverName !== actorFilter &&
      x.recvByName !== actorFilter &&
      x.resolvedByName !== actorFilter
    ) {
      return false;
    }
    const t = x.receivedAt || x.createdAt;
    if (fromMs !== null && t < fromMs) return false;
    if (toMs !== null && t > toMs) return false;
    return true;
  });

  return (
    <div className="hist-page">
      {/* Header Hero Row */}
      <div className="hist-header-bar">
        <div className="hist-header-left">
          <HistoryClipboardIconSvg size={46} />
          <div>
            <h1 className="hist-title">ประวัติการเคลื่อนไหว</h1>
            <p className="hist-subtitle">
              ดูรายการเคลื่อนไหวของวัสดุ เช่น ส่งออก รับเข้า ย้ายสถานะ และอื่น ๆ
            </p>
          </div>
        </div>
        <div className="hist-header-right noprint">
          <HistoryHeroCratesSvg />
          <button
            type="button"
            className="dash-pill-btn white"
            onClick={() =>
              onOpenExport(
                scopedWh || 'all',
                Boolean(scopedWh),
                dfrom,
                dto,
                tab === 'diff' ? 'lost' : tab,
                btFilter,
                actorFilter === 'all' ? undefined : actorFilter,
              )
            }
          >
            ⬇ ส่งออกรายงาน
          </button>
        </div>
      </div>

      {/* Floating Pill Filter Bar */}
      <div className="hist-filter-bar noprint">
        <div className="hist-tabs-group">
          {TABS.map(([k, lbl]) => (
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
          {basketTypes.length > 1 && (
            <label className="hist-date-label">
              <span>🧺 ประเภทวัสดุ</span>
              <select
                aria-label="กรองประเภทวัสดุ"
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
          )}
          <label className="hist-date-label">
            <span>👤 ผู้ดำเนินการ</span>
            <select
              aria-label="กรองผู้ดำเนินการ"
              value={actorFilter}
              onChange={(e) => setActorFilter(e.target.value)}
              style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
            >
              <option value="all">ทุกคน</option>
              {actors.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="hist-date-label">
            <span>จากวันที่</span>
            <input type="date" value={dfrom} onChange={(e) => setDfrom(e.target.value)} />
          </label>
          <label className="hist-date-label">
            <span>ถึงวันที่</span>
            <input type="date" value={dto} onChange={(e) => setDto(e.target.value)} />
          </label>
          {(dfrom || dto || btFilter !== 'all' || actorFilter !== 'all') && (
            <button
              type="button"
              className="hist-clear-btn"
              onClick={() => {
                setDfrom('');
                setDto('');
                setBtFilter('all');
                setActorFilter('all');
              }}
            >
              ล้าง
            </button>
          )}
          <button
            type="button"
            className="dash-pill-btn primary hist-search-btn"
            disabled={loading}
            onClick={loadMovements}
          >
            🔍 {loading ? 'กำลังโหลด...' : 'ค้นหา'}
          </button>
        </div>
      </div>

      {/* Movement Log Card */}
      <div className="card hist-table-card">
        <div className="hist-info-strip">
          <span className="hist-info-badge" aria-hidden="true">
            i
          </span>
          <span>{cur[2]}</span>
        </div>

        {tab === 'diff' ? (
          <div className="scroll hist-table-wrap">
            <table className="hist-table">
              <thead>
                <tr>
                  <th>งาน</th>
                  <th>เส้นทาง</th>
                  <th style={{ textAlign: 'center' }}>เบิกต้นทาง</th>
                  <th style={{ textAlign: 'center' }}>รับจริง</th>
                  <th style={{ textAlign: 'center' }}>ต่าง</th>
                  <th>สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {diffList.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: '24px 12px' }}>
                      ไม่มีวัสดุหายในช่วงเวลาที่เลือก
                    </td>
                  </tr>
                ) : (
                  diffList.map((x) => (
                    <tr
                      key={x.id}
                      style={{ cursor: 'pointer', background: '#fff8f8' }}
                      onClick={() => onOpenDiff(x.id)}
                    >
                      <td style={{ borderLeft: '5px solid #ef4444' }}>
                        <b style={{ color: 'var(--blue)' }}>{x.id}</b>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span>
                            {x.fromWarehouseName} ➜ {x.toWarehouseName || '-'}
                          </span>
                          <BasketTypeBadge name={x.basketTypeName} color={x.basketTypeColor} />
                        </div>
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
                        <b style={{ color: 'var(--red)', fontSize: 17 }}>{x.pickQty - (x.recvQty ?? 0)}</b>
                      </td>
                      <td>
                        <StatusBadge status={x.status} />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <MovementTable movements={movements} hideActorCol onZoom={onZoom} />
        )}
      </div>
    </div>
  );
}
