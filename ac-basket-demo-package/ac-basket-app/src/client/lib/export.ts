import {
  MOVEMENT_TAB_LABELS,
  STOCK_CARD_COLORS,
  resolveBucketLabels,
  resolveTypeBucketLabels,
  type AdjustmentReportDto,
  type BucketLabelsMap,
  type MovementDto,
  type MovementTabFilter,
} from '@shared/types';
import { buildXlsxBytes, type XlsxCell, type XlsxSheetInput } from '@shared/xlsx';
import type { StockCardDto } from './api';
import { formatQty } from './warehouseTheme';

export function formatThaiTime(ms: number, timeZone?: string): string {
  return new Date(ms).toLocaleString('th-TH', {
    day: 'numeric',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone,
  });
}

const A4_WIDTH = 1240;
const A4_HEIGHT = 1754;
const A4_FONT = '"TH Sarabun New", "TH SarabunPSK", serif';
const BANGKOK_TZ = 'Asia/Bangkok';

async function canvasToJpegBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.94));
  if (!blob) throw new Error('สร้างรูปภาพรายงานไม่สำเร็จ');
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes[2] === 255 && bytes[3] === 224 && String.fromCharCode(...bytes.subarray(6, 11)) === 'JFIF\0') {
    bytes.set([1, 0, 150, 0, 150], 13);
    return new Blob([bytes], { type: 'image/jpeg' });
  }
  const jfif = new Uint8Array([255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1, 0, 150, 0, 150, 0, 0]);
  return new Blob([bytes.subarray(0, 2), jfif, bytes.subarray(2)], { type: 'image/jpeg' });
}

