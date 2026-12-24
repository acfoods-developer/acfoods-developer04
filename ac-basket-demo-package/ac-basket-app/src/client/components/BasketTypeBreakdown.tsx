import {
  BUCKETS,
  resolveTypeBucketLabels,
  type BucketLabelsMap,
  type StockCardPerTypeRow,
} from '@shared/types';

export function BasketTypeBreakdown({
  rows,
  bucketLabels,
  variant = 'light',
  showSingleType = false,
  title,
  onSelectType,
}: {
  rows: StockCardPerTypeRow[];
  bucketLabels: BucketLabelsMap;
  variant?: 'light' | 'glass';
  showSingleType?: boolean;
  title?: string;
  onSelectType?: (basketTypeId: string) => void;
}) {
  if (!rows || rows.length === 0 || (!showSingleType && rows.length <= 1)) return null;

  if (variant === 'glass') {
    return (
      <div
        className="bt-glass-wrap"
        style={{ position: 'relative', zIndex: 1, marginTop: 10 }}
        onClick={onSelectType ? (e) => e.stopPropagation() : undefined}
      >
        {title && (
          <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.9, marginBottom: 5 }}>
            {title} ({rows.length} รายการ)
          </div>
        )}
        <div className="bt-cards bt-cards-glass">
          {rows.map((r) => {
            const rowLabels = resolveTypeBucketLabels(r.bucketLabels, bucketLabels);
            const body = (
              <>
                <div className="bt-card-top">
                  <span className="bt-name">
                    <i className="bt-dot" style={{ background: r.colorHex }} />
                    <span>{r.basketTypeName}</span>
                  </span>
                  <b className="bt-card-total">{r.total.toLocaleString('en-US')}</b>
                </div>
                <div className="bt-card-buckets">
                  {BUCKETS.map((b) => (
                    <span key={b} className="bt-card-b">
                      <span className="bt-card-blbl">{rowLabels[b]}</span>{' '}
                      <b>{r[b].toLocaleString('en-US')}</b>
                    </span>
                  ))}
                </div>
              </>
            );
            if (onSelectType) {
              return (
                <div
                  key={r.basketTypeId}
                  role="button"
                  tabIndex={0}
                  className="bt-card-item bt-card-clickable"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelectType(r.basketTypeId);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      onSelectType(r.basketTypeId);
                    }
                  }}
                  title={`ดูเฉพาะ ${r.basketTypeName}`}
                >
                  {body}
                </div>
              );
            }
            return (
              <div key={r.basketTypeId} className="bt-card-item">
                {body}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      className="bt-matrix bt-matrix-light"
      onClick={onSelectType ? (e) => e.stopPropagation() : undefined}
    >
      <table className="bt-desktop-table">
        <thead>
          <tr>
            <th>ประเภทวัสดุ</th>
            {BUCKETS.map((b) => (
              <th key={b} className="bt-num">
                {bucketLabels[b]}
              </th>
            ))}
            <th className="bt-num">รวม</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const rowLabels = resolveTypeBucketLabels(r.bucketLabels, bucketLabels);
            return (
              <tr
                key={r.basketTypeId}
                className={onSelectType ? 'bt-row-click' : undefined}
                onClick={onSelectType ? () => onSelectType(r.basketTypeId) : undefined}
                title={onSelectType ? `ดูเฉพาะ ${r.basketTypeName}` : undefined}
              >
                <td>
                  <span className="bt-name">
                    <i className="bt-dot" style={{ background: r.colorHex }} />
                    <span>{r.basketTypeName}</span>
                  </span>
                </td>
                {BUCKETS.map((b) => {
                  const custom = rowLabels[b] !== bucketLabels[b];
                  return (
                    <td key={b} className="bt-num" title={rowLabels[b]}>
                      <div>{r[b].toLocaleString('en-US')}</div>
                      {custom && (
                        <div style={{ fontSize: 10.5, fontWeight: 600, color: '#64748b', lineHeight: 1.15 }}>
                          {rowLabels[b]}
                        </div>
                      )}
                    </td>
                  );
                })}
                <td className="bt-num">
                  <b>{r.total.toLocaleString('en-US')}</b>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="bt-mobile-cards">
        {rows.map((r) => {
          const rowLabels = resolveTypeBucketLabels(r.bucketLabels, bucketLabels);
          return (
            <div
              key={r.basketTypeId}
              className={`bt-card-item bt-card-item-light${onSelectType ? ' bt-card-clickable' : ''}`}
              role={onSelectType ? 'button' : undefined}
              tabIndex={onSelectType ? 0 : undefined}
              onClick={onSelectType ? () => onSelectType(r.basketTypeId) : undefined}
              onKeyDown={
                onSelectType
                  ? (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onSelectType(r.basketTypeId);
                      }
                    }
                  : undefined
              }
            >
              <div className="bt-card-top">
                <span className="bt-name">
                  <i className="bt-dot" style={{ background: r.colorHex }} />
                  <span>{r.basketTypeName}</span>
                </span>
                <b className="bt-card-total">{r.total.toLocaleString('en-US')}</b>
              </div>
              <div className="bt-card-buckets">
                {BUCKETS.map((b) => (
                  <span key={b} className="bt-card-b">
                    <span className="bt-card-blbl">{rowLabels[b]}</span>{' '}
                    <b>{r[b].toLocaleString('en-US')}</b>
                  </span>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