export function bangkokYmd(ms = Date.now()): string {
  const shifted = new Date(ms + 7 * 60 * 60 * 1000);
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, '0')}-${String(shifted.getUTCDate()).padStart(2, '0')}`;
}

export function downloadBlob(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(a.href);
    a.remove();
  }, 500);
}

async function ensureThaiFontsLoaded(): Promise<void> {
  const sample = 'รายงานสรุปวัสดุ 0123456789';
  const loaded = await Promise.all([400, 700].map((w) => document.fonts.load(`${w} 16pt "TH Sarabun New"`, sample)));
  if (loaded.some((faces) => faces.length === 0)) {
    throw new Error('โหลดฟอนต์รายงาน TH Sarabun New ไม่สำเร็จ');
  }
}

async function loadCompanyLogo(): Promise<HTMLImageElement | null> {
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.src = '/ac-logo.png';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('logo load failed'));
    });
    return img;
  } catch {
    return null;
  }
}

function makeGrayscaleLogoCanvas(img: HTMLImageElement, size = 84): HTMLCanvasElement | null {
  try {
    const tmp = document.createElement('canvas');
    tmp.width = size;
    tmp.height = size;
    const tg = tmp.getContext('2d');
    if (!tg) return null;
    tg.drawImage(img, 0, 0, size, size);
    const frame = tg.getImageData(0, 0, size, size);
    const d = frame.data;
    for (let i = 0; i < d.length; i += 4) {
      const lum = Math.round(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
      const boosted = Math.max(0, Math.min(255, Math.round((lum - 128) * 1.15 + 128)));
      d[i] = boosted;
      d[i + 1] = boosted;
      d[i + 2] = boosted;
    }
    tg.putImageData(frame, 0, 0);
    return tmp;
  } catch {
    return null;
  }
}

function roundRect(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
}

function clipTextToWidth(g: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (maxW <= 20 || g.measureText(text).width <= maxW) return text;
  let end = text.length;
  while (end > 1 && g.measureText(`${text.slice(0, end)}…`).width > maxW) end--;
  return `${text.slice(0, end)}…`;
}

const JPEG_PILL_COLORS: Record<keyof typeof STOCK_CARD_COLORS, { c1: string; c2: string; text?: string }> = {
  title: { c1: '#4a90d9', c2: '#3b82f6' },
  date: { c1: '#dbeafe', c2: '#bfdbfe' },
  total: { c1: '#bbf7d0', c2: '#86efac' },
  inUse: { c1: '#fed7aa', c2: '#fdba74' },
  empty: { c1: '#bae6fd', c2: '#7dd3fc' },
  damaged: { c1: '#fef08a', c2: '#fde047', text: '#b91c1c' },
  destroy: { c1: '#e2e8f0', c2: '#cbd5e1' },
  transit: { c1: '#ddd6fe', c2: '#c4b5fd' },
  review: { c1: '#fef3c7', c2: '#fde68a' },
};

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function fmtNum(n: number): string {
  return n.toLocaleString('en-US');
}

export function formatBuddhistDateTime(ms = Date.now()): string {
  return new Intl.DateTimeFormat('th-TH-u-ca-buddhist', {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: BANGKOK_TZ,
  }).format(ms);
}

function renderA4HeaderHtml(title: string, metaRows: [string, string][]): string {
  return `<header class="a4-header">
    <div class="a4-brand-left">
      <img src="/ac-logo.png" alt="A&C Foods Supply" class="a4-logo-img" />
      <div>
        <div class="a4-company">A&amp;C Foods Supply · ระบบเบิกตะกร้าและวัสดุ</div>
        <h1 class="a4-doc-title">${escapeHtml(title)}</h1>
      </div>
    </div>
    <div class="a4-meta">${metaRows.map(([k, v]) => `<span><b>${escapeHtml(k)}</b> ${escapeHtml(v || '-')}</span>`).join('')}</div>
  </header>`;
}

function renderA4FooterHtml(actorName: string, roles: string[]): string {
  return `<div class="a4-bottom-wrap">
    <div class="a4-signatures">${roles
      .map(
        (role, idx) => `<div class="a4-sig-col">
      <div class="a4-sig-role">${escapeHtml(role)}</div>
      <div class="a4-sig-line">ลงชื่อ <span></span></div>
      <div class="a4-sig-name">${idx === 0 && actorName ? `( ${escapeHtml(actorName)} )` : '&nbsp;'}</div>
      <div class="a4-sig-date">วันที่ ____ / ____ / ____</div>
    </div>`,
      )
      .join('')}</div>
    <div class="a4-doc-footer">
      <span>แหล่งข้อมูล ระบบเบิกตะกร้าและวัสดุ A&amp;C Foods Supply</span>
      <span>แบบฟอร์มมาตรฐาน · TH Sarabun New</span>
    </div>
  </div>`;
}

export function buildA4StockReportHtml(
  cards: StockCardDto[],
  movements: MovementDto[],
  opts: {
    scopeName: string;
    actorName: string;
    dateFrom?: string;
    dateTo?: string;
    tab?: MovementTabFilter;
    basketTypeLabel?: string;
    bucketLabels?: BucketLabelsMap;
    bw?: boolean;
  },
): string {
  const isBw = Boolean(opts.bw);
  const bl = resolveBucketLabels(opts.bucketLabels);
  const datePart =
    opts.dateFrom || opts.dateTo
      ? `ช่วงข้อมูล: ${opts.dateFrom || 'เริ่มต้น'} ถึง ${opts.dateTo || 'ปัจจุบัน'}`
      : 'ช่วงข้อมูล: ยอดคงเหลือ ณ ปัจจุบัน';
  const btSpecific = opts.basketTypeLabel && opts.basketTypeLabel !== 'ทุกประเภท' ? opts.basketTypeLabel : '';
  const btPart = btSpecific ? ` · ประเภท: ${btSpecific}` : '';
  const tabPart = opts.tab && opts.tab !== 'all' ? ` · ${MOVEMENT_TAB_LABELS[opts.tab]}` : '';
  const rangeText = `${datePart}${btPart}${tabPart}`;

  const summaryCard = cards[0];
  const kpiBoxesHtml = summaryCard
    ? summaryCard.rows
        .map((r, idx, arr) => {
          const palette: Record<string, { border: string; bg: string; ink: string }> = {
            total: { border: '#334155', bg: '#f1f5f9', ink: '#0f172a' },
            inUse: { border: '#2563eb', bg: '#eff6ff', ink: '#1d4ed8' },
            empty: { border: '#0ea5e9', bg: '#f0f9ff', ink: '#0369a1' },
            damaged: { border: '#ef4444', bg: '#fef2f2', ink: '#dc2626' },
            destroy: { border: '#64748b', bg: '#f8fafc', ink: '#475569' },
            transit: { border: '#0d9488', bg: '#f0fdfa', ink: '#0f766e' },
            review: { border: '#f59e0b', bg: '#fffbeb', ink: '#b45309' },
          };
          const p = isBw
            ? { border: '#000000', bg: r.key === 'total' ? '#f3f4f6' : '#ffffff', ink: '#000000' }
            : palette[r.key] || palette.total;
          const wideCls = arr.length === 7 && idx === 6 ? ' a4-kpi-wide' : '';
          return `<div class="a4-kpi${wideCls}" style="border-color:${p.border};background:${p.bg}"><div class="a4-kpi-lbl">${escapeHtml(r.label)}</div><div class="a4-kpi-val" style="color:${p.ink}">${fmtNum(r.value)} <span>ใบ</span></div></div>`;
        })
        .join('')
    : '';

  const whCards = cards.length > 1 ? cards.slice(1) : cards;
  const grandDenom = summaryCard?.rows.find((r) => r.key === 'total')?.value || 1;
  const docNo = `DOC-STK-${bangkokYmd().replace(/-/g, '')}`;
  const whTableRowsHtml = whCards
    .map((c) => {
      const getVal = (k: string) => c.rows.find((r) => r.key === k)?.value ?? 0;
      const tot = getVal('total');
      const inUse = getVal('inUse');
      const empty = getVal('empty');
      const dmg = getVal('damaged');
      const dst = getVal('destroy');
      const pct = ((tot / grandDenom) * 100).toFixed(1);
      return `<tr>
        <td style="font-weight:700;text-align:left">${escapeHtml(c.name)}</td>
        <td>${fmtNum(inUse)}</td>
        <td>${fmtNum(empty)}</td>
        <td style="color:${isBw ? '#000000' : '#dc2626'};font-weight:700">${fmtNum(dmg)}</td>
        <td>${fmtNum(dst)}</td>
        <td style="font-weight:800;background:${isBw ? '#f3f4f6' : '#eff6ff'};color:${isBw ? '#000000' : '#1e3a8a'}">${fmtNum(tot)}</td>
        <td style="font-weight:700;color:${isBw ? '#000000' : '#334155'}">${pct}%</td>
      </tr>`;
    })
    .join('');

  const grandTotalRowHtml =
    cards.length > 1 && summaryCard
      ? (() => {
          const g = (k: string) => summaryCard.rows.find((r) => r.key === k)?.value ?? 0;
          const transitVal = g('transit');
          const reviewVal = g('review');
          const transitPct = ((transitVal / grandDenom) * 100).toFixed(1);
          const reviewPct = ((reviewVal / grandDenom) * 100).toFixed(1);
          return `<tr style="background:${isBw ? '#ffffff' : '#f5f3ff'}">
            <td style="font-weight:700;text-align:left;color:${isBw ? '#000000' : '#5b21b6'}">ระหว่างขนส่ง (บนรถขนส่ง)</td>
            <td>-</td>
            <td>-</td>
            <td>-</td>
            <td>-</td>
            <td style="font-weight:800;color:${isBw ? '#000000' : '#5b21b6'}">${fmtNum(transitVal)}</td>
            <td style="font-weight:700;color:${isBw ? '#000000' : '#334155'}">${transitPct}%</td>
          </tr>
          <tr style="background:${isBw ? '#ffffff' : '#fffbeb'}">
            <td style="font-weight:700;text-align:left;color:${isBw ? '#000000' : '#b45309'}">รอตรวจสอบ (วัสดุหาย)</td>
            <td>-</td>
            <td>-</td>
            <td>-</td>
            <td>-</td>
            <td style="font-weight:800;color:${isBw ? '#000000' : '#b45309'}">${fmtNum(reviewVal)}</td>
            <td style="font-weight:700;color:${isBw ? '#000000' : '#334155'}">${reviewPct}%</td>
          </tr>
          <tr class="a4-total-row">
            <td style="text-align:left">รวมวัสดุทั้งระบบ</td>
            <td>${fmtNum(g('inUse'))}</td>
            <td>${fmtNum(g('empty'))}</td>
            <td>${fmtNum(g('damaged'))}</td>
            <td>${fmtNum(g('destroy'))}</td>
            <td>${fmtNum(g('total'))}</td>
            <td>${g('total') > 0 ? '100.0%' : '0.0%'}</td>
          </tr>`;
        })()
      : '';

  const moveRowsHtml =
    movements.length === 0
      ? `<tr><td colspan="7" style="text-align:center;color:${isBw ? '#000000' : '#64748b'};padding:12px">ไม่มีรายการเคลื่อนไหวในช่วงที่เลือก</td></tr>`
      : movements
          .map(
            (m, i) => `<tr>
              <td style="text-align:center;color:${isBw ? '#000000' : '#64748b'}">${i + 1}</td>
              <td>${escapeHtml(formatThaiTime(m.at, BANGKOK_TZ))}</td>
              <td style="text-align:center">${escapeHtml(m.type)}</td>
              <td class="a4-route"><span>จาก ${escapeHtml(m.fromWarehouseName || '-')}</span><span>ถึง ${escapeHtml(m.toWarehouseName || '-')}</span></td>
              <td style="text-align:center;font-weight:800">${fmtNum(m.qty)}</td>
              <td>${escapeHtml(m.actorName)}</td>
              <td>${m.transferId ? `<div><b>${escapeHtml(m.transferId)}</b></div>` : ''}${m.basketTypeName ? `<div>${escapeHtml(m.basketTypeName)}</div>` : ''}${escapeHtml(m.note || (m.transferId || m.basketTypeName ? '' : '-'))}</td>
            </tr>`,
          )
          .join('');

  return `<div class="a4-doc${isBw ? ' a4-bw' : ''}"><div class="a4-frame">
    <div class="a4-body">
      ${renderA4HeaderHtml(
        `รายงานสรุปสต๊อกและความเคลื่อนไหววัสดุหมุนเวียน (${opts.scopeName}${btSpecific ? ` · ${btSpecific}` : ''})`,
        [
          ['รหัสอ้างอิงรายงาน', docNo],
          ['วันที่ออกรายงาน', formatBuddhistDateTime()],
          ['ผู้จัดทำ', opts.actorName],
        ],
      )}
      <div class="a4-sub-strip">${escapeHtml(rangeText)} · แสดงความเคลื่อนไหว ${fmtNum(movements.length)} รายการล่าสุด</div>

      <div class="a4-section-title">1. สรุปภาพรวมจำนวนวัสดุ (${escapeHtml(summaryCard?.name || opts.scopeName)})</div>
      <div class="a4-kpi-grid">${kpiBoxesHtml}</div>

      <div class="a4-section-title">2. ตารางสรุปยอดคงเหลือแยกตามคลังสินค้า</div>
      <table class="a4-table a4-num-table">
        <thead>
          <tr>
            <th style="width:28%;text-align:left">คลังสินค้า</th>
            <th style="width:12%">${escapeHtml(bl.inUse)}</th>
            <th style="width:12%">${escapeHtml(bl.empty)}</th>
            <th style="width:11%">${escapeHtml(bl.damaged)}</th>
            <th style="width:11%">${escapeHtml(bl.destroy)}</th>
            <th style="width:14%">รวมในคลัง (ใบ)</th>
            <th style="width:12%">สัดส่วน</th>
          </tr>
        </thead>
        <tbody>${whTableRowsHtml}${grandTotalRowHtml}</tbody>
      </table>
      ${
        whCards.some((c) => (c.perType?.length ?? 0) > 0)
          ? `<div class="a4-section-title">สรุปยอดแยกตามประเภท</div>
      <table class="a4-table a4-num-table">
        <thead>
          <tr>
            <th style="width:24%;text-align:left">คลังสินค้า</th>
            <th style="width:20%;text-align:left">ประเภท</th>
            <th style="width:11%">${escapeHtml(bl.inUse)}</th>
            <th style="width:11%">${escapeHtml(bl.empty)}</th>
            <th style="width:11%">${escapeHtml(bl.damaged)}</th>
            <th style="width:11%">${escapeHtml(bl.destroy)}</th>
            <th style="width:12%">รวม (ใบ)</th>
          </tr>
        </thead>
        <tbody>${whCards
          .flatMap((c) =>
            (c.perType || []).map((pt) => {
              const ptBl = resolveTypeBucketLabels(pt, opts.bucketLabels);
              const subHint = (localLbl: string, globalLbl: string) =>
                localLbl !== globalLbl
                  ? `<div style="font-size:7.4pt;color:${isBw ? '#000000' : '#475569'};font-weight:600;line-height:1.15">${escapeHtml(localLbl)}</div>`
                  : '';
              return `<tr>
                <td style="text-align:left">${escapeHtml(c.name)}</td>
                <td style="text-align:left;font-weight:700">${escapeHtml(pt.basketTypeName)}</td>
                <td>${fmtNum(pt.inUse)}${subHint(ptBl.inUse, bl.inUse)}</td>
                <td>${fmtNum(pt.empty)}${subHint(ptBl.empty, bl.empty)}</td>
                <td>${fmtNum(pt.damaged)}${subHint(ptBl.damaged, bl.damaged)}</td>
                <td>${fmtNum(pt.destroy)}${subHint(ptBl.destroy, bl.destroy)}</td>
                <td style="font-weight:800">${fmtNum(pt.total)}</td>
              </tr>`;
            }),
          )
          .join('')}</tbody>
      </table>`
          : ''
      }

      <div class="a4-section-title">3. รายการความเคลื่อนไหววัสดุ</div>
      <table class="a4-table a4-move-table">
        <thead>
          <tr>
            <th style="width:5%">ที่</th>
            <th style="width:14%">วันและเวลา</th>
            <th style="width:11%">รายการ</th>
            <th style="width:21%">ต้นทาง / ปลายทาง</th>
            <th style="width:9.5%">จำนวน</th>
            <th style="width:13%">ผู้<br>ดำเนินการ</th>
            <th style="width:26.5%">รหัสงาน / หมายเหตุ</th>
          </tr>
        </thead>
        <tbody>${moveRowsHtml}</tbody>
      </table>
    </div>

    ${renderA4FooterHtml(opts.actorName, ['ผู้จัดทำรายงาน', 'ผู้ตรวจสอบ', 'ผู้อนุมัติ (ผู้จัดการ)'])}
  </div></div>`;
}

export function buildA4AdjustmentReportHtml(
  r: AdjustmentReportDto,
  opts?: { bw?: boolean; bucketLabels?: BucketLabelsMap },
): string {
  const isBw = Boolean(opts?.bw);
  const bl = resolveBucketLabels(opts?.bucketLabels);
  const resTxt = (b: number, a: number) =>
    a < b ? `หาย ${fmtNum(b - a)} ใบ` : a > b ? `เพิ่ม +${fmtNum(a - b)} ใบ` : 'ไม่เปลี่ยน';
  const tintMap = {
    inUse: '#eff6ff',
    empty: '#f0f9ff',
    damaged: '#fef2f2',
    destroy: '#f8fafc',
  };
  const stripeMap = {
    inUse: '#2563eb',
    empty: '#0284c7',
    damaged: '#dc2626',
    destroy: '#64748b',
  };
  const rowsHtml = r.rows
    .map((x) => {
      const diff = x.after - x.before;
      const diffColor = isBw ? '#000000' : diff < 0 ? '#dc2626' : diff > 0 ? '#15803d' : '#64748b';
      const rowBg = isBw ? '#ffffff' : tintMap[x.bucket];
      const leftBorder = isBw ? '1px solid #000000' : `4px solid ${stripeMap[x.bucket]}`;
      return `<tr style="background:${rowBg}">
        <td style="border-left:${leftBorder};font-weight:700;text-align:left">${escapeHtml(bl[x.bucket])}</td>
        <td style="text-align:center;font-weight:700">${fmtNum(x.before)}</td>
        <td style="text-align:center;font-weight:800">${fmtNum(x.after)}</td>
        <td style="text-align:center;font-weight:800;color:${diffColor}">${resTxt(x.before, x.after)}</td>
        <td>${escapeHtml(x.note || '-')}</td>
      </tr>`;
    })
    .join('');

  return `<div class="a4-doc${isBw ? ' a4-bw' : ''}"><div class="a4-frame">
    <div class="a4-body">
      ${renderA4HeaderHtml(
        `ใบรายงานการปรับปรุงยอดวัสดุหมุนเวียน — ${r.warehouseName}${r.basketTypeName ? ` (${r.basketTypeName})` : ''}`,
        [
          ['รหัสรายการ', r.id],
          ['วันที่ปรับปรุง', formatBuddhistDateTime(r.createdAt)],
          ['ผู้ดำเนินการ', r.actorName],
        ],
      )}

      <div class="a4-kpi-grid" style="margin-top:12px">
        <div class="a4-kpi" style="border-color:${isBw ? '#000' : '#334155'};background:${isBw ? '#fff' : '#f8fafc'}"><div class="a4-kpi-lbl">ยอดรวมก่อนปรับ</div><div class="a4-kpi-val">${fmtNum(r.totalBefore)} <span>ใบ</span></div></div>
        <div class="a4-kpi" style="border-color:${isBw ? '#000' : '#2563eb'};background:${isBw ? '#fff' : '#eff6ff'}"><div class="a4-kpi-lbl">ยอดรวมหลังปรับ (นับจริง)</div><div class="a4-kpi-val" style="color:${isBw ? '#000' : '#1d4ed8'}">${fmtNum(r.totalAfter)} <span>ใบ</span></div></div>
        <div class="a4-kpi" style="border-color:${isBw ? '#000' : '#dc2626'};background:${isBw ? '#fff' : '#fef2f2'}"><div class="a4-kpi-lbl">วัสดุหายรวม</div><div class="a4-kpi-val" style="color:${isBw ? '#000' : '#dc2626'}">${fmtNum(r.totalLost)} <span>ใบ</span></div></div>
        <div class="a4-kpi" style="border-color:${isBw ? '#000' : '#16a34a'};background:${isBw ? '#fff' : '#f0fdf4'}"><div class="a4-kpi-lbl">วัสดุเพิ่มรวม</div><div class="a4-kpi-val" style="color:${isBw ? '#000' : '#15803d'}">+${fmtNum(r.totalAdded)} <span>ใบ</span></div></div>
      </div>

      <div class="a4-section-title">รายละเอียดการตรวจนับและปรับปรุงยอดวัสดุแยกตามสถานะ</div>
      <table class="a4-table">
        <thead>
          <tr>
            <th style="width:24%;text-align:left">สถานะวัสดุ</th>
            <th style="width:13%">ยอดก่อนปรับ</th>
            <th style="width:13%">ยอดหลังปรับ</th>
            <th style="width:16%">ผลต่าง</th>
            <th style="width:34%;text-align:left">หมายเหตุ / สาเหตุ</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
          <tr class="a4-total-row">
            <td style="text-align:left">รวมทั้งสิ้น</td>
            <td style="text-align:center">${fmtNum(r.totalBefore)}</td>
            <td style="text-align:center">${fmtNum(r.totalAfter)}</td>
            <td style="text-align:center">${resTxt(r.totalBefore, r.totalAfter)}</td>
            <td style="text-align:left">หายรวม ${fmtNum(r.totalLost)} ใบ · เพิ่มรวม ${fmtNum(r.totalAdded)} ใบ</td>
          </tr>
        </tbody>
      </table>
    </div>

    ${renderA4FooterHtml(r.actorName, ['ผู้ตรวจนับ / ผู้ปรับยอด', 'พยาน / เจ้าหน้าที่คลัง', 'ผู้อนุมัติ (ผู้จัดการ)'])}
  </div></div>`;
}

function drawA4CanvasChrome(
  g: CanvasRenderingContext2D,
  W: number,
  H: number,
  logo: HTMLImageElement | null,
  font: string,
  opts: { subtitle: string; title: string; docNo: string; dateStr: string; actorName?: string; bw?: boolean },
): { innerX: number; innerW: number; contentTop: number; sigTop: number } {
  const isBw = Boolean(opts.bw);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, W, H);

  const fx = Math.round((W * 30) / 210) + 2;
  const fy = Math.round((H * 25) / 297) + 2;
  const fw = W - fx - Math.round((W * 20) / 210) - 2;
  const fh = H - fy - Math.round((H * 20) / 297) - 2;

  roundRect(g, fx, fy, fw, fh, isBw ? 10 : 20);
  g.fillStyle = '#ffffff';
  g.fill();
  g.strokeStyle = isBw ? '#000000' : '#94a3b8';
  g.lineWidth = isBw ? 2.8 : 2.5;
  g.stroke();

  roundRect(g, fx + 7, fy + 7, fw - 14, fh - 14, isBw ? 6 : 15);
  g.strokeStyle = isBw ? '#000000' : '#e2e8f0';
  g.lineWidth = 1.2;
  g.stroke();

  const innerPad = 28;
  const innerX = fx + innerPad;
  const innerW = fw - innerPad * 2;
  const hdrY = fy + innerPad;
  const hdrH = 114;

  if (isBw) {
    roundRect(g, innerX, hdrY, innerW, hdrH, 8);
    g.fillStyle = '#ffffff';
    g.fill();
    g.strokeStyle = '#000000';
    g.lineWidth = 2;
    g.stroke();
    g.beginPath();
    g.moveTo(innerX + 2, hdrY + hdrH - 6);
    g.lineTo(innerX + innerW - 2, hdrY + hdrH - 6);
    g.lineWidth = 1.2;
    g.stroke();
  } else {
    const hg = g.createLinearGradient(innerX, hdrY, innerX + innerW, hdrY + hdrH);
    hg.addColorStop(0, '#1e3a8a');
    hg.addColorStop(0.65, '#1d4ed8');
    hg.addColorStop(1, '#2563eb');
    roundRect(g, innerX, hdrY, innerW, hdrH, 16);
    g.fillStyle = hg;
    g.fill();
  }

  if (logo) {
    const bwLogo = isBw ? makeGrayscaleLogoCanvas(logo, 84) : null;
    if (bwLogo) {
      g.drawImage(bwLogo, innerX + 20, hdrY + 15, 84, 84);
    } else {
      g.save();
      if (isBw && 'filter' in g) {
        (g as CanvasRenderingContext2D & { filter: string }).filter = 'grayscale(100%) contrast(115%)';
      }
      g.drawImage(logo, innerX + 20, hdrY + 15, 84, 84);
      g.restore();
    }
  } else {
    roundRect(g, innerX + 20, hdrY + 26, 84, 62, 12);
    g.fillStyle = isBw ? '#ffffff' : '#f59e0b';
    g.fill();
    if (isBw) {
      g.strokeStyle = '#000000';
      g.lineWidth = 2;
      g.stroke();
    }
    g.fillStyle = isBw ? '#000000' : '#1e293b';
    g.font = `800 30px ${font}`;
    g.textAlign = 'center';
    g.fillText('A&C', innerX + 62, hdrY + 58);
  }

  const maxTitleW = innerW - 120 - 270;
  g.fillStyle = isBw ? '#000000' : '#dbeafe';
  g.font = `600 20px ${font}`;
  g.textAlign = 'left';
  g.fillText(clipTextToWidth(g, opts.subtitle, maxTitleW), innerX + 120, hdrY + 34);

  g.fillStyle = isBw ? '#000000' : '#ffffff';
  g.font = `800 29px ${font}`;
  g.fillText(clipTextToWidth(g, opts.title, maxTitleW), innerX + 120, hdrY + 74);

  g.fillStyle = isBw ? '#000000' : '#e0f2fe';
  g.font = `600 18px ${font}`;
  g.textAlign = 'right';
  g.fillText(clipTextToWidth(g, `รหัสอ้างอิง ${opts.docNo}`, 240), innerX + innerW - 22, hdrY + 30);
  g.fillText(clipTextToWidth(g, `วันที่ ${opts.dateStr}`, 240), innerX + innerW - 22, hdrY + 58);
  if (opts.actorName) {
    g.fillText(clipTextToWidth(g, `ผู้จัดทำ ${opts.actorName}`, 240), innerX + innerW - 22, hdrY + 86);
  }

  const footerY = fy + fh - 28;
  g.strokeStyle = isBw ? '#000000' : '#e2e8f0';
  g.lineWidth = 1.2;
  g.beginPath();
  g.moveTo(innerX, footerY - 18);
  g.lineTo(innerX + innerW, footerY - 18);
  g.stroke();
  g.fillStyle = isBw ? '#000000' : '#64748b';
  g.font = `600 16px ${font}`;
  g.textAlign = 'left';
  g.fillText('ระบบเบิกตะกร้าและวัสดุ A&C Foods Supply', innerX, footerY, innerW * 0.55);
  g.textAlign = 'right';
  g.fillText('แบบฟอร์มมาตรฐาน · TH Sarabun New', innerX + innerW, footerY);

  return { innerX, innerW, contentTop: hdrY + hdrH + 22, sigTop: footerY - 166 };
}

function drawA4TableRow(
  g: CanvasRenderingContext2D,
  x: number,
  w: number,
  font: string,
  isBw: boolean,
  vals: string[],
  ratios: number[],
  y: number,
  rowH: number,
  opt: { bg: string; bold?: boolean; color?: string; alignLeftCols?: number[]; borderColor?: string; fontSize?: number },
) {
  g.fillStyle = opt.bg;
  g.fillRect(x, y, w, rowH);
  g.strokeStyle = opt.borderColor || (isBw ? '#000000' : '#cbd5e1');
  g.lineWidth = isBw ? 1.3 : 1.1;
  g.strokeRect(x, y, w, rowH);
  let cx = x;
  const fSize = opt.fontSize ?? 19;
  vals.forEach((v, idx) => {
    const cw = w * ratios[idx];
    g.strokeRect(cx, y, cw, rowH);
    g.fillStyle = opt.color || (isBw ? '#000000' : '#0f172a');
    g.font = `${opt.bold ? '700' : '400'} ${fSize}px ${font}`;
    const isLeft = opt.alignLeftCols?.includes(idx);
    g.textAlign = isLeft ? 'left' : 'center';
    let txt = v;
    while (g.measureText(txt).width > cw - 16 && txt.length > 1) txt = txt.slice(0, -1);
    if (txt !== v) txt = `${txt.slice(0, -1)}…`;
    g.fillText(txt, isLeft ? cx + 10 : cx + cw / 2, y + rowH / 2);
    cx += cw;
  });
}

function drawA4PerTypeTable(
  g: CanvasRenderingContext2D,
  x: number,
  w: number,
  startY: number,
  sigTop: number,
  font: string,
  isBw: boolean,
  bl: BucketLabelsMap,
  rows: { basketTypeName: string; inUse: number; empty: number; damaged: number; destroy: number; total: number; whName?: string }[],
  includeWhCol: boolean,
  reserveBelow: number,
): number {
  if (rows.length === 0) return startY;
  const hdrH = 34;
  const rowH = rows.length > 10 ? 28 : rows.length > 6 ? 32 : 36;
  const availH = sigTop - 52 - reserveBelow - (startY + 36 + hdrH + 20);
  const maxFit = Math.max(0, Math.floor(availH / rowH));
  if (maxFit < 1) return startY;

  let curY = startY;
  g.fillStyle = isBw ? '#000000' : '#0f766e';
  roundRect(g, x, curY, 6, 26, 3);
  g.fill();
  g.fillStyle = isBw ? '#000000' : '#134e4a';
  g.font = `800 22px ${font}`;
  g.textAlign = 'left';
  g.fillText('สรุปยอดแยกตามประเภท', x + 14, curY + 13);
  curY += 36;

  const ratios = includeWhCol ? [0.23, 0.21, 0.11, 0.11, 0.11, 0.11, 0.12] : [0.34, 0.13, 0.13, 0.13, 0.13, 0.14];
  const headers = includeWhCol
    ? ['คลังสินค้า', 'ประเภท', bl.inUse, bl.empty, bl.damaged, bl.destroy, 'รวม (ใบ)']
    : ['ประเภท', bl.inUse, bl.empty, bl.damaged, bl.destroy, 'รวม (ใบ)'];
  const leftCols = includeWhCol ? [0, 1] : [0];
  const cellFontSize = rowH < 32 ? 17 : 18;

  drawA4TableRow(g, x, w, font, isBw, headers, ratios, curY, hdrH, {
    bg: isBw ? '#e5e7eb' : '#0f766e',
    bold: true,
    color: isBw ? '#000000' : '#ffffff',
    alignLeftCols: leftCols,
    borderColor: isBw ? '#000000' : '#115e59',
    fontSize: 17,
  });
  curY += hdrH;

  const shown = rows.slice(0, maxFit);
  shown.forEach((r, idx) => {
    const vals = includeWhCol
      ? [r.whName || '-', r.basketTypeName, fmtNum(r.inUse), fmtNum(r.empty), fmtNum(r.damaged), fmtNum(r.destroy), fmtNum(r.total)]
      : [r.basketTypeName, fmtNum(r.inUse), fmtNum(r.empty), fmtNum(r.damaged), fmtNum(r.destroy), fmtNum(r.total)];
    drawA4TableRow(g, x, w, font, isBw, vals, ratios, curY, rowH, {
      bg: isBw || idx % 2 === 0 ? '#ffffff' : '#f0fdfa',
      bold: false,
      alignLeftCols: leftCols,
      fontSize: cellFontSize,
    });
    curY += rowH;
  });

  if (rows.length > shown.length) {
    g.fillStyle = isBw ? '#000000' : '#475569';
    g.font = `600 15px ${font}`;
    g.textAlign = 'center';
    g.fillText(`* แสดง ${shown.length} จาก ${rows.length} รายการ (ดูครบทั้งหมดได้ใน Excel / PDF)`, x + w / 2, curY + 14);
    curY += 20;
  }
  return curY + 20;
}

function drawA4Signatures(
  g: CanvasRenderingContext2D,
  x: number,
  w: number,
  sigTop: number,
  roles: string[],
  font: string,
  actorName?: string,
  bw = false,
) {
  g.strokeStyle = bw ? '#000000' : '#cbd5e1';
  g.lineWidth = 1.5;
  g.beginPath();
  g.moveTo(x, sigTop - 14);
  g.lineTo(x + w, sigTop - 14);
  g.stroke();

  const names = [
    actorName ? `( ${actorName} )` : '( .................................... )',
    '( .................................... )',
    '( .................................... )',
  ];
  roles.forEach((role, idx) => {
    const cx = x + (w / 3) * idx + w / 6;
    g.fillStyle = bw ? '#000000' : '#0f172a';
    g.font = `800 20px ${font}`;
    g.textAlign = 'center';
    g.fillText(role, cx, sigTop + 10);

    g.fillStyle = bw ? '#000000' : '#475569';
    g.font = `400 19px ${font}`;
    g.fillText('ลงชื่อ ........................................', cx, sigTop + 54);

    g.fillStyle = bw ? '#000000' : '#0f172a';
    g.font = `600 18px ${font}`;
    g.fillText(clipTextToWidth(g, names[idx], w / 3 - 20), cx, sigTop + 84);

    g.fillStyle = bw ? '#000000' : '#64748b';
    g.font = `400 17px ${font}`;
    g.fillText('วันที่ ........ / ........ / ........', cx, sigTop + 114);
  });
}

export async function exportStockJpeg(
  cards: StockCardDto[],
  movements: MovementDto[] | null,
  actorName = '',
  bw = false,
  opts?: {
    dateFrom?: string;
    dateTo?: string;
    tab?: MovementTabFilter;
    basketTypeLabel?: string;
    bucketLabels?: BucketLabelsMap;
  },
): Promise<void> {
  const bl = resolveBucketLabels(opts?.bucketLabels);
  const [, logo] = await Promise.all([ensureThaiFontsLoaded(), loadCompanyLogo()]);
  const FONT = A4_FONT;
  const W = A4_WIDTH;
  const H = A4_HEIGHT;
  const stamp = bangkokYmd();
  const docNo = `${movements !== null ? 'DOC-RPT' : 'DOC-SUM'}-${stamp.replace(/-/g, '')}`;
  const dateStr = cards[0]?.date || new Date().toLocaleDateString('en-GB');
  const scopeTitle = `${cards[0]?.name || 'ทุกคลัง'}${opts?.basketTypeLabel && opts.basketTypeLabel !== 'ทุกประเภท' ? ` · ${opts.basketTypeLabel}` : ''}`;

  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  g.textBaseline = 'middle';

  if (movements !== null) {
    const { innerX, innerW, contentTop, sigTop } = drawA4CanvasChrome(g, W, H, logo, FONT, {
      subtitle: 'A&C Foods Supply · ระบบเบิกตะกร้าและวัสดุ',
      title: `รายงานสรุปสต๊อกและความเคลื่อนไหววัสดุ (${scopeTitle})`,
      docNo,
      dateStr,
      actorName,
      bw,
    });

    let curY = contentTop;
    const drawSec = (txt: string) => {
      g.fillStyle = bw ? '#000000' : '#2563eb';
      roundRect(g, innerX, curY, 6, 26, 3);
      g.fill();
      g.fillStyle = bw ? '#000000' : '#1e3a8a';
      g.font = `800 23px ${FONT}`;
      g.textAlign = 'left';
      g.fillText(clipTextToWidth(g, txt, innerW - 14), innerX + 14, curY + 13);
      curY += 36;
    };

    const summary = cards[0];
    if (summary) {
      drawSec(`1. สรุปภาพรวมจำนวนวัสดุ (${summary.name})`);
      const rows = summary.rows;
      const gap = 12;
      const colW = (innerW - gap * 3) / 4;
      const boxH = 78;
      const kpiPal: Record<string, { b: string; bg: string; ink: string }> = {
        total: { b: '#334155', bg: '#f1f5f9', ink: '#0f172a' },
        inUse: { b: '#2563eb', bg: '#eff6ff', ink: '#1d4ed8' },
        empty: { b: '#0ea5e9', bg: '#f0f9ff', ink: '#0369a1' },
        damaged: { b: '#ef4444', bg: '#fef2f2', ink: '#dc2626' },
        destroy: { b: '#64748b', bg: '#f8fafc', ink: '#475569' },
        transit: { b: '#0d9488', bg: '#f0fdfa', ink: '#0f766e' },
        review: { b: '#f59e0b', bg: '#fffbeb', ink: '#b45309' },
      };
      rows.forEach((r, idx) => {
        const col = idx % 4;
        const rowIdx = Math.floor(idx / 4);
        const span = rows.length === 7 && idx === 6 ? 2 : 1;
        const bx = innerX + col * (colW + gap);
        const by = curY + rowIdx * (boxH + gap);
        const bwBox = colW * span + gap * (span - 1);
        const pal = bw
          ? { b: '#000000', bg: r.key === 'total' ? '#f3f4f6' : '#ffffff', ink: '#000000' }
          : kpiPal[r.key] || kpiPal.total;
        roundRect(g, bx, by, bwBox, boxH, bw ? 8 : 12);
        g.fillStyle = pal.bg;
        g.fill();
        g.strokeStyle = pal.b;
        g.lineWidth = 1.8;
        g.stroke();

        g.fillStyle = bw ? '#000000' : '#475569';
        g.font = `700 17px ${FONT}`;
        g.textAlign = 'left';
        g.fillText(clipTextToWidth(g, r.label, bwBox - 28), bx + 14, by + 24);
        g.fillStyle = pal.ink;
        g.font = `800 30px ${FONT}`;
        g.fillText(`${fmtNum(r.value)} ใบ`, bx + 14, by + 55, bwBox - 28);
      });
      const numRows = Math.ceil(rows.length / 4);
      curY += numRows * (boxH + gap) + 12;
    }

    const whList = cards.length > 1 ? cards.slice(1) : cards;
    const grandDenom = summary?.rows.find((r) => r.key === 'total')?.value || 1;
    drawSec('2. ตารางสรุปยอดคงเหลือแยกตามคลังสินค้า');
    const tRatios = [0.25, 0.13, 0.12, 0.12, 0.12, 0.14, 0.12];
    const tHeaders = ['คลังสินค้า', bl.inUse, bl.empty, bl.damaged, bl.destroy, 'รวม (ใบ)', 'สัดส่วน'];
    const rowH = 42;
    const reserveSysRows = cards.length > 1 && summary ? 4 : 1;
    const maxWhFit = Math.max(0, Math.floor((sigTop - curY - 276) / rowH) - reserveSysRows);
    const drawTRow = (
      vals: string[],
      ratios: number[],
      y: number,
      h: number,
      opt: { bg: string; bold?: boolean; color?: string; alignLeftCols?: number[]; borderColor?: string; fontSize?: number },
    ) => drawA4TableRow(g, innerX, innerW, FONT, bw, vals, ratios, y, h, opt);

    drawTRow(tHeaders, tRatios, curY, rowH, {
      bg: bw ? '#e5e7eb' : '#1d4ed8',
      bold: true,
      color: bw ? '#000000' : '#ffffff',
      alignLeftCols: [0],
      borderColor: bw ? '#000000' : '#1e40af',
      fontSize: 17,
    });
    curY += rowH;

    whList.slice(0, maxWhFit).forEach((wc, idx) => {
      const gv = (k: string) => wc.rows.find((r) => r.key === k)?.value ?? 0;
      const tot = gv('total');
      drawTRow(
        [
          wc.name,
          fmtNum(gv('inUse')),
          fmtNum(gv('empty')),
          fmtNum(gv('damaged')),
          fmtNum(gv('destroy')),
          fmtNum(tot),
          `${((tot / grandDenom) * 100).toFixed(1)}%`,
        ],
        tRatios,
        curY,
        rowH,
        { bg: bw || idx % 2 === 0 ? '#ffffff' : '#f8fafc', bold: false, alignLeftCols: [0] },
      );
      curY += rowH;
    });

    if (cards.length > 1 && summary) {
      const gv = (k: string) => summary.rows.find((r) => r.key === k)?.value ?? 0;
      const transitVal = gv('transit');
      const reviewVal = gv('review');
      drawTRow(
        [
          'ระหว่างขนส่ง (บนรถขนส่ง)',
          '-',
          '-',
          '-',
          '-',
          fmtNum(transitVal),
          `${((transitVal / grandDenom) * 100).toFixed(1)}%`,
        ],
        tRatios,
        curY,
        rowH,
        {
          bg: bw ? '#ffffff' : '#f5f3ff',
          bold: true,
          color: bw ? '#000000' : '#5b21b6',
          alignLeftCols: [0],
        },
      );
      curY += rowH;
      drawTRow(
        [
          'รอตรวจสอบ (วัสดุหาย)',
          '-',
          '-',
          '-',
          '-',
          fmtNum(reviewVal),
          `${((reviewVal / grandDenom) * 100).toFixed(1)}%`,
        ],
        tRatios,
        curY,
        rowH,
        {
          bg: bw ? '#ffffff' : '#fffbeb',
          bold: true,
          color: bw ? '#000000' : '#b45309',
          alignLeftCols: [0],
        },
      );
      curY += rowH;
      drawTRow(
        ['รวมวัสดุทั้งระบบ', fmtNum(gv('inUse')), fmtNum(gv('empty')), fmtNum(gv('damaged')), fmtNum(gv('destroy')), fmtNum(gv('total')), gv('total') > 0 ? '100.0%' : '0.0%'],
        tRatios,
        curY,
        rowH,
        {
          bg: bw ? '#f3f4f6' : '#dcfce7',
          bold: true,
          color: bw ? '#000000' : '#14532d',
          alignLeftCols: [0],
          borderColor: bw ? '#000000' : '#15803d',
        },
      );
      curY += rowH;
    }

    if (whList.length > maxWhFit) {
      g.fillStyle = bw ? '#000000' : '#475569';
      g.font = `600 19px ${FONT}`;
      g.textAlign = 'left';
      g.fillText(`แสดง ${maxWhFit} จาก ${whList.length} คลัง · ดูทั้งหมดใน Excel หรือ PDF`, innerX, curY + 11, innerW);
      curY += 22;
    }
    curY += 22;

    if (whList.some((wc) => (wc.perType?.length ?? 0) > 0)) {
      const flatTypeRows = whList.flatMap((wc) => (wc.perType || []).map((pt) => ({ ...pt, whName: wc.name })));
      const moveReserve = movements.length > 0 ? 74 + Math.min(3, movements.length) * 38 + 22 : 128;
      curY = drawA4PerTypeTable(g, innerX, innerW, curY, sigTop, FONT, bw, bl, flatTypeRows, true, moveReserve);
    }

    const availMoveH = sigTop - 44 - (curY + 36 + 38);
    const maxMovesFit = Math.max(0, Math.floor(availMoveH / 38));
    const shownMoves = movements.slice(0, maxMovesFit);
    const hasTruncMoves = movements.length > shownMoves.length;
    const filterTags = [
      opts?.basketTypeLabel && opts.basketTypeLabel !== 'ทุกประเภท' ? `ประเภท: ${opts.basketTypeLabel}` : '',
      opts?.tab && opts.tab !== 'all' ? MOVEMENT_TAB_LABELS[opts.tab] : '',
      opts?.dateFrom || opts?.dateTo ? `${opts?.dateFrom || '…'} ถึง ${opts?.dateTo || '…'}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const countTag = hasTruncMoves
      ? `แสดง ${shownMoves.length} จาก ${movements.length} รายการ`
      : `${movements.length} รายการ`;
    drawSec(`3. รายการความเคลื่อนไหววัสดุ (${[filterTags, countTag].filter(Boolean).join(' · ')})`);

    const mRatios = [0.04, 0.14, 0.11, 0.13, 0.13, 0.07, 0.12, 0.26];
    const mHeaders = ['#', 'วัน-เวลา', 'รายการ', 'ต้นทาง', 'ปลายทาง', 'จำนวน', 'ผู้ดำเนินการ', 'รหัสงาน / หมายเหตุ'];
    const mRowH = 38;
    if (curY + mRowH * 2 <= sigTop - 16) {
      drawTRow(mHeaders, mRatios, curY, mRowH, {
        bg: bw ? '#e5e7eb' : '#1d4ed8',
        bold: true,
        color: bw ? '#000000' : '#ffffff',
        alignLeftCols: [3, 4, 6, 7],
        borderColor: bw ? '#000000' : '#1e40af',
      });
      curY += mRowH;
      if (shownMoves.length === 0) {
        drawTRow(
          [
            movements.length > 0
              ? `พื้นที่หน้ากระดาษเต็ม (${movements.length} รายการ) — ดูทั้งหมดใน Excel (.xlsx) หรือ PDF`
              : 'ไม่มีรายการเคลื่อนไหวในช่วงที่เลือก',
          ],
          [1],
          curY,
          mRowH,
          { bg: '#ffffff', color: bw ? '#000000' : '#64748b' },
        );
      } else {
        shownMoves.forEach((m, idx) => {
          drawTRow(
            [
              String(idx + 1),
              formatThaiTime(m.at, BANGKOK_TZ),
              m.type,
              m.fromWarehouseName,
              m.toWarehouseName || '-',
              fmtNum(m.qty),
              m.actorName,
              [m.basketTypeName ? `[${m.basketTypeName}]` : '', m.transferId, m.note].filter(Boolean).join(' · ') || '-',
            ],
            mRatios,
            curY,
            mRowH,
            { bg: bw || idx % 2 === 0 ? '#ffffff' : '#f8fafc', alignLeftCols: [3, 4, 6, 7] },
          );
          curY += mRowH;
        });
        if (hasTruncMoves && curY + 24 <= sigTop) {
          g.fillStyle = bw ? '#000000' : '#475569';
          g.font = `600 16px ${FONT}`;
          g.textAlign = 'center';
          g.fillText(
            `* แสดงสูงสุด ${shownMoves.length} รายการล่าสุดบนภาพสรุป 1 หน้า (จากทั้งหมด ${fmtNum(movements.length)} รายการ) — ดูครบทั้งหมดได้ใน Excel (.xlsx) หรือ PDF`,
            innerX + innerW / 2,
            curY + 18,
          );
        }
      }
    }

    drawA4Signatures(g, innerX, innerW, sigTop, ['ผู้จัดทำรายงาน', 'ผู้ตรวจสอบ', 'ผู้อนุมัติ (ผู้จัดการ)'], FONT, actorName, bw);
    const outBlob = await canvasToJpegBlob(cv);
    downloadBlob(outBlob, `ac-basket-report${bw ? '-BW' : ''}-${stamp}.jpg`);
    return;
  }

  const { innerX, innerW, contentTop, sigTop } = drawA4CanvasChrome(g, W, H, logo, FONT, {
    subtitle: 'A&C Foods Supply · ระบบเบิกตะกร้าและวัสดุ',
    title: `ใบสรุปยอดสต๊อกวัสดุหมุนเวียนประจำวัน (${scopeTitle})`,
    docNo,
    dateStr,
    actorName,
    bw,
  });

  let y = contentTop + 4;
  const summary = cards[0];
  const totalVal = summary?.rows.find((r) => r.key === 'total')?.value ?? 0;

  const heroH = 128;
  roundRect(g, innerX, y, innerW, heroH, bw ? 10 : 18);
  if (bw) {
    g.fillStyle = '#f8fafc';
  } else {
    const heroG = g.createLinearGradient(innerX, y, innerX + innerW, y + heroH);
    heroG.addColorStop(0, '#eff6ff');
    heroG.addColorStop(1, '#dbeafe');
    g.fillStyle = heroG;
  }
  g.fill();
  g.strokeStyle = bw ? '#000000' : '#93c5fd';
  g.lineWidth = bw ? 2.2 : 2;
  g.stroke();

  g.fillStyle = bw ? '#000000' : '#1e3a8a';
  g.font = `700 24px ${FONT}`;
  g.textAlign = 'left';
  g.fillText(clipTextToWidth(g, `ยอดวัสดุคงเหลือทั้งหมด — ${scopeTitle}`, innerW - 350), innerX + 32, y + 40);
  g.fillStyle = bw ? '#000000' : '#475569';
  g.font = `600 19px ${FONT}`;
  g.fillText(clipTextToWidth(g, `ข้อมูล ณ วันที่ ${dateStr}`, innerW - 350), innerX + 32, y + 82);
  g.fillStyle = bw ? '#000000' : '#1d4ed8';
  g.font = `800 58px ${FONT}`;
  g.textAlign = 'right';
  g.fillText(`${fmtNum(totalVal)} ใบ`, innerX + innerW - 32, y + 66);
  y += heroH + 26;

  if (summary) {
    g.fillStyle = bw ? '#000000' : '#2563eb';
    roundRect(g, innerX, y, 6, 28, 3);
    g.fill();
    g.fillStyle = bw ? '#000000' : '#1e3a8a';
    g.font = `800 25px ${FONT}`;
    g.textAlign = 'left';
    g.fillText(clipTextToWidth(g, `สรุปสถานะวัสดุ (${summary.name})`, innerW - 16), innerX + 16, y + 14);
    y += 42;

    const pillH = cards.length > 1 ? 66 : 86;
    const pillGap = cards.length > 1 ? 12 : 16;
    const denom = totalVal || 1;
    for (const r of summary.rows) {
      const col = JPEG_PILL_COLORS[r.key];
      roundRect(g, innerX, y, innerW, pillH, bw ? 10 : 16);
      if (bw) {
        g.fillStyle = r.key === 'total' ? '#e5e7eb' : '#ffffff';
      } else {
        const pg = g.createLinearGradient(innerX, y, innerX + innerW, y);
        pg.addColorStop(0, col.c1);
        pg.addColorStop(1, col.c2);
        g.fillStyle = pg;
      }
      g.fill();
      g.strokeStyle = bw ? '#000000' : 'rgba(15, 23, 42, 0.12)';
      g.lineWidth = bw ? 1.8 : 1.4;
      g.stroke();

      g.fillStyle = bw ? '#000000' : '#0f172a';
      g.font = `800 ${cards.length > 1 ? 25 : 28}px ${FONT}`;
      g.textAlign = 'left';
      g.fillText(clipTextToWidth(g, r.label, innerW - 340), innerX + 28, y + pillH / 2);

      const pct = `${((r.value / denom) * 100).toFixed(1)}%`;
      const badgeW = 104;
      const badgeX = innerX + innerW - 296;
      roundRect(g, badgeX, y + pillH / 2 - 20, badgeW, 40, 20);
      g.fillStyle = bw ? '#ffffff' : 'rgba(255, 255, 255, 0.88)';
      g.fill();
      if (bw) {
        g.strokeStyle = '#000000';
        g.lineWidth = 1.4;
        g.stroke();
      }
      g.fillStyle = bw ? '#000000' : '#1e3a8a';
      g.font = `800 21px ${FONT}`;
      g.textAlign = 'center';
      g.fillText(pct, badgeX + badgeW / 2, y + pillH / 2 + 1);

      g.strokeStyle = bw ? '#000000' : 'rgba(15, 23, 42, 0.16)';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(innerX + innerW - 178, y + 14);
      g.lineTo(innerX + innerW - 178, y + pillH - 14);
      g.stroke();

      g.fillStyle = bw ? '#000000' : col.text || '#0f172a';
      g.font = `800 ${cards.length > 1 ? 28 : 34}px ${FONT}`;
      g.textAlign = 'right';
      g.fillText(`${fmtNum(r.value)} ใบ`, innerX + innerW - 26, y + pillH / 2);
      y += pillH + pillGap;
    }
  }

  if (cards.length > 1) {
    y += 14;
    const whCards = cards.slice(1);
    g.fillStyle = bw ? '#000000' : '#2563eb';
    roundRect(g, innerX, y, 6, 28, 3);
    g.fill();
    g.fillStyle = bw ? '#000000' : '#1e3a8a';
    g.font = `800 24px ${FONT}`;
    g.textAlign = 'left';
    g.fillText('สรุปยอดแยกตามคลังสินค้า', innerX + 16, y + 14);
    y += 40;

    const availBoxH = sigTop - y - 56;
    const maxBoxes = Math.min(whCards.length, availBoxH >= 266 ? 6 : 3);
    const cols = maxBoxes <= 3 ? maxBoxes : maxBoxes === 4 ? 2 : 3;
    const rowsNeeded = Math.ceil(maxBoxes / cols);
    const cGap = 14;
    const cardW = (innerW - cGap * (cols - 1)) / cols;
    const cardH = Math.min(rowsNeeded === 1 ? 225 : 138, (availBoxH - cGap * (rowsNeeded - 1)) / rowsNeeded);
    const whGradPal = [
      { c1: '#2563eb', c2: '#1e40af' },
      { c1: '#10b981', c2: '#047857' },
      { c1: '#8b5cf6', c2: '#6d28d9' },
      { c1: '#f97316', c2: '#c2410c' },
      { c1: '#ec4899', c2: '#be185d' },
      { c1: '#65a30d', c2: '#3f6212' },
    ];
    whCards.slice(0, maxBoxes).forEach((wc, idx) => {
      const ci = idx % cols;
      const ri = Math.floor(idx / cols);
      const wx = innerX + ci * (cardW + cGap);
      const wy = y + ri * (cardH + cGap);
      const gp = whGradPal[idx % whGradPal.length];
      roundRect(g, wx, wy, cardW, cardH, bw ? 10 : 16);
      if (bw) {
        g.fillStyle = '#ffffff';
        g.fill();
        g.strokeStyle = '#000000';
        g.lineWidth = 2;
        g.stroke();
      } else {
        const wg = g.createLinearGradient(wx, wy, wx + cardW, wy + cardH);
        wg.addColorStop(0, gp.c1);
        wg.addColorStop(1, gp.c2);
        g.fillStyle = wg;
        g.fill();
      }
      const gv = (k: string) => wc.rows.find((r) => r.key === k)?.value ?? 0;
      const isTwoRow = rowsNeeded > 1;
      g.fillStyle = bw ? '#000000' : '#ffffff';
      g.font = `800 ${isTwoRow ? 20 : 24}px ${FONT}`;
      g.textAlign = 'left';
      g.fillText(clipTextToWidth(g, wc.name, cardW - 40), wx + 20, wy + (isTwoRow ? 26 : 36));
      g.font = `800 ${isTwoRow ? 32 : 44}px ${FONT}`;
      g.fillText(`${fmtNum(gv('total'))} ใบ`, wx + 20, wy + (isTwoRow ? 62 : 88));
      g.fillStyle = bw ? '#000000' : 'rgba(255,255,255,0.92)';
      g.font = `700 ${isTwoRow ? 15 : 18}px ${FONT}`;
      const halfTextW = cardW / 2 - 22;
      g.fillText(clipTextToWidth(g, `${bl.inUse}: ${fmtNum(gv('inUse'))}`, halfTextW), wx + 20, wy + (isTwoRow ? 94 : 136));
      g.fillText(
        clipTextToWidth(g, `${bl.empty}: ${fmtNum(gv('empty'))}`, halfTextW),
        wx + cardW / 2 + 2,
        wy + (isTwoRow ? 94 : 136),
      );
      g.fillText(
        clipTextToWidth(g, `${bl.damaged}: ${fmtNum(gv('damaged'))}`, halfTextW),
        wx + 20,
        wy + (isTwoRow ? 116 : 166),
      );
      g.fillText(
        clipTextToWidth(g, `${bl.destroy}: ${fmtNum(gv('destroy'))}`, halfTextW),
        wx + cardW / 2 + 2,
        wy + (isTwoRow ? 116 : 166),
      );
    });
    if (whCards.length > maxBoxes) {
      const noteY = y + rowsNeeded * cardH + (rowsNeeded - 1) * cGap;
      g.fillStyle = bw ? '#000000' : '#475569';
      g.font = `600 16px ${FONT}`;
      g.textAlign = 'center';
      g.fillText(
        `* แสดง ${maxBoxes} จาก ${whCards.length} คลัง — ดูครบทุกคลังได้ใน Excel (.xlsx) หรือ PDF`,
        innerX + innerW / 2,
        noteY + 18,
      );
    }
  } else if (summary?.perType && summary.perType.length > 0) {
    drawA4PerTypeTable(g, innerX, innerW, y + 14, sigTop, FONT, bw, bl, summary.perType, false, 16);
  }

  drawA4Signatures(g, innerX, innerW, sigTop, ['ผู้จัดทำรายงาน', 'ผู้ตรวจสอบ', 'ผู้อนุมัติ (ผู้จัดการ)'], FONT, actorName, bw);
  const outBlob = await canvasToJpegBlob(cv);
  downloadBlob(outBlob, `ac-basket-stock${bw ? '-BW' : ''}-${stamp}.jpg`);
}

export async function exportAdjustmentJpeg(
  r: AdjustmentReportDto,
  bw = false,
  bucketLabels?: BucketLabelsMap,
): Promise<void> {
  const bl = resolveBucketLabels(bucketLabels);
  const [, logo] = await Promise.all([ensureThaiFontsLoaded(), loadCompanyLogo()]);
  const FONT = A4_FONT;
  const W = A4_WIDTH;
  const H = A4_HEIGHT;

  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  g.textBaseline = 'middle';

  const { innerX, innerW, contentTop, sigTop } = drawA4CanvasChrome(g, W, H, logo, FONT, {
    subtitle: 'A&C Foods Supply · ระบบเบิกตะกร้าและวัสดุ',
    title: `ใบรายงานการปรับปรุงยอดวัสดุหมุนเวียน — ${r.warehouseName}${r.basketTypeName ? ` (${r.basketTypeName})` : ''}`,
    docNo: r.id,
    dateStr: formatThaiTime(r.createdAt, BANGKOK_TZ),
    actorName: r.actorName,
    bw,
  });

  let y = contentTop;
  const kpis = [
    { lbl: 'ยอดรวมก่อนปรับ', val: `${fmtNum(r.totalBefore)} ใบ`, b: '#334155', bg: '#f8fafc', ink: '#0f172a' },
    { lbl: 'ยอดรวมหลังปรับ (นับจริง)', val: `${fmtNum(r.totalAfter)} ใบ`, b: '#2563eb', bg: '#eff6ff', ink: '#1d4ed8' },
    { lbl: 'วัสดุหายรวม', val: `${fmtNum(r.totalLost)} ใบ`, b: '#dc2626', bg: '#fef2f2', ink: '#dc2626' },
    { lbl: 'วัสดุเพิ่มรวม', val: `+${fmtNum(r.totalAdded)} ใบ`, b: '#16a34a', bg: '#f0fdf4', ink: '#15803d' },
  ];
  const gap = 14;
  const boxW = (innerW - gap * 3) / 4;
  kpis.forEach((k, idx) => {
    const bx = innerX + idx * (boxW + gap);
    roundRect(g, bx, y, boxW, 94, bw ? 8 : 14);
    g.fillStyle = bw ? '#ffffff' : k.bg;
    g.fill();
    g.strokeStyle = bw ? '#000000' : k.b;
    g.lineWidth = 2;
    g.stroke();
    g.fillStyle = bw ? '#000000' : '#475569';
    g.font = `700 18px ${FONT}`;
    g.textAlign = 'left';
    g.fillText(k.lbl, bx + 16, y + 30);
    g.fillStyle = bw ? '#000000' : k.ink;
    g.font = `800 34px ${FONT}`;
    g.fillText(k.val, bx + 16, y + 66);
  });
  y += 126;

  g.fillStyle = bw ? '#000000' : '#2563eb';
  roundRect(g, innerX, y, 6, 28, 3);
  g.fill();
  g.fillStyle = bw ? '#000000' : '#1e3a8a';
  g.font = `800 24px ${FONT}`;
  g.textAlign = 'left';
  g.fillText('รายละเอียดการตรวจนับและปรับปรุงยอดวัสดุแยกตามสถานะ', innerX + 16, y + 14);
  y += 42;

  const ratios = [0.24, 0.13, 0.13, 0.16, 0.34];
  const rowH = 64;
  const drawRow = (vals: string[], bg: string, _bold = false, color = '#0f172a') => {
    g.fillStyle = bg;
    g.fillRect(innerX, y, innerW, rowH);
    g.strokeStyle = bw ? '#000000' : '#94a3b8';
    g.lineWidth = bw ? 1.4 : 1.2;
    g.strokeRect(innerX, y, innerW, rowH);
    let cx = innerX;
    vals.forEach((v, idx) => {
      const cw = innerW * ratios[idx];
      g.strokeRect(cx, y, cw, rowH);
      g.fillStyle = color;
      g.font = `700 ${idx === 4 ? 20 : 23}px ${FONT}`;
      g.textAlign = idx === 0 || idx === 4 ? 'left' : 'center';
      let txt = String(v);
      const maxW = cw - 20;
      while (g.measureText(txt).width > maxW && txt.length > 1) txt = txt.slice(0, -1);
      if (txt !== String(v)) txt = `${txt.slice(0, -1)}…`;
      g.fillText(txt, idx === 0 || idx === 4 ? cx + 14 : cx + cw / 2, y + rowH / 2);
      cx += cw;
    });
    y += rowH;
  };

  const diffTxt = (b: number, a: number) =>
    a < b ? `หาย ${fmtNum(b - a)} ใบ` : a > b ? `เพิ่ม +${fmtNum(a - b)} ใบ` : 'ไม่เปลี่ยน';
  const rowBgMap: Record<string, string> = {
    inUse: '#eff6ff',
    empty: '#f0f9ff',
    damaged: '#fef2f2',
    destroy: '#f8fafc',
  };

  drawRow(['สถานะวัสดุ', 'ยอดก่อนปรับ', 'ยอดหลังปรับ', 'ผลต่าง', 'หมายเหตุ / สาเหตุ'], bw ? '#e5e7eb' : '#1d4ed8', true, bw ? '#000000' : '#ffffff');
  for (const row of r.rows) {
    drawRow(
      [bl[row.bucket], fmtNum(row.before), fmtNum(row.after), diffTxt(row.before, row.after), row.note || '-'],
      bw ? '#ffffff' : rowBgMap[row.bucket],
      true,
      bw ? '#000000' : '#0f172a',
    );
  }
  drawRow(
    ['รวมทั้งสิ้น', fmtNum(r.totalBefore), fmtNum(r.totalAfter), diffTxt(r.totalBefore, r.totalAfter), `หายรวม ${fmtNum(r.totalLost)} ใบ · เพิ่มรวม ${fmtNum(r.totalAdded)} ใบ`],
    bw ? '#f3f4f6' : '#dcfce7',
    true,
    bw ? '#000000' : '#14532d',
  );

  drawA4Signatures(g, innerX, innerW, sigTop, ['ผู้ตรวจนับ / ผู้ปรับยอด', 'พยาน / เจ้าหน้าที่คลัง', 'ผู้อนุมัติ (ผู้จัดการ)'], FONT, r.actorName, bw);

  const outBlob = await canvasToJpegBlob(cv);
  downloadBlob(outBlob, `ac-basket-adjust${bw ? '-BW' : ''}-${bangkokYmd(r.createdAt)}.jpg`);
}

export function exportAdjustmentXlsx(rep: AdjustmentReportDto, bw = false, bucketLabels?: BucketLabelsMap): void {
  const bl = resolveBucketLabels(bucketLabels);
  const styleByBucket = {
    inUse: 'inUseOrange',
    empty: 'emptySky',
    damaged: 'damagedYellow',
    destroy: 'destroyGray',
  } as const;

  const firstRow = 4;
  const lastRow = firstRow + rep.rows.length - 1;
  const totalRow = lastRow + 1;

  const xlsx = buildXlsxBytes(
    [
      {
        name: 'รายงานปรับปรุงยอดวัสดุ',
        colWidths: [22, 13, 13, 16, 36],
        rowHeights: { 0: 34, 1: 24, 2: 26, [totalRow - 1]: 28, [totalRow + 1]: 24 },
        pageSetup: { printTitleRows: 3 },
        merges: [
          { s: { r: 0, c: 0 }, e: { r: 0, c: 4 } },
          { s: { r: 1, c: 0 }, e: { r: 1, c: 4 } },
          { s: { r: totalRow + 1, c: 0 }, e: { r: totalRow + 1, c: 1 } },
          { s: { r: totalRow + 1, c: 2 }, e: { r: totalRow + 1, c: 3 } },
          { s: { r: totalRow + 2, c: 0 }, e: { r: totalRow + 2, c: 1 } },
          { s: { r: totalRow + 2, c: 2 }, e: { r: totalRow + 2, c: 3 } },
          { s: { r: totalRow + 3, c: 0 }, e: { r: totalRow + 3, c: 1 } },
          { s: { r: totalRow + 3, c: 2 }, e: { r: totalRow + 3, c: 3 } },
        ],
        rows: [
          [
            { value: `A&C Foods Supply — ใบรายงานการปรับปรุงยอดวัสดุหมุนเวียน (${rep.warehouseName}${rep.basketTypeName ? ` · ${rep.basketTypeName}` : ''})`, style: 'titleBlue' },
            { value: '', style: 'titleBlue' },
            { value: '', style: 'titleBlue' },
            { value: '', style: 'titleBlue' },
            { value: '', style: 'titleBlue' },
          ],
          [
            { value: `รหัสรายการ ${rep.id} · วันที่ ${formatThaiTime(rep.createdAt, BANGKOK_TZ)} · ผู้ดำเนินการ ${rep.actorName}`, style: 'dateOrange' },
            { value: '', style: 'dateOrange' },
            { value: '', style: 'dateOrange' },
            { value: '', style: 'dateOrange' },
            { value: '', style: 'dateOrange' },
          ],
          [
            { value: 'สถานะวัสดุ', style: 'headerBlue' },
            { value: 'ก่อนปรับ', style: 'headerBlue' },
            { value: 'หลังปรับ', style: 'headerBlue' },
            { value: 'ผลต่าง (ใบ)', style: 'headerBlue' },
            { value: 'หมายเหตุ / สาเหตุ', style: 'headerBlue' },
          ],
          ...rep.rows.map((r, idx) => {
            const st = styleByBucket[r.bucket];
            const rNum = firstRow + idx;
            return [
              { value: bl[r.bucket], style: st },
              { value: r.before, style: st },
              { value: r.after, style: st },
              { value: r.after - r.before, formula: `C${rNum}-B${rNum}`, style: 'diffCenter' as const },
              { value: r.note || '-', style: st },
            ];
          }),
          [
            { value: 'รวมทั้งสิ้น', style: 'totalGreen' },
            { value: rep.totalBefore, formula: `SUM(B${firstRow}:B${lastRow})`, style: 'totalGreenNum' },
            { value: rep.totalAfter, formula: `SUM(C${firstRow}:C${lastRow})`, style: 'totalGreenNum' },
            { value: rep.totalAfter - rep.totalBefore, formula: `C${totalRow}-B${totalRow}`, style: 'totalGreenDiff' },
            { value: `หายรวม ${rep.totalLost} ใบ · เพิ่มรวม ${rep.totalAdded} ใบ`, style: 'totalGreen' },
          ],
          [
            { value: '', style: 'signature' },
            { value: '', style: 'signature' },
            { value: '', style: 'signature' },
            { value: '', style: 'signature' },
            { value: '', style: 'signature' },
          ],
          [
            { value: 'ผู้ตรวจนับ / ผู้ปรับยอด', style: 'signatureBold' },
            { value: '', style: 'signatureBold' },
            { value: 'พยาน / เจ้าหน้าที่คลัง', style: 'signatureBold' },
            { value: '', style: 'signatureBold' },
            { value: 'ผู้อนุมัติ (ผู้จัดการ)', style: 'signatureBold' },
          ],
          [
            { value: 'ลงชื่อ ..............................', style: 'signature' },
            { value: '', style: 'signature' },
            { value: 'ลงชื่อ ..............................', style: 'signature' },
            { value: '', style: 'signature' },
            { value: 'ลงชื่อ ..............................', style: 'signature' },
          ],
          [
            { value: `( ${rep.actorName} ) วันที่ .../..../...`, style: 'signature' },
            { value: '', style: 'signature' },
            { value: '( .......................... ) วันที่ .../..../...', style: 'signature' },
            { value: '', style: 'signature' },
            { value: '( .......................... ) วันที่ .../..../...', style: 'signature' },
          ],
        ],
      },
    ],
    { monochrome: bw },
  );

  downloadBlob(
    new Blob([new Uint8Array(xlsx)], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    `ac-basket-adjust${bw ? '-BW' : ''}-${bangkokYmd(rep.createdAt)}.xlsx`,
  );
}

export type ConsumablesTotalFormula =
  | { type: 'sum' }
  | { type: 'sumif'; criteriaCol: number; criteria: string };

export interface ConsumablesA4Section {
  name: string;
  rows: (string | number)[][];
  colWidths: number[];
  currencyColumn?: number;
  currencyColumns?: number[];
  unitCostColumns?: number[];
  alignLeftCols?: number[];
  totalFormulas?: Record<number, ConsumablesTotalFormula>;
}

function formatConsumablesCellValue(cell: string | number, isCurrency: boolean, isUnitCost = false): string {
  if (typeof cell === 'string') return cell;
  if (isUnitCost) {
    return cell.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  }
  return isCurrency
    ? cell.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : formatQty(cell);
}

function excelColLetter(index0: number): string {
  let n = index0 + 1;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function buildConsumablesXlsxBytes(
  sections: ConsumablesA4Section[],
  opts: { scope: string; period: string; actorName: string; bw?: boolean },
): Uint8Array {
  const usedNames = new Set<string>();
  const subTitle = `${opts.scope} · ${opts.period}`;
  const subRowH = subTitle.length > 75 ? 44 : 30;
  const dateLine = `วันที่ออกรายงาน ${formatBuddhistDateTime()} · ผู้จัดทำ ${opts.actorName}`;

  const sheets: XlsxSheetInput[] = sections.map(
    ({ name, rows: [hdr, ...body], colWidths, currencyColumn, currencyColumns, unitCostColumns, totalFormulas }) => {
      const curSet = new Set(currencyColumns ?? (currencyColumn !== undefined ? [currencyColumn] : []));
      const unitSet = new Set(unitCostColumns ?? []);
      const colsCount = hdr.length;

      let sheetName = name.replace(/[\\/*?:[\]]/g, '').slice(0, 31) || 'Report';
      if (usedNames.has(sheetName)) {
        const suffix = `_${usedNames.size + 1}`;
        sheetName = `${sheetName.slice(0, 31 - suffix.length)}${suffix}`;
      }
      usedNames.add(sheetName);

      const merges: { s: { r: number; c: number }; e: { r: number; c: number } }[] = [0, 1, 2].map((r) => ({
        s: { r, c: 0 },
        e: { r, c: Math.max(0, colsCount - 1) },
      }));

      const lastRow = body[body.length - 1];
      const hasTotalRow = Boolean(lastRow && typeof lastRow[0] === 'string' && lastRow[0].startsWith('รวมทั้งหมด'));
      const dataRowCount = hasTotalRow ? body.length - 1 : body.length;
      const firstDataExcelRow = 5;
      const lastDataExcelRow = firstDataExcelRow + Math.max(0, dataRowCount - 1);

      const bodyXlsxRows: XlsxCell[][] =
        body.length === 0
          ? (() => {
              if (colsCount > 1) merges.push({ s: { r: 4, c: 0 }, e: { r: 4, c: colsCount - 1 } });
              return [
                Array.from({ length: colsCount }, (_, idx) => ({
                  value: idx === 0 ? 'ไม่พบข้อมูลตามตัวกรองที่เลือก' : '',
                  style: 'center' as const,
                })),
              ];
            })()
          : body.map((row, rowIdx) => {
              const isTotalRow = hasTotalRow && rowIdx === body.length - 1;
              return row.map((cell, cIdx) => {
                const formulaSpec = isTotalRow && dataRowCount > 0 ? totalFormulas?.[cIdx] : undefined;
                let formula: string | undefined;
                if (formulaSpec && typeof cell === 'number') {
                  const targetCol = excelColLetter(cIdx);
                  if (formulaSpec.type === 'sum') {
                    formula = `SUM(${targetCol}${firstDataExcelRow}:${targetCol}${lastDataExcelRow})`;
                  } else {
                    const critCol = excelColLetter(formulaSpec.criteriaCol);
                    const escCrit = formulaSpec.criteria.replace(/"/g, '""');
                    formula = `SUMIF(${critCol}${firstDataExcelRow}:${critCol}${lastDataExcelRow},"${escCrit}",${targetCol}${firstDataExcelRow}:${targetCol}${lastDataExcelRow})`;
                  }
                }
                const style = isTotalRow
                  ? typeof cell === 'string'
                    ? ('totalGreen' as const)
                    : curSet.has(cIdx)
                      ? ('totalGreenCur' as const)
                      : ('totalGreenQtyDec' as const)
                  : typeof cell === 'string'
                    ? ('default' as const)
                    : unitSet.has(cIdx)
                      ? ('unitCostRight' as const)
                      : curSet.has(cIdx)
                        ? ('currencyRight' as const)
                        : ('qtyDecCenter' as const);
                return formula ? { value: cell, formula, style } : { value: cell, style };
              });
            });

      const sheetRows: XlsxCell[][] = [
        Array.from({ length: colsCount }, (_, i) => ({
          value: i === 0 ? `A&C Foods Supply · ${name}` : '',
          style: 'titleBlue' as const,
        })),
        Array.from({ length: colsCount }, (_, i) => ({
          value: i === 0 ? subTitle : '',
          style: 'subtitleBar' as const,
        })),
        Array.from({ length: colsCount }, (_, i) => ({
          value: i === 0 ? dateLine : '',
          style: 'dateOrange' as const,
        })),
        hdr.map((cell) => ({ value: cell, style: 'headerBlue' as const })),
        ...bodyXlsxRows,
      ];

      // Official 3-party A4 signature block when table has enough columns
      if (colsCount >= 3) {
        const b1 = Math.max(1, Math.floor(colsCount / 3));
        const b2 = Math.max(b1 + 1, Math.floor((colsCount * 2) / 3));
        const sigBlank = Array.from({ length: colsCount }, () => ({ value: '', style: 'signature' as const }));
        sheetRows.push([...sigBlank]);
        const titleRowIdx = sheetRows.length;
        sheetRows.push(
          Array.from({ length: colsCount }, (_, i) => ({
            value:
              i === 0
                ? 'ผู้จัดทำรายงาน'
                : i === b1
                  ? 'ผู้ตรวจสอบ'
                  : i === b2
                    ? 'ผู้อนุมัติ (ผู้จัดการ)'
                    : '',
            style: 'signatureBold' as const,
          })),
        );
        const lineRowIdx = sheetRows.length;
        sheetRows.push(
          Array.from({ length: colsCount }, (_, i) => ({
            value:
              i === 0
                ? `ลงชื่อ ........................ (${opts.actorName})`
                : i === b1 || i === b2
                  ? 'ลงชื่อ ................................'
                  : '',
            style: 'signature' as const,
          })),
        );
        [titleRowIdx, lineRowIdx].forEach((r) => {
          if (b1 - 1 > 0) merges.push({ s: { r, c: 0 }, e: { r, c: b1 - 1 } });
          if (b2 - 1 > b1) merges.push({ s: { r, c: b1 }, e: { r, c: b2 - 1 } });
          if (colsCount - 1 > b2) merges.push({ s: { r, c: b2 }, e: { r, c: colsCount - 1 } });
        });
      }

      return {
        name: sheetName,
        colWidths,
        rowHeights: { 0: 32, 1: subRowH, 2: 28, 3: 29 },
        merges,
        rows: sheetRows,
        pageSetup: {
          orientation: colsCount >= 10 ? ('landscape' as const) : ('portrait' as const),
          paperSize: 9,
          fitToWidth: 1,
          fitToHeight: 0,
          printTitleRows: 4,
        },
      };
    },
  );

  return buildXlsxBytes(sheets, { monochrome: Boolean(opts.bw) });
}

export function buildConsumablesA4ReportHtml(
  sections: ConsumablesA4Section[],
  opts: { scope: string; period: string; actorName: string; bw?: boolean; docTitle?: string },
): string {
  const sectionsHtml = sections
    .map(({ name, rows: [headerRow, ...bodyRows], colWidths, currencyColumn, currencyColumns, unitCostColumns }, idx) => {
      const totalWidth = colWidths.reduce((sum, w) => sum + w, 0);
      const curSet = new Set(currencyColumns ?? (currencyColumn !== undefined ? [currencyColumn] : []));
      const unitSet = new Set(unitCostColumns ?? []);
      const denseStyle =
        headerRow.length >= 13
          ? ' style="font-size:11.5pt;word-break:break-word"'
          : headerRow.length >= 11
            ? ' style="font-size:12.5pt;word-break:break-word"'
            : '';
      return `<h2 class="a4-section-title">${idx + 1}. ${escapeHtml(name)}</h2>
      <table class="a4-table"${denseStyle}>
        <colgroup>${colWidths.map((w) => `<col style="width:${(w / totalWidth) * 100}%">`).join('')}</colgroup>
        <thead><tr>${headerRow.map((h) => `<th scope="col">${escapeHtml(String(h))}</th>`).join('')}</tr></thead>
        <tbody>${
          bodyRows.length
            ? bodyRows
                .map((row) => {
                  const isTotalRow = typeof row[0] === 'string' && row[0].startsWith('รวมทั้งหมด');
                  return `<tr${isTotalRow ? ' class="a4-total-row"' : ''}>${row
                    .map((cell, cIdx) =>
                      typeof cell === 'string'
                        ? `<td>${escapeHtml(cell)}</td>`
                        : `<td class="a4-amount">${formatConsumablesCellValue(cell, curSet.has(cIdx), unitSet.has(cIdx))}</td>`,
                    )
                    .join('')}</tr>`;
                })
                .join('')
            : `<tr><td colspan="${headerRow.length}">ไม่พบข้อมูลตามตัวกรองที่เลือก</td></tr>`
        }</tbody>
      </table>`;
    })
    .join('');

  return `<div class="a4-doc${opts.bw ? ' a4-bw' : ''}"><div class="a4-frame">
    <div class="a4-body">
      ${renderA4HeaderHtml(opts.docTitle || 'รายงานยอดคงเหลือและการใช้วัสดุสิ้นเปลือง', [
        ['วันที่ออกรายงาน', formatBuddhistDateTime()],
        ['ผู้จัดทำ', opts.actorName],
      ])}
      <div class="a4-sub-strip">${escapeHtml(opts.scope)} · ${escapeHtml(opts.period)}</div>
      ${sectionsHtml}
    </div>
    ${renderA4FooterHtml(opts.actorName, ['ผู้จัดทำรายงาน', 'ผู้ตรวจสอบ', 'ผู้อนุมัติ (ผู้จัดการ)'])}
  </div></div>`;
}

export interface ConsumablesSummaryJpegInput {
  docTitle?: string;
  scope: string;
  period: string;
  actorName: string;
  bw?: boolean;
  filenamePrefix?: string;
  kpis: {
    completedReqCount: number;
    cancelledReqCount: number;
    totalUsedQty: number;
    totalUsedAmount: number;
    totalStockValue: number;
    lowStockCount: number;
  };
  sections: ConsumablesA4Section[];
}

export async function exportConsumablesSummaryJpeg(input: ConsumablesSummaryJpegInput): Promise<void> {
  const bw = Boolean(input.bw);
  const [, logo] = await Promise.all([ensureThaiFontsLoaded(), loadCompanyLogo()]);
  const FONT = A4_FONT;
  const W = A4_WIDTH;
  const H = A4_HEIGHT;
  const stamp = bangkokYmd();
  const docNo = `DOC-CSM-${stamp.replace(/-/g, '')}`;

  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  g.textBaseline = 'middle';

  const { innerX, innerW, contentTop, sigTop } = drawA4CanvasChrome(g, W, H, logo, FONT, {
    subtitle: 'A&C Foods Supply · ระบบวัสดุสิ้นเปลือง',
    title: input.docTitle || 'รายงานสรุปการเบิก ต้นทุน และคงเหลือวัสดุสิ้นเปลือง',
    docNo,
    dateStr: formatBuddhistDateTime(),
    actorName: input.actorName,
    bw,
  });

  let curY = contentTop;

  // Scope + period strip
  roundRect(g, innerX, curY, innerW, 38, bw ? 6 : 10);
  g.fillStyle = bw ? '#f8fafc' : '#eff6ff';
  g.fill();
  g.strokeStyle = bw ? '#000000' : '#bfdbfe';
  g.lineWidth = 1.4;
  g.stroke();
  g.fillStyle = bw ? '#000000' : '#1e3a8a';
  g.font = `700 18px ${FONT}`;
  g.textAlign = 'left';
  g.fillText(clipTextToWidth(g, `${input.scope} · ${input.period}`, innerW - 24), innerX + 12, curY + 19);
  curY += 50;

  // 4 KPI boxes
  const gap = 12;
  const boxW = (innerW - gap * 3) / 4;
  const boxH = 86;
  const fmtMoney = (n: number) => n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const kpiCards = [
    {
      label: input.kpis.cancelledReqCount > 0 ? `ใบเบิกสำเร็จ (ยกเลิก ${fmtNum(input.kpis.cancelledReqCount)})` : 'ใบเบิกสำเร็จ',
      value: `${fmtNum(input.kpis.completedReqCount)} ใบ`,
      b: '#2563eb',
      bg: '#eff6ff',
      ink: '#1d4ed8',
    },
    {
      label: 'ยอดเบิกรวม (หน่วยหลัก)',
      value: formatQty(input.kpis.totalUsedQty),
      b: '#0d9488',
      bg: '#f0fdfa',
      ink: '#0f766e',
    },
    {
      label: 'ต้นทุนเบิกรวม (บาท)',
      value: `฿${fmtMoney(input.kpis.totalUsedAmount)}`,
      b: '#d97706',
      bg: '#fffbeb',
      ink: '#b45309',
    },
    {
      label: input.kpis.lowStockCount > 0 ? `มูลค่าสต๊อก (ใกล้หมด ${fmtNum(input.kpis.lowStockCount)})` : 'มูลค่าสต๊อกคงเหลือ',
      value: `฿${fmtMoney(input.kpis.totalStockValue)}`,
      b: '#059669',
      bg: '#ecfdf5',
      ink: '#047857',
    },
  ];
  kpiCards.forEach((c, idx) => {
    const bx = innerX + idx * (boxW + gap);
    roundRect(g, bx, curY, boxW, boxH, bw ? 8 : 12);
    g.fillStyle = bw ? (idx === 2 ? '#f3f4f6' : '#ffffff') : c.bg;
    g.fill();
    g.strokeStyle = bw ? '#000000' : c.b;
    g.lineWidth = 1.8;
    g.stroke();
    g.fillStyle = bw ? '#000000' : '#475569';
    g.font = `700 17px ${FONT}`;
    g.textAlign = 'left';
    g.fillText(clipTextToWidth(g, c.label, boxW - 22), bx + 11, curY + 24);
    g.fillStyle = bw ? '#000000' : c.ink;
    g.font = `800 28px ${FONT}`;
    g.fillText(clipTextToWidth(g, c.value, boxW - 22), bx + 11, curY + 58);
  });
  curY += boxH + 18;

  // Render all requested sections cleanly within remaining height above signatures
  const renderSections = input.sections;
  const bottomLimit = sigTop - 26;
  const isCompact4 = renderSections.length >= 4;
  renderSections.forEach((sec, secIdx) => {
    if (curY + 80 > bottomLimit) return;
    const [hdrRow, ...bodyRows] = sec.rows;
    if (!hdrRow || hdrRow.length === 0) return;

    // Section heading
    g.fillStyle = bw ? '#000000' : '#2563eb';
    roundRect(g, innerX, curY, 6, isCompact4 ? 20 : 24, 3);
    g.fill();
    g.fillStyle = bw ? '#000000' : '#1e3a8a';
    g.font = `800 ${isCompact4 ? 19 : 21}px ${FONT}`;
    g.textAlign = 'left';
    g.fillText(clipTextToWidth(g, `${secIdx + 1}. ${sec.name}`, innerW - 16), innerX + 14, curY + (isCompact4 ? 10 : 12));
    curY += isCompact4 ? 26 : 32;

    const totalW = sec.colWidths.reduce((s, w) => s + w, 0) || hdrRow.length;
    const ratios = sec.colWidths.length === hdrRow.length
      ? sec.colWidths.map((w) => w / totalW)
      : hdrRow.map(() => 1 / hdrRow.length);
    const curSet = new Set(sec.currencyColumns ?? (sec.currencyColumn !== undefined ? [sec.currencyColumn] : []));
    const unitSet = new Set(sec.unitCostColumns ?? []);
    const leftCols = sec.alignLeftCols ?? [0];
    const cellFontSize = isCompact4 ? (hdrRow.length >= 8 ? 14 : 15) : hdrRow.length >= 8 ? 15 : 17;

    const hdrH = isCompact4 ? 28 : 34;
    const rowH = isCompact4 ? 23 : renderSections.length >= 3 ? 28 : 30;
    const remainingSecs = renderSections.length - 1 - secIdx;
    const reserveForOthers = remainingSecs * (isCompact4 ? 128 : 175);
    const availForRows = Math.max(rowH, bottomLimit - reserveForOthers - curY - hdrH - (isCompact4 ? 18 : 24));
    const maxDataRows = Math.max(1, Math.floor(availForRows / rowH));

    drawA4TableRow(
      g,
      innerX,
      innerW,
      FONT,
      bw,
      hdrRow.map((h) => String(h)),
      ratios,
      curY,
      hdrH,
      {
        bg: bw ? '#e5e7eb' : '#1e40af',
        color: bw ? '#000000' : '#ffffff',
        bold: true,
        fontSize: cellFontSize,
        alignLeftCols: leftCols,
      },
    );
    curY += hdrH;

    if (bodyRows.length === 0) {
      drawA4TableRow(
        g,
        innerX,
        innerW,
        FONT,
        bw,
        ['ไม่พบข้อมูลตามตัวกรองที่เลือก'],
        [1],
        curY,
        rowH,
        { bg: '#ffffff', color: '#64748b', fontSize: cellFontSize },
      );
      curY += rowH + 14;
      return;
    }

    const lastRow = bodyRows[bodyRows.length - 1];
    const hasTotal = typeof lastRow?.[0] === 'string' && lastRow[0].startsWith('รวมทั้งหมด');
    const dataOnly = hasTotal ? bodyRows.slice(0, -1) : bodyRows;
    const maxNonTotal = hasTotal ? Math.max(1, maxDataRows - 1) : maxDataRows;
    const shownData = dataOnly.slice(0, maxNonTotal);
    const rowsToRender = hasTotal ? [...shownData, lastRow] : shownData;

    rowsToRender.forEach((row, rIdx) => {
      const isTotal = typeof row[0] === 'string' && row[0].startsWith('รวมทั้งหมด');
      const vals = row.map((cell, cIdx) => formatConsumablesCellValue(cell, curSet.has(cIdx), unitSet.has(cIdx)));
      drawA4TableRow(g, innerX, innerW, FONT, bw, vals, ratios, curY, rowH, {
        bg: isTotal ? (bw ? '#e5e7eb' : '#dcfce7') : rIdx % 2 === 1 ? (bw ? '#f8fafc' : '#f8fafc') : '#ffffff',
        color: isTotal && !bw ? '#14532d' : undefined,
        bold: isTotal,
        fontSize: cellFontSize,
        alignLeftCols: leftCols,
      });
      curY += rowH;
    });

    if (dataOnly.length > shownData.length) {
      g.fillStyle = bw ? '#000000' : '#475569';
      g.font = `600 15px ${FONT}`;
      g.textAlign = 'center';
      g.fillText(
        `* แสดง ${shownData.length} จาก ${dataOnly.length} รายการ (ดูครบทั้งหมดได้ใน Excel / PDF)`,
        innerX + innerW / 2,
        curY + 13,
      );
      curY += 22;
    }
    curY += isCompact4 ? 10 : 14;
  });

  drawA4Signatures(
    g,
    innerX,
    innerW,
    sigTop,
    ['ผู้จัดทำรายงาน', 'ผู้ตรวจสอบ', 'ผู้อนุมัติ (ผู้จัดการ)'],
    FONT,
    input.actorName,
    bw,
  );

  const jpegBlob = await canvasToJpegBlob(cv);
  downloadBlob(jpegBlob, `${input.filenamePrefix || 'ac-consumables-summary'}${bw ? '-BW' : ''}-${stamp}.jpg`);
}

export async function triggerPrintHtml(html: string): Promise<void> {
  const area = document.getElementById('print-area');
  if (!area) throw new Error('ไม่พบพื้นที่พิมพ์รายงาน');
  await ensureThaiFontsLoaded();
  area.innerHTML = html;
  const img = area.querySelector('img');
  if (img) {
    await img.decode().catch(() => {});
  }
  window.print();
}
