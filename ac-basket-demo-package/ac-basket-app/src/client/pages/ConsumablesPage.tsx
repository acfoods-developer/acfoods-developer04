import { useCallback, useEffect, useRef, useState } from 'react';
import { strFromU8, unzipSync } from 'fflate';
import {
  roundConsumableMoney,
  roundConsumableQty,
  type ConsumableDto,
  type ConsumableRequisitionDto,
  type ConsumableStockLogDto,
  type ConsumableWarehouseStockDto,
  type ConsumableWarehouseUsageRowDto,
  type UserPublic,
  type WarehouseDto,
} from '@shared/types';
import { api } from '../lib/api';
import {
  bangkokYmd,
  buildConsumablesA4ReportHtml,
  buildConsumablesXlsxBytes,
  downloadBlob,
  exportConsumablesSummaryJpeg,
  formatThaiTime,
  triggerPrintHtml,
  type ConsumablesA4Section,
} from '../lib/export';
import {
  blockNonDecimalKey,
  blockNonDigitKey,
  formatMoney,
  formatQty,
  resolveWarehouseTheme,
  sanitizeDecimalDraft,
  sanitizeIntDraft,
  sanitizePositiveDecimalDraft,
} from '../lib/warehouseTheme';
import {
  ConsumableWithdrawPanel,
  ConsumableWithdrawReceiptModal,
  type ConsumableReceiptSummary,
  type ConsumableWithdrawSubmitPayload,
} from '../components/ConsumableWithdraw';
import { Modal } from '../components/Modal';
import { PhotosRow, SafePhotoImg } from '../components/TransferViews';
import {
  DashCardWarehouseIconSvg,
  DashWarehouseCratesSvg,
  DashWarehouseHeaderIconSvg,
  MiniPhotoPlaceholderSvg,
  PageBadgeIconSvg,
} from '../components/Illustrations';

function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"' && inQuotes && text[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (!inQuotes && (ch === ',' || ch === '\n' || ch === '\r')) {
      row.push(cell);
      cell = '';
      if (ch !== ',') {
        rows.push(row);
        row = [];
        if (ch === '\r' && text[i + 1] === '\n') i++;
      }
    } else {
      cell += ch;
    }
  }
  if (inQuotes) {
    throw new Error('CSV มีเครื่องหมายคำพูดเปิดค้าง');
  }
  rows.push([...row, cell]);
  return rows;
}

function parseXlsxRows(bytes: Uint8Array): string[][] {
  const files = unzipSync(bytes, {
    filter: (f) => /^xl\/(sharedStrings\.xml|worksheets\/sheet\d+\.xml)$/.test(f.name) && f.originalSize <= 5e6,
  });
  const parseXml = (name: string) => new DOMParser().parseFromString(strFromU8(files[name]), 'application/xml');
  const sheetName = Object.keys(files)
    .filter((n) => n.includes('/worksheets/'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))[0];
  if (!sheetName) {
    throw new Error('ไม่พบชีตในไฟล์ Excel หรือชีตมีขนาดเกินกำหนด');
  }
  const sharedStrings = files['xl/sharedStrings.xml']
    ? Array.from(parseXml('xl/sharedStrings.xml').getElementsByTagName('si'), (si) =>
        Array.from(si.getElementsByTagName('t'), (t) => t.textContent || '').join(''),
      )
    : [];
  return Array.from(parseXml(sheetName).getElementsByTagName('row'), (rowEl) => {
    const cells: string[] = [];
    for (const c of Array.from(rowEl.getElementsByTagName('c'))) {
      const colRef = c.getAttribute('r')?.match(/^[A-Z]+/)?.[0];
      if (!colRef) continue;
      const colIdx = [...colRef].reduce((acc, ch) => acc * 26 + ch.charCodeAt(0) - 64, 0) - 1;
      const val = c.getElementsByTagName('v')[0]?.textContent || '';
      const t = c.getAttribute('t');
      cells[colIdx] =
        t === 's'
          ? sharedStrings[Number(val)] || ''
          : t === 'inlineStr'
            ? Array.from(c.getElementsByTagName('t'), (el) => el.textContent || '').join('')
            : val;
    }
    return cells;
  });
}

async function parseConsumableImportFile(file: File): Promise<
  { name: string; unit: string; unitPrice: number; code?: string }[]
> {
  if (file.size > 2e6) {
    throw new Error('ไฟล์นำเข้าต้องมีขนาดไม่เกิน 2 MB');
  }
  const rawRows = file.name.toLowerCase().endsWith('.xlsx')
    ? parseXlsxRows(new Uint8Array(await file.arrayBuffer()))
    : parseCsvRows(await file.text());
  const [header = [], ...body] = rawRows.filter((r) => r.some((cell) => cell?.trim()));
  const normHeader = header.map((h) => h?.replace(/^\uFEFF/, '').trim().toLowerCase());
  const findCol = (...aliases: string[]) => normHeader.findIndex((h) => aliases.includes(h));
  const codeIdx = findCol('code', 'รหัส', 'รหัสวัสดุ');
  const nameIdx = findCol('name', 'ชื่อ', 'รายการวัสดุ', 'ชื่อวัสดุ');
  const unitIdx = findCol('unit', 'หน่วย');
  const priceIdx = findCol('unitprice', 'ราคา/หน่วย', 'ราคาต่อหน่วย', 'ราคา');
  if ([nameIdx, unitIdx, priceIdx].includes(-1)) {
    throw new Error('ต้องมีคอลัมน์ ชื่อวัสดุ, หน่วย และราคา/หน่วย');
  }
  if (!body.length || body.length > 200) {
    throw new Error('ไฟล์ต้องมีข้อมูล 1–200 รายการ');
  }
  return body.map((row, idx) => {
    const price = Number(row[priceIdx]);
    if (
      !row[nameIdx]?.trim() ||
      !row[unitIdx]?.trim() ||
      !row[priceIdx]?.trim() ||
      !Number.isFinite(price) ||
      price < 0
    ) {
      throw new Error(`ข้อมูลไม่ครบหรือราคาไม่ถูกต้องในแถวข้อมูลที่ ${idx + 1}`);
    }
    return {
      name: row[nameIdx].trim(),
      unit: row[unitIdx].trim(),
      unitPrice: price,
      code: row[codeIdx]?.trim() || undefined,
    };
  });
}

function fmtMoney2(n: number | string | null | undefined): string {
  return (Number(n) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtInt(n: number | string | null | undefined): string {
  return (Number(n) || 0).toLocaleString('en-US');
}

function ConsumableCardStockList({
  rows,
  title,
  showValue = false,
  showStatus = true,
  emptyText = 'ยังไม่มีรายการสินค้าคงเหลือในคลังนี้',
}: {
  rows: { item: ConsumableDto; qty: number }[];
  title: string;
  showValue?: boolean;
  showStatus?: boolean;
  emptyText?: string;
}) {
  return (
    <div className="consumable-wh-items-box">
      <div className="consumable-wh-items-title">
        <span>{title}</span>
      </div>
      {rows.length === 0 ? (
        <div style={{ fontSize: 13, opacity: 0.85, padding: '4px 2px' }}>{emptyText}</div>
      ) : (
        <ul className="consumable-wh-items-list">
          {rows.map(({ item, qty }) => {
            const isLow = item.minStock > 0 && qty <= item.minStock;
            return (
              <li key={item.id} className="consumable-wh-item-row">
                <span className="consumable-wh-item-name">
                  <span>{item.name}</span>
                  {showStatus && (
                    <span className={`consumable-wh-item-badge ${isLow ? 'low' : 'ok'}`}>
                      {isLow ? 'ใกล้หมด' : 'ปกติ'}
                    </span>
                  )}
                  {showValue && (
                    <span style={{ fontSize: 11.5, opacity: 0.85 }}>
                      ฿{fmtMoney2(roundConsumableMoney(qty * item.unitPrice))}
                    </span>
                  )}
                </span>
                <span className="consumable-wh-item-qty">
                  {formatQty(qty)} {item.unit}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

const LOG_KIND_BADGE: Record<ConsumableStockLogDto['kind'], { label: string; bg: string; fg: string }> = {
  in: { label: 'รับเข้าสต๊อก', bg: '#dcfce7', fg: '#15803d' },
  adjust: { label: 'ปรับยอดสต๊อก', bg: '#fef3c7', fg: '#b45309' },
  requisition: { label: 'เบิกใช้งาน', bg: '#dbeafe', fg: '#1d4ed8' },
  cancel: { label: 'คืนสต๊อก (ยกเลิก)', bg: '#f1f5f9', fg: '#475569' },
};

const WAREHOUSE_ACTION_LABELS: Record<'in' | 'adjust' | 'missing' | 'allocate', string> = {
  in: 'รับเข้า',
  adjust: 'ปรับยอด',
  missing: 'วัสดุหาย',
  allocate: 'จัดยอดเดิมเข้าคลัง',
};

const NON_REQ_ACTION_LABELS: Record<string, string> = {
  in: 'รับเข้า',
  adjust: 'ปรับยอด',
  missing: 'วัสดุหาย',
  allocate: 'จัดยอดเดิมเข้าคลัง',
  cancel: 'ยกเลิกเบิก',
};

const REPORT_VIEW_OPTIONS = [
  { key: 'warehouse', label: 'ตามคลัง', colLabel: 'คลัง' },
  { key: 'actor', label: 'ตามผู้เบิก', colLabel: 'ผู้เบิก' },
  { key: 'item', label: 'ตามรายการ', colLabel: 'รายการวัสดุ' },
  { key: 'month', label: 'รายเดือน', colLabel: 'เดือน' },
] as const;

type ReportGroupBy = (typeof REPORT_VIEW_OPTIONS)[number]['key'];

export function ConsumablesPage({
  view,
  user,
  warehouses,
  onNavigateView,
  onDataChanged,
  onZoom,
  onToast,
}: {
  view: 'dash' | 'history' | 'reports' | 'missing' | 'items';
  user: UserPublic;
  warehouses: WarehouseDto[];
  onNavigateView: (nextView: 'items' | 'dash' | 'history' | 'reports') => void;
  onDataChanged: () => Promise<void>;
  onZoom: (src: string) => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [stockWarehouses, setStockWarehouses] = useState<{ id: string; name: string; colorHex: string }[]>([]);
  const isBranchManager = user.role === 'manager' && Boolean(user.warehouseId);
  const branchWh = (isBranchManager && user.warehouseId) || '';
  const isAdmin = user.role === 'admin';
  const isMgrOrAdmin = isAdmin || user.role === 'manager';
  const canManageItems = isMgrOrAdmin && !isBranchManager;
  const rawWhList: { id: string; name: string; colorHex?: string }[] = stockWarehouses.length
    ? stockWarehouses
    : warehouses;
  const whList = isBranchManager ? rawWhList.filter((w) => w.id === branchWh) : rawWhList;

  const [consumables, setConsumables] = useState<ConsumableDto[]>([]);
  const [requisitions, setRequisitions] = useState<ConsumableRequisitionDto[]>([]);
  const [warehouseStocks, setWarehouseStocks] = useState<ConsumableWarehouseStockDto[]>([]);
  const [stockModal, setStockModal] = useState<{
    warehouseId: string;
    action: 'in' | 'adjust' | 'missing' | 'allocate';
  } | null>(null);
  const [stockItemId, setStockItemId] = useState('');
  const [stockQtyStr, setStockQtyStr] = useState('');
  const [stockNote, setStockNote] = useState('');
  const [histSearch, setHistSearch] = useState('');
  const [histKind, setHistKind] = useState('all');
  const [reportGroupBy, setReportGroupBy] = useState<ReportGroupBy>('warehouse');
  const [withdrawInitWh, setWithdrawInitWh] = useState('');
  const [reqSummary, setReqSummary] = useState<{
    activeItemsCount: number;
    lowStockCount: number;
    totalStockValue: number;
    requisitionsCount: number;
    totalUsedQty: number;
    totalUsedAmount: number;
  } | null>(null);
  const [stockLogs, setStockLogs] = useState<ConsumableStockLogDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [filterWh, setFilterWh] = useState(branchWh || 'all');
  const [filterItem, setFilterItem] = useState('all');
  const [filterStatus, setFilterStatus] = useState('all');
  const [filterActor, setFilterActor] = useState('all');
  const [dfrom, setDfrom] = useState('');
  const [dto, setDto] = useState('');
  const [itemSearch, setItemSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);

  const [itemModal, setItemModal] = useState<'new' | ConsumableDto | null>(null);
  const [itemName, setItemName] = useState('');
  const [itemCode, setItemCode] = useState('');
  const [itemUnit, setItemUnit] = useState('แพ็ค');
  const [itemPrice, setItemPrice] = useState('0');
  const [itemPpu, setItemPpu] = useState('1');
  const [itemPieceUnit, setItemPieceUnit] = useState('ชิ้น');
  const [itemInitStock, setItemInitStock] = useState('0');
  const [itemMinStock, setItemMinStock] = useState('0');
  const [itemNote, setItemNote] = useState('');

  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [receipt, setReceipt] = useState<ConsumableReceiptSummary | null>(null);
  const [viewReq, setViewReq] = useState<ConsumableRequisitionDto | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelling, setCancelling] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [bwExport, setBwExport] = useState(true);
  const [expWh, setExpWh] = useState(branchWh || 'all');
  const [expActor, setExpActor] = useState('all');
  const [expItem, setExpItem] = useState('all');
  const [expStatus, setExpStatus] = useState('all');
  const [expKind, setExpKind] = useState('all');
  const [expSearch, setExpSearch] = useState('');
  const [expFrom, setExpFrom] = useState('');
  const [expTo, setExpTo] = useState('');
  const [expGroupBy, setExpGroupBy] = useState<ReportGroupBy>('warehouse');
  const [expInclude, setExpInclude] = useState({
    summary: true,
    requisitions: true,
    stockLogs: true,
    balances: true,
  });
  const [showAllRows, setShowAllRows] = useState(true);
  const [adminDelModal, setAdminDelModal] = useState<
    | { kind: 'item'; item: ConsumableDto }
    | { kind: 'requisition'; req: ConsumableRequisitionDto }
    | { kind: 'stockLog'; log: ConsumableStockLogDto }
    | null
  >(null);
  const [adminDelReason, setAdminDelReason] = useState('');

  const reqSeqRef = useRef(0);
  const submittingRef = useRef(false);
  const withdrawIdemRef = useRef<{ signature: string; key: string } | null>(null);
  const stockIdemRef = useRef<{ signature: string; key: string; version: number } | null>(null);
  const seenActorsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    return () => {
      reqSeqRef.current++;
    };
  }, []);

  const PAGE_SIZE = 40;
  const filterKey = JSON.stringify([
    view,
    branchWh,
    filterWh,
    filterItem,
    filterActor,
    dfrom,
    dto,
    filterStatus,
    histKind,
    histSearch,
  ]);
  const [pageState, setPageState] = useState({ key: '', requisitions: 0, stock: 0 });
  const [hasMore, setHasMore] = useState({ requisitions: false, stock: false });
  const reqPage = pageState.key === filterKey ? pageState.requisitions : 0;
  const stockPage = pageState.key === filterKey ? pageState.stock : 0;
  const stepPage = (which: 'requisitions' | 'stock', delta: number) => {
    setPageState({
      key: filterKey,
      requisitions: reqPage,
      stock: stockPage,
      [which]: Math.max(0, (which === 'stock' ? stockPage : reqPage) + delta),
    });
  };

  const loadData = useCallback(async () => {
    if (!isMgrOrAdmin) {
      setLoading(false);
      return;
    }
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const scopedWh =
        view === 'dash' || view === 'missing' ? branchWh || 'all' : branchWh || filterWh;
      const scopedItem = view === 'dash' || view === 'items' ? 'all' : filterItem;
      const scopedActor = view === 'dash' || view === 'items' ? 'all' : filterActor;
      const scopedStatus = view === 'dash' || view === 'items' ? 'all' : filterStatus;
      const scopedFrom = view === 'dash' ? undefined : dfrom || undefined;
      const scopedTo = view === 'dash' ? undefined : dto || undefined;

      const [cRes, rRes, lRes, wsRes] = await Promise.all([
        api.getConsumables({
          all: true,
          includeStats: true,
          warehouseId: scopedWh,
          from: scopedFrom,
          to: scopedTo,
        }),
        api.getConsumableRequisitions({
          warehouseId: scopedWh,
          consumableId: scopedItem,
          actorId: scopedActor,
          from: scopedFrom,
          to: scopedTo,
          status: scopedStatus !== 'all' ? scopedStatus : undefined,
          search: view === 'history' ? histSearch : undefined,
          ...(showAllRows
            ? { all: true, limit: 'all' as const }
            : { offset: reqPage * PAGE_SIZE, limit: PAGE_SIZE }),
        }),
        api.getConsumableStockLogs(
          view === 'history' ? filterItem : undefined,
          view === 'items' || showAllRows ? 'all' : PAGE_SIZE,
          view === 'history'
            ? {
                warehouseId: scopedWh,
                from: dfrom,
                to: dto,
                search: histSearch,
                actorId: filterActor,
                kind: histKind === 'all' ? 'non-requisition' : histKind,
                ...(showAllRows ? {} : { offset: stockPage * PAGE_SIZE }),
              }
            : view === 'missing'
              ? {
                  warehouseId: scopedWh,
                  kind: 'missing',
                  ...(showAllRows ? {} : { offset: stockPage * PAGE_SIZE }),
                }
              : undefined,
        ),
        api.getConsumableWarehouseStocks(),
      ]);
      if (seq !== reqSeqRef.current) return;
      setConsumables(cRes.consumables);
      setRequisitions(rRes.requisitions);
      setReqSummary(rRes.summary ?? null);
      setStockLogs(lRes.logs);
      setHasMore({ requisitions: Boolean(rRes.hasMore), stock: Boolean(lRes.hasMore) });
      setWarehouseStocks(wsRes.stocks);
      setStockWarehouses(wsRes.warehouses);
    } catch (e) {
      if (seq !== reqSeqRef.current) return;
      onToast(e instanceof Error ? e.message : 'โหลดข้อมูลวัสดุสิ้นเปลืองไม่สำเร็จ', true);
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [
    branchWh,
    filterWh,
    filterItem,
    filterStatus,
    filterActor,
    dfrom,
    dto,
    onToast,
    isMgrOrAdmin,
    view,
    histKind,
    histSearch,
    showAllRows,
    stockPage,
    reqPage,
  ]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openNewItem = () => {
    setItemName('');
    setItemCode('');
    setItemUnit('แพ็ค');
    setItemPrice('');
    setItemPpu('1');
    setItemPieceUnit('ชิ้น');
    setItemInitStock('0');
    setItemMinStock('0');
    setItemNote('');
    setItemModal('new');
  };

  const openEditItem = (item: ConsumableDto) => {
    setItemName(item.name);
    setItemCode(item.code);
    setItemUnit(item.unit);
    setItemPrice(String(item.unitPrice));
    setItemPpu(String(item.piecesPerUnit || 1));
    setItemPieceUnit(item.pieceUnit || 'ชิ้น');
    setItemInitStock(String(item.stockQty));
    setItemMinStock(String(item.minStock));
    setItemNote(item.note);
    setItemModal(item);
  };

  const saveItem = async () => {
    if (submittingRef.current) return;
    if (!itemName.trim() || !itemUnit.trim()) {
      onToast('กรุณากรอกชื่อและหน่วยนับหลักของวัสดุ', true);
      return;
    }
    const price = Number(itemPrice === '' ? '0' : itemPrice);
    if (!Number.isFinite(price) || price < 0) {
      onToast('กรุณากรอกราคาต่อหน่วยให้ถูกต้อง (ตัวเลขไม่ติดลบ)', true);
      return;
    }
    const unitPrice = Math.round(price * 100) / 100;
    const ppu = Number(itemPpu === '' ? '1' : itemPpu);
    if (!Number.isInteger(ppu) || ppu < 1 || ppu > 10000) {
      onToast('จำนวนชิ้นต่อหน่วยต้องเป็นจำนวนเต็มตั้งแต่ 1 ถึง 10,000', true);
      return;
    }
    const pieceUnit = itemPieceUnit.trim() || 'ชิ้น';
    if (ppu > 1 && pieceUnit === itemUnit.trim()) {
      onToast('หน่วยย่อยต้องแตกต่างจากหน่วยหลักเมื่อกำหนดจำนวนชิ้นต่อหน่วยมากกว่า 1', true);
      return;
    }
    const initStock = Number(itemInitStock === '' ? '0' : itemInitStock);
    if (!Number.isFinite(initStock) || initStock < 0) {
      onToast('กรุณากรอกสต๊อกตั้งต้นให้ถูกต้อง (ตัวเลขไม่ติดลบ)', true);
      return;
    }
    const stockQty = roundConsumableQty(initStock);
    const minStock = Math.max(0, Math.floor(Number(itemMinStock || 0)));

    submittingRef.current = true;
    setBusy(true);
    try {
      if (itemModal === 'new') {
        await api.createConsumable({
          name: itemName.trim(),
          code: itemCode.trim() || undefined,
          unit: itemUnit.trim(),
          unitPrice,
          piecesPerUnit: ppu,
          pieceUnit,
          stockQty,
          minStock,
          enforceStock: true,
          note: itemNote.trim(),
        });
        onToast(`เพิ่มวัสดุสิ้นเปลือง "${itemName.trim()}" แล้ว`);
      } else if (itemModal) {
        await api.updateConsumable(itemModal.id, {
          name: itemName.trim(),
          code: itemCode.trim() || undefined,
          unit: itemUnit.trim(),
          unitPrice,
          piecesPerUnit: ppu,
          pieceUnit,
          minStock,
          enforceStock: true,
          note: itemNote.trim(),
        });
        onToast(`บันทึกข้อมูล "${itemName.trim()}" แล้ว`);
      }
      await Promise.all([loadData(), onDataChanged()]);
      setItemModal(null);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกวัสดุสิ้นเปลืองไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const toggleItemActive = async (item: ConsumableDto) => {
    setBusy(true);
    try {
      await api.updateConsumable(item.id, { isActive: !item.isActive });
      onToast(item.isActive ? `ปิดใช้งาน "${item.name}" แล้ว` : `เปิดใช้งาน "${item.name}" แล้ว`);
      await Promise.all([loadData(), onDataChanged()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เปลี่ยนสถานะไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const deleteItem = async (item: ConsumableDto) => {
    if (
      !window.confirm(
        `ยืนยันลบรายการ "${item.name}" ออกจากระบบ?\n(ลบได้เฉพาะรายการที่ไม่มียอดคงเหลือและไม่เคยมีประวัติสต็อก)`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await api.deleteConsumable(item.id);
      onToast(`ลบรายการ "${item.name}" แล้ว`);
      await Promise.all([loadData(), onDataChanged()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ลบรายการไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const confirmAdminDelete = async () => {
    if (!adminDelModal || !adminDelReason.trim() || submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    const reason = adminDelReason.trim();
    try {
      if (adminDelModal.kind === 'item') {
        await api.deleteConsumable(adminDelModal.item.id, reason);
        onToast(`ลบวัสดุ "${adminDelModal.item.name}" และบันทึก Audit Log แล้ว`);
      } else if (adminDelModal.kind === 'requisition') {
        await api.deleteConsumableRequisition(adminDelModal.req.id, reason);
        onToast(`ลบใบเบิก ${adminDelModal.req.id} และคืนสต๊อก (ถ้ามี) พร้อมบันทึก Audit Log แล้ว`);
        if (viewReq?.id === adminDelModal.req.id) setViewReq(null);
      } else {
        await api.deleteConsumableStockLog(adminDelModal.log.id, reason);
        onToast(`ลบรายการสต็อก "${adminDelModal.log.consumableName}" และบันทึก Audit Log แล้ว`);
      }
      setAdminDelModal(null);
      setAdminDelReason('');
      await Promise.all([loadData(), onDataChanged()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ลบรายการไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const importFile = async (file: File) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    let count = 0;
    try {
      const parsed = await parseConsumableImportFile(file);
      for (const row of parsed) {
        await api.createConsumable({ ...row, enforceStock: true });
        count++;
      }
      onToast(`นำเข้าแล้ว ${count} รายการ`);
    } catch (e) {
      onToast(
        `นำเข้าแล้ว ${count} รายการ · ${e instanceof Error ? e.message : 'นำเข้าไม่สำเร็จ'}`,
        true,
      );
    } finally {
      if (count > 0) await Promise.all([loadData(), onDataChanged()]);
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const openWithdrawModal = () => {
    withdrawIdemRef.current = null;
    setWithdrawOpen(true);
  };

  const activeItems = consumables.filter((c) => c.isActive);
  const findWhStock = (warehouseId: string, consumableId: string) =>
    warehouseStocks.find((s) => s.warehouseId === warehouseId && s.consumableId === consumableId);

  const unallocatedOf = (item: ConsumableDto) =>
    Math.max(
      0,
      roundConsumableQty(
        item.stockQty -
          warehouseStocks
            .filter((s) => s.consumableId === item.id)
            .reduce((sum, s) => sum + s.qty, 0),
      ),
    );

  const openWhStockModal = (
    warehouseId: string,
    action: 'in' | 'adjust' | 'missing' | 'allocate',
    consumableId = activeItems[0]?.id || '',
  ) => {
    stockIdemRef.current = null;
    setStockItemId(consumableId);
    setStockQtyStr('');
    setStockNote('');
    setStockModal({ warehouseId, action });
  };

  const submitWhStockModal = async () => {
    if (!stockModal || !stockItemId || !stockQtyStr.trim() || submittingRef.current) return;
    submittingRef.current = true;
    setBusy(true);
    try {
      const qtyVal = Number(stockQtyStr);
      const noteVal = stockNote.trim();
      const sig = JSON.stringify([stockModal.warehouseId, stockModal.action, stockItemId, qtyVal, noteVal]);
      let ref = stockIdemRef.current;
      if (!ref || ref.signature !== sig) {
        ref = {
          signature: sig,
          key: crypto.randomUUID(),
          version: findWhStock(stockModal.warehouseId, stockItemId)?.version ?? 0,
        };
        stockIdemRef.current = ref;
      }
      await api.changeConsumableWarehouseStock(stockItemId, {
        ...stockModal,
        qty: qtyVal,
        note: noteVal,
        version: ref.version,
        idempotencyKey: ref.key,
      });
      stockIdemRef.current = null;
      setStockModal(null);
      await Promise.all([loadData(), onDataChanged()]);
      onToast('บันทึกสต็อกคลังแล้ว');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const allWhItemStocks = whList.flatMap((w) =>
    activeItems.map((item) => ({
      warehouse: w,
      item,
      qty: findWhStock(w.id, item.id)?.qty ?? 0,
    })),
  );

  const canManageWhStock = (warehouseId: string) => isMgrOrAdmin && (!branchWh || branchWh === warehouseId);
  const firstManageableWhId = whList.find((w) => canManageWhStock(w.id))?.id ?? '';

  const [usageRows, setUsageRows] = useState<ConsumableWarehouseUsageRowDto[]>([]);
  const [dashWhUsage, setDashWhUsage] = useState<ConsumableWarehouseUsageRowDto[]>([]);
  const [dashActorUsage, setDashActorUsage] = useState<ConsumableWarehouseUsageRowDto[]>([]);
  const [usageActors, setUsageActors] = useState<{ id: string; name: string }[]>([]);
  const [usageLoaded, setUsageLoaded] = useState(false);

  useEffect(() => {
    if (view !== 'dash' || !isMgrOrAdmin) return;
    let active = true;
    Promise.all([
      api.getConsumableUsage({ groupBy: 'warehouse', warehouseId: branchWh || 'all' }),
      api.getConsumableUsage({ groupBy: 'actor', warehouseId: branchWh || 'all' }),
    ])
      .then(([whRes, actorRes]) => {
        if (!active) return;
        setDashWhUsage(whRes.rows);
        setDashActorUsage(actorRes.rows);
        if (actorRes.actors?.length) setUsageActors(actorRes.actors);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [view, isMgrOrAdmin, branchWh, requisitions, warehouseStocks]);

  useEffect(() => {
    if (view !== 'reports' || !isMgrOrAdmin) return;
    let active = true;
    setUsageLoaded(false);
    api
      .getConsumableUsage({
        groupBy: reportGroupBy,
        warehouseId: branchWh || filterWh,
        consumableId: filterItem,
        actorId: filterActor,
        from: dfrom,
        to: dto,
      })
      .then(({ rows, actors }) => {
        if (active) {
          setUsageRows(rows);
          if (actors) setUsageActors(actors);
          setUsageLoaded(true);
        }
      })
      .catch((e) => {
        if (active) onToast(e instanceof Error ? e.message : 'โหลดรายงานการใช้วัสดุไม่สำเร็จ', true);
      });
    return () => {
      active = false;
    };
  }, [view, isMgrOrAdmin, reportGroupBy, branchWh, filterWh, filterItem, filterActor, dfrom, dto, warehouseStocks, onToast]);

  const unallocatedRows = activeItems
    .map((item) => ({ item, qty: unallocatedOf(item) }))
    .filter(({ qty }) => qty > 0);

  const inWhStockValue = roundConsumableMoney(
    allWhItemStocks.reduce((s, r) => roundConsumableMoney(s + roundConsumableMoney(r.qty * r.item.unitPrice)), 0),
  );
  const unallocatedStockValue = roundConsumableMoney(
    unallocatedRows.reduce((s, r) => roundConsumableMoney(s + roundConsumableMoney(r.qty * r.item.unitPrice)), 0),
  );

  const effectiveScopeWh = branchWh || filterWh;

  const buildStockBalanceData = (whScope: string, itemScope: string) => {
    const scopedWhRows = allWhItemStocks.filter(
      ({ warehouse, item, qty }) =>
        qty > 0 &&
        (whScope === 'all' || warehouse.id === whScope) &&
        (itemScope === 'all' || item.id === itemScope),
    );
    const list = [
      ...scopedWhRows.map(({ warehouse, item, qty }) => ({
        key: `${warehouse.id}:${item.id}`,
        warehouseName: warehouse.name,
        item,
        qty,
        isUnallocated: false,
        statusText: qty <= 0 ? 'ต้องสั่งซื้อ' : item.minStock > 0 && qty <= item.minStock ? 'ใกล้หมด' : 'ปกติ',
      })),
      ...(!isBranchManager && whScope === 'all'
        ? unallocatedRows
            .filter(({ item }) => itemScope === 'all' || item.id === itemScope)
            .map(({ item, qty }) => ({
              key: `unallocated:${item.id}`,
              warehouseName: 'สต๊อกกลาง (รอจัดเข้าคลัง)',
              item,
              qty,
              isUnallocated: true,
              statusText: 'รอจัดเข้าคลัง',
            }))
        : []),
    ];
    const totalQty = roundConsumableQty(list.reduce((s, r) => s + r.qty, 0));
    const totalValue = roundConsumableMoney(
      list.reduce((s, r) => roundConsumableMoney(s + roundConsumableMoney(r.qty * r.item.unitPrice)), 0),
    );
    const lowCount = list.filter((r) => !r.isUnallocated && r.item.minStock > 0 && r.qty <= r.item.minStock).length;
    return { list, totalQty, totalValue, lowCount };
  };

  const sumUsageTotals = (rows: ConsumableWarehouseUsageRowDto[]) => ({
    used: roundConsumableQty(rows.reduce((s, r) => s + Number(r.used || 0), 0)),
    amount: roundConsumableMoney(rows.reduce((s, r) => s + Number(r.amount || 0), 0)),
    received: roundConsumableQty(rows.reduce((s, r) => s + Number(r.received || 0), 0)),
    adjusted: roundConsumableQty(rows.reduce((s, r) => s + Number(r.adjusted || 0), 0)),
  });

  const {
    list: reportStockList,
    totalQty: reportTotalQty,
    totalValue: reportTotalValue,
  } = buildStockBalanceData(effectiveScopeWh, filterItem);

  const usageColLabel = REPORT_VIEW_OPTIONS.find((o) => o.key === reportGroupBy)?.colLabel || 'คลัง';
  const {
    used: usageTotalUsed,
    amount: usageTotalAmount,
    received: usageTotalReceived,
    adjusted: usageTotalAdjusted,
  } = sumUsageTotals(usageRows);

  const resolveActorDisplay = (actorId: string, extraActors?: { id: string; name: string }[]) => {
    if (actorId === 'all') return '';
    return (
      [
        ...seenActorsRef.current.entries(),
        ...usageActors.map((a) => [a.id, a.name] as const),
        ...(extraActors || []).map((a) => [a.id, a.name] as const),
      ].find(([id]) => id === actorId)?.[1] || actorId
    );
  };

  const submitWithdraw = async (payload: ConsumableWithdrawSubmitPayload) => {
    const whId = payload.warehouseId || branchWh || whList[0]?.id || '';
    if (!whId || payload.items.length === 0 || submittingRef.current) return;
    submittingRef.current = true;
    const withdrawSig = JSON.stringify([whId, payload.vehicleId || null, payload.items, payload.note || '']);
    let withdrawIdem = withdrawIdemRef.current;
    if (!withdrawIdem || withdrawIdem.signature !== withdrawSig) {
      withdrawIdem = {
        signature: withdrawSig,
        key: `creq-${user.id}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      };
      withdrawIdemRef.current = withdrawIdem;
    }
    setBusy(true);
    try {
      const photoIds: string[] = [];
      for (const p of payload.photos) {
        if (p.uploadedId) photoIds.push(p.uploadedId);
        else {
          const up = await api.uploadPhoto(p.blob, 'pick');
          photoIds.push(up.id);
        }
      }
      const res = await api.createConsumableRequisition({
        warehouseId: whId,
        vehicleId: payload.vehicleId,
        items: payload.items,
        note: payload.note,
        photoIds,
        idempotencyKey: withdrawIdem.key,
      });
      withdrawIdemRef.current = null;
      const whName = whList.find((w) => w.id === whId)?.name || whId;
      const respItems = res.requisition?.items || [];
      setReceipt({
        reqId: res.requisition?.id || '',
        warehouseName: whName,
        items:
          respItems.length > 0
            ? respItems.map((it) => ({
                name: it.consumableName,
                qty: it.qty,
                unit: it.unit,
                lineTotal: it.lineTotal,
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
      onToast(`บันทึกการเบิกวัสดุสิ้นเปลือง ${payload.items.length} รายการแล้ว`);
      await Promise.all([loadData(), onDataChanged()]);
      setWithdrawOpen(false);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกการเบิกไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const confirmCancelReq = async () => {
    if (!viewReq || submittingRef.current) return;
    if (!cancelReason.trim()) {
      onToast('กรุณาระบุเหตุผลในการยกเลิกใบเบิก', true);
      return;
    }
    submittingRef.current = true;
    setBusy(true);
    try {
      const res = await api.cancelConsumableRequisition(viewReq.id, cancelReason.trim());
      onToast(`ยกเลิกใบเบิก ${viewReq.id} และคืนสต๊อกแล้ว`);
      setViewReq(res.requisition);
      setCancelling(false);
      setCancelReason('');
      await Promise.all([loadData(), onDataChanged()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ยกเลิกใบเบิกไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const openExportModal = () => {
    const nextWh = branchWh || (view === 'dash' || view === 'missing' || view === 'items' ? 'all' : filterWh);
    const nextActor = view === 'history' || view === 'reports' ? filterActor : 'all';
    const nextItem = view === 'history' || view === 'reports' ? filterItem : 'all';
    const nextStatus = view === 'history' ? filterStatus : 'all';
    const nextKind = view === 'missing' ? 'missing' : view === 'history' && histKind !== 'requisition' ? histKind : 'all';
    setExpWh(nextWh);
    setExpActor(nextActor);
    setExpItem(nextItem);
    setExpStatus(nextStatus);
    setExpKind(nextKind);
    setExpSearch(view === 'history' ? histSearch : '');
    setExpFrom(view === 'dash' || view === 'items' || view === 'missing' ? '' : dfrom);
    setExpTo(view === 'dash' || view === 'items' || view === 'missing' ? '' : dto);
    setExpGroupBy(reportGroupBy);
    setExpInclude(
      view === 'missing'
        ? { summary: false, requisitions: false, stockLogs: true, balances: true }
        : view === 'history'
          ? {
              summary: true,
              requisitions: histKind === 'all' || histKind === 'requisition',
              stockLogs: histKind !== 'requisition',
              balances: true,
            }
          : { summary: true, requisitions: true, stockLogs: true, balances: true },
    );
    setExportOpen(true);
    if (usageActors.length === 0 && isMgrOrAdmin) {
      void api
        .getConsumableUsage({ groupBy: 'actor', warehouseId: branchWh || 'all' })
        .then(({ actors }) => {
          if (actors?.length) setUsageActors(actors);
        })
        .catch(() => {});
    }
  };

  const hasAnyExportSection =
    expInclude.summary || expInclude.requisitions || expInclude.stockLogs || expInclude.balances;

  const loadExportPayload = async (mode: 'xlsx' | 'pdf' | 'jpeg'): Promise<{
    sections: ConsumablesA4Section[];
    jpegSections: ConsumablesA4Section[];
    docTitle: string;
    filenamePrefix: string;
    scopeText: string;
    periodText: string;
    kpis: {
      completedReqCount: number;
      cancelledReqCount: number;
      totalUsedQty: number;
      totalUsedAmount: number;
      totalStockValue: number;
      lowStockCount: number;
    };
  }> => {
    const wScope = branchWh || expWh;
    const gMeta = REPORT_VIEW_OPTIONS.find((o) => o.key === expGroupBy) || REPORT_VIEW_OPTIONS[0];
    const searchQ = expSearch.trim() ? expSearch.trim() : undefined;
    const searchLower = searchQ ? searchQ.toLowerCase() : '';
    const getMatchedReqLines = (r: ConsumableRequisitionDto) => {
      let lines = expItem !== 'all' ? r.items.filter((it) => it.consumableId === expItem) : r.items;
      if (searchLower) {
        const headerMatch = [r.id, r.warehouseName, r.actorName, r.vehicleLabel || '', r.note || ''].some((v) =>
          v.toLowerCase().includes(searchLower),
        );
        if (!headerMatch) {
          const matched = lines.filter((it) =>
            `${it.consumableCode || ''} ${it.consumableName}`.toLowerCase().includes(searchLower),
          );
          if (matched.length > 0) lines = matched;
        }
      }
      return lines;
    };

    const needUsage = expInclude.summary || mode === 'jpeg';
    const needReqs = expInclude.requisitions || mode === 'jpeg';
    const needLogs = expInclude.stockLogs;

    const [usageRes, reqExportRes, logExportRes] = await Promise.all([
      needUsage
        ? api.getConsumableUsage({
            groupBy: expGroupBy,
            warehouseId: wScope,
            consumableId: expItem,
            actorId: expActor,
            status: expStatus !== 'all' ? expStatus : undefined,
            search: searchQ,
            from: expFrom || undefined,
            to: expTo || undefined,
          })
        : Promise.resolve(null),
      needReqs
        ? api.getConsumableRequisitions({
            warehouseId: wScope,
            consumableId: expItem,
            actorId: expActor,
            from: expFrom || undefined,
            to: expTo || undefined,
            status: expStatus !== 'all' ? expStatus : undefined,
            search: searchQ,
            all: true,
            limit: 'all',
          })
        : Promise.resolve(null),
      needLogs
        ? api.getConsumableStockLogs(expItem, 'all', {
            warehouseId: wScope,
            from: expFrom || undefined,
            to: expTo || undefined,
            search: searchQ,
            actorId: expActor,
            kind: expKind === 'all' ? 'non-requisition' : expKind,
          })
        : Promise.resolve(null),
    ]);

    if (usageRes?.actors?.length) {
      setUsageActors(usageRes.actors);
    }

    const actorResolved = resolveActorDisplay(expActor, usageRes?.actors);
    const kindLabelMap: Record<string, string> = {
      all: 'ทั้งหมด',
      in: 'เฉพาะรับเข้า',
      adjust: 'เฉพาะปรับยอด',
      missing: 'เฉพาะวัสดุหาย',
      allocate: 'เฉพาะจัดสรรคลัง',
      cancel: 'เฉพาะคืนสต๊อก (ยกเลิก)',
    };
    const statusText =
      expStatus === 'completed' ? ' · สถานะ เบิกสำเร็จ' : expStatus === 'cancelled' ? ' · สถานะ ยกเลิก' : '';
    const kindText = expKind !== 'all' ? ` · ประเภท ${kindLabelMap[expKind] || expKind}` : '';
    const searchText = searchQ ? ` · ค้นหา "${searchQ}"` : '';
    const scopeText = `ขอบเขต ${whList.find((w) => w.id === wScope)?.name || 'ทุกคลัง'} · รายการ ${consumables.find((c) => c.id === expItem)?.name || 'ทุกรายการ'}${actorResolved ? ` · ผู้เบิก ${actorResolved}` : ''}${statusText}${kindText}${searchText}`;
    const periodText = expFrom || expTo ? `ช่วงวันที่ ${expFrom || 'เริ่มต้น'} ถึง ${expTo || 'ปัจจุบัน'}` : 'ทุกวันที่มีข้อมูล';

    let summarySection: ConsumablesA4Section | null = null;
    if (usageRes && expInclude.summary) {
      const totals = sumUsageTotals(usageRes.rows);
      summarySection = {
        name: `สรุปต้นทุน (${gMeta.label})`,
        colWidths: [32, 16, 18, 16, 16],
        currencyColumns: [2],
        alignLeftCols: [0],
        totalFormulas: {
          1: { type: 'sum' },
          2: { type: 'sum' },
          3: { type: 'sum' },
          4: { type: 'sum' },
        },
        rows: [
          [gMeta.colLabel, 'จำนวนเบิก (หน่วยหลัก)', 'ต้นทุนเบิก (บาท)', 'ยอดรับเข้า', 'ยอดปรับ/หาย'],
          ...usageRes.rows.map((r) => [r.label, r.used, r.amount, r.received, r.adjusted]),
          ...(usageRes.rows.length > 0
            ? [['รวมทั้งหมด', totals.used, totals.amount, totals.received, totals.adjusted]]
            : []),
        ],
      };
    }

    let reqSection: ConsumablesA4Section | null = null;
    let reqJpegSection: ConsumablesA4Section | null = null;
    if (reqExportRes && expInclude.requisitions) {
      const rows: (string | number)[][] = [
        [
          'เลขใบเบิก',
          'วัน-เวลา',
          'คลัง',
          'ผู้ที่เบิก',
          'รถขนส่ง',
          'รหัสวัสดุ',
          'รายการวัสดุ',
          'จำนวน',
          'หน่วย',
          'เทียบหน่วยหลัก',
          'ราคา/หน่วย (บาท)',
          'มูลค่ารวม (บาท)',
          'สถานะ / หมายเหตุ',
        ],
      ];
      const jpegRows: (string | number)[][] = [
        ['เลข/เวลา', 'คลัง', 'ผู้เบิก / รถ', 'รหัส · รายการ', 'จำนวน', 'มูลค่า (บาท)', 'สถานะ'],
      ];
      let completedReqCnt = 0;
      let sumBaseQty = 0;
      let sumAmt = 0;
      for (const r of reqExportRes.requisitions) {
        if (r.status === 'completed') completedReqCnt++;
        const lines = getMatchedReqLines(r);
        const statusNote =
          r.status === 'cancelled'
            ? `ยกเลิก${r.cancelledByName ? ` (โดย ${r.cancelledByName})` : ''}${r.cancelReason ? `: ${r.cancelReason}` : ''}`
            : `เบิกสำเร็จ${r.note ? ` · ${r.note}` : ''}`;
        for (const it of lines) {
          const lineBaseQty = roundConsumableQty(it.baseQty && it.baseQty > 0 ? it.baseQty : it.qty);
          if (r.status === 'completed') {
            sumBaseQty = roundConsumableQty(sumBaseQty + lineBaseQty);
            sumAmt = roundConsumableMoney(sumAmt + Number(it.lineTotal || 0));
          }
          rows.push([
            r.id,
            formatThaiTime(r.createdAt),
            r.warehouseName,
            r.actorName,
            r.vehicleLabel || '—',
            it.consumableCode || '—',
            it.consumableName,
            it.qty,
            it.unit,
            lineBaseQty,
            it.unitPrice,
            it.lineTotal,
            statusNote,
          ]);
          jpegRows.push([
            `${r.id} · ${formatThaiTime(r.createdAt)}`,
            r.warehouseName,
            r.vehicleLabel ? `${r.actorName} (${r.vehicleLabel})` : r.actorName,
            `${it.consumableCode ? `${it.consumableCode} ` : ''}${it.consumableName}`,
            `${formatQty(it.qty)} ${it.unit}`,
            it.lineTotal,
            r.status === 'cancelled' ? 'ยกเลิก' : 'สำเร็จ',
          ]);
        }
      }
      if (rows.length > 1) {
        rows.push([
          'รวมทั้งหมด (เฉพาะเบิกสำเร็จ)',
          `${completedReqCnt} ใบ (จาก ${reqExportRes.requisitions.length} ใบ)`,
          '',
          '',
          '',
          '',
          '',
          '',
          'หน่วยหลักรวม:',
          sumBaseQty,
          '',
          sumAmt,
          '',
        ]);
        jpegRows.push([
          'รวมทั้งหมด',
          `สำเร็จ ${completedReqCnt}/${reqExportRes.requisitions.length}`,
          '',
          '',
          `${formatQty(sumBaseQty)} (หลัก)`,
          sumAmt,
          '',
        ]);
      }
      reqSection = {
        name: 'ประวัติการเบิกวัสดุ',
        colWidths: [9, 12, 10, 10, 9, 8, 15, 6, 6, 8, 9, 10, 14],
        unitCostColumns: [10],
        currencyColumns: [11],
        alignLeftCols: [0, 2, 3, 4, 5, 6, 12],
        totalFormulas: {
          9: expStatus === 'completed' ? { type: 'sum' } : { type: 'sumif', criteriaCol: 12, criteria: 'เบิกสำเร็จ*' },
          11: expStatus === 'completed' ? { type: 'sum' } : { type: 'sumif', criteriaCol: 12, criteria: 'เบิกสำเร็จ*' },
        },
        rows,
      };
      reqJpegSection = {
        name: 'ประวัติการเบิกวัสดุ',
        colWidths: [15, 13, 14, 21, 13, 12, 12],
        currencyColumns: [5],
        alignLeftCols: [0, 1, 2, 3, 6],
        rows: jpegRows,
      };
    }

    let logSection: ConsumablesA4Section | null = null;
    let logJpegSection: ConsumablesA4Section | null = null;
    if (logExportRes && expInclude.stockLogs) {
      const logRows: (string | number)[][] = [
        [
          'วัน-เวลา',
          'ประเภท',
          'คลัง',
          'รหัสวัสดุ',
          'วัสดุ',
          'ก่อน',
          'เปลี่ยนแปลง',
          'หลัง',
          'หน่วย',
          'ราคา/หน่วย (บาท)',
          'มูลค่า (บาท)',
          'ผู้ทำรายการ',
          'หมายเหตุ',
        ],
      ];
      const jpegLogRows: (string | number)[][] = [
        ['วัน-เวลา', 'ประเภท', 'คลัง', 'รหัส · วัสดุ', 'เปลี่ยนแปลง', 'มูลค่า (บาท)', 'ผู้ทำ/หมายเหตุ'],
      ];
      let sumDelta = 0;
      let sumLogVal = 0;
      for (const l of logExportRes.logs) {
        const itemRef = consumables.find((c) => c.id === l.consumableId);
        const val = roundConsumableMoney(l.qtyDelta * l.unitPrice);
        sumDelta = roundConsumableQty(sumDelta + Number(l.qtyDelta || 0));
        sumLogVal = roundConsumableMoney(sumLogVal + val);
        const actLabel = NON_REQ_ACTION_LABELS[l.warehouseAction || l.kind] ?? 'ยกเลิกเบิก';
        const whName = whList.find((w) => w.id === l.warehouseId)?.name ?? 'ไม่ระบุคลัง';
        logRows.push([
          formatThaiTime(l.createdAt),
          actLabel,
          whName,
          itemRef?.code || '—',
          l.consumableName,
          l.qtyBefore,
          l.qtyDelta,
          l.qtyAfter,
          itemRef?.unit ?? '—',
          l.unitPrice,
          val,
          l.actorName,
          l.note || '—',
        ]);
        jpegLogRows.push([
          formatThaiTime(l.createdAt),
          actLabel,
          whName,
          `${itemRef?.code ? `${itemRef.code} ` : ''}${l.consumableName}`,
          `${l.qtyDelta > 0 ? '+' : ''}${formatQty(l.qtyDelta)} (หลัง ${formatQty(l.qtyAfter)})`,
          val,
          `${l.actorName}${l.note ? ` · ${l.note}` : ''}`,
        ]);
      }
      if (logRows.length > 1) {
        logRows.push([
          'รวมทั้งหมด',
          `${logExportRes.logs.length} รายการ`,
          '',
          '',
          '',
          '',
          sumDelta,
          '',
          '',
          '',
          sumLogVal,
          '',
          '',
        ]);
        jpegLogRows.push(['รวมทั้งหมด', `${logExportRes.logs.length} รายการ`, '', '', sumDelta, sumLogVal, '']);
      }
      logSection = {
        name: 'ความเคลื่อนไหวสต๊อก',
        colWidths: [12, 10, 10, 8, 15, 7, 7, 7, 6, 9, 10, 10, 14],
        unitCostColumns: [9],
        currencyColumns: [10],
        alignLeftCols: [0, 1, 2, 3, 4, 11, 12],
        totalFormulas: {
          6: { type: 'sum' },
          10: { type: 'sum' },
        },
        rows: logRows,
      };
      logJpegSection = {
        name: 'ความเคลื่อนไหวสต๊อก',
        colWidths: [13, 11, 13, 22, 14, 12, 15],
        currencyColumns: [5],
        alignLeftCols: [0, 1, 2, 3, 6],
        rows: jpegLogRows,
      };
    }

    const balanceData = buildStockBalanceData(wScope, expItem);
    const balanceSection: ConsumablesA4Section | null = expInclude.balances
      ? {
          name: 'ยอดคงเหลือปัจจุบัน',
          colWidths: [17, 10, 26, 9, 12, 12, 15, 11],
          unitCostColumns: [5],
          currencyColumns: [6],
          alignLeftCols: [0, 1, 2, 7],
          totalFormulas: {
            4: { type: 'sum' },
            6: { type: 'sum' },
          },
          rows: [
            ['คลัง', 'รหัสวัสดุ', 'รายการวัสดุ', 'หน่วย', 'ยอดคงเหลือ', 'ราคา/หน่วย (บาท)', 'มูลค่าสต็อก (บาท)', 'สถานะ'],
            ...balanceData.list.map(({ warehouseName, item, qty, statusText }) => [
              warehouseName,
              item.code || '—',
              item.name,
              item.unit,
              qty,
              item.unitPrice,
              roundConsumableMoney(qty * item.unitPrice),
              statusText,
            ]),
            ...(balanceData.list.length > 0
              ? [['รวมทั้งหมด', `${balanceData.list.length} รายการ`, '', '', balanceData.totalQty, '', balanceData.totalValue, '']]
              : []),
          ],
        }
      : null;

    const sections = [summarySection, reqSection, logSection, balanceSection].filter(
      (s): s is ConsumablesA4Section => Boolean(s),
    );
    const jpegSections = [summarySection, balanceSection, reqJpegSection, logJpegSection].filter(
      (s): s is ConsumablesA4Section => Boolean(s),
    );

    const allFetchedReqs = reqExportRes?.requisitions || [];
    const completedReqs = allFetchedReqs.filter((r) => r.status === 'completed');
    const cancelledReqs = allFetchedReqs.filter((r) => r.status === 'cancelled');

    let completedLinesQty = 0;
    let completedLinesAmt = 0;
    for (const r of completedReqs) {
      const lines = getMatchedReqLines(r);
      for (const it of lines) {
        completedLinesQty = roundConsumableQty(
          completedLinesQty + (it.baseQty && it.baseQty > 0 ? it.baseQty : it.qty),
        );
        completedLinesAmt = roundConsumableMoney(completedLinesAmt + Number(it.lineTotal || 0));
      }
    }

    const totalUsedQty = reqExportRes
      ? completedLinesQty
      : usageRes && expStatus !== 'cancelled'
        ? sumUsageTotals(usageRes.rows).used
        : 0;
    const totalUsedAmount = reqExportRes
      ? completedLinesAmt
      : usageRes && expStatus !== 'cancelled'
        ? sumUsageTotals(usageRes.rows).amount
        : 0;

    const onlyHistoryLogs =
      !expInclude.summary && !expInclude.balances && (expInclude.requisitions || expInclude.stockLogs);
    const docTitle = onlyHistoryLogs
      ? 'รายงานประวัติการเบิกและความเคลื่อนไหววัสดุสิ้นเปลือง'
      : 'รายงานวัสดุสิ้นเปลือง (ยอดเบิก ต้นทุน และคงเหลือ)';
    const filenamePrefix = onlyHistoryLogs ? 'ac-consumables-history' : 'ac-consumables-report';

    return {
      sections,
      jpegSections,
      docTitle,
      filenamePrefix,
      scopeText,
      periodText,
      kpis: {
        completedReqCount: completedReqs.length,
        cancelledReqCount: cancelledReqs.length,
        totalUsedQty,
        totalUsedAmount,
        totalStockValue: balanceData.totalValue,
        lowStockCount: balanceData.lowCount,
      },
    };
  };

  const handleExportXlsx = async () => {
    if (!hasAnyExportSection) {
      onToast('กรุณาเลือกส่วนประกอบรายงานอย่างน้อย 1 รายการ', true);
      return;
    }
    setBusy(true);
    try {
      const { sections, filenamePrefix, scopeText, periodText } = await loadExportPayload('xlsx');
      const bytes = buildConsumablesXlsxBytes(sections, {
        actorName: user.name,
        scope: scopeText,
        period: periodText,
        bw: bwExport,
      });
      downloadBlob(
        new Blob([new Uint8Array(bytes)], {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        }),
        `${filenamePrefix}${bwExport ? '-BW' : ''}-${bangkokYmd()}.xlsx`,
      );
      onToast(`ส่งออก Excel (.xlsx) ${sections.length} ชีตแล้ว`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ส่งออก Excel ไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const handleExportPdf = async () => {
    if (!hasAnyExportSection) {
      onToast('กรุณาเลือกส่วนประกอบรายงานอย่างน้อย 1 รายการ', true);
      return;
    }
    setBusy(true);
    try {
      const { sections, docTitle, scopeText, periodText } = await loadExportPayload('pdf');
      await triggerPrintHtml(
        buildConsumablesA4ReportHtml(sections, {
          actorName: user.name,
          scope: scopeText,
          period: periodText,
          bw: bwExport,
          docTitle,
        }),
      );
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'พิมพ์รายงานไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const handleExportJpeg = async () => {
    if (!hasAnyExportSection) {
      onToast('กรุณาเลือกส่วนประกอบรายงานอย่างน้อย 1 รายการ', true);
      return;
    }
    setBusy(true);
    try {
      const { jpegSections, docTitle, filenamePrefix, scopeText, periodText, kpis } = await loadExportPayload('jpeg');
      await exportConsumablesSummaryJpeg({
        docTitle,
        scope: scopeText,
        period: periodText,
        actorName: user.name,
        bw: bwExport,
        filenamePrefix: `${filenamePrefix}-card`,
        kpis,
        sections: jpegSections,
      });
      onToast(`ส่งออกรูปภาพสรุป${bwExport ? ' (ขาวดำทางการ)' : ''} แล้ว`);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ส่งออกรูปภาพไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const filteredItems = consumables.filter((c) => {
    if (!showInactive && !c.isActive) return false;
    const q = itemSearch.trim().toLowerCase();
    return q ? [c.name, c.code, c.unit, c.note].join(' ').toLowerCase().includes(q) : true;
  });

  const actorOptions = (() => {
    for (const r of requisitions) {
      if (r.actorId && r.actorName) seenActorsRef.current.set(r.actorId, r.actorName);
    }
    for (const a of usageActors) {
      if (a.id && a.name) seenActorsRef.current.set(a.id, a.name);
    }
    return [...seenActorsRef.current.entries()]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'th'));
  })();

  const renderPager = (which: 'requisitions' | 'stock') => {
    const pg = which === 'stock' ? stockPage : reqPage;
    return (
      <div className="row" style={{ gap: 8, justifyContent: 'space-between', flexWrap: 'wrap', padding: 8 }}>
        <button
          type="button"
          className="hist-clear-btn"
          disabled={loading}
          onClick={() => setShowAllRows((v) => !v)}
        >
          {showAllRows ? '📄 สลับเป็นแบ่งหน้า (40/หน้า)' : '📚 ดึงทั้งหมดตั้งแต่เริ่มบันทึก'}
        </button>
        {!showAllRows && (pg > 0 || hasMore[which]) && (
          <div className="row" style={{ gap: 8 }}>
            <button
              type="button"
              className="hist-clear-btn"
              disabled={loading || pg === 0}
              onClick={() => stepPage(which, -1)}
            >
              ก่อนหน้า
            </button>
            <span>หน้า {pg + 1}</span>
            <button
              type="button"
              className="hist-clear-btn"
              disabled={loading || !hasMore[which]}
              onClick={() => stepPage(which, 1)}
            >
              ถัดไป
            </button>
          </div>
        )}
      </div>
    );
  };

  if (!isMgrOrAdmin) {
    return (
      <div className="card muted" style={{ textAlign: 'center', padding: 28 }}>
        เฉพาะผู้จัดการหรือแอดมินเท่านั้นที่สามารถเข้าดูหน้าจัดการวัสดุสิ้นเปลืองได้
      </div>
    );
  }

  return (
    <div className="hist-page consumables-page">
      <div className="hist-header-bar">
        <div className="hist-header-left">
          <PageBadgeIconSvg kind={view === 'items' ? 'settings' : 'jobs'} size={46} />
          <div>
            <h1 className="hist-title">
              {
                {
                  items: 'ตั้งค่าวัสดุสิ้นเปลือง',
                  dash: 'ภาพรวมวัสดุสิ้นเปลือง',
                  history: 'ประวัติวัสดุสิ้นเปลือง',
                  reports: 'รายงานวัสดุสิ้นเปลือง',
                  missing: 'วัสดุหาย',
                }[view]
              }
            </h1>
            <p className="hist-subtitle">
              {view === 'items'
                ? 'เพิ่ม/แก้ไขรายการวัสดุสิ้นเปลือง หน่วยนับ จำนวนชิ้น ราคาต่อหน่วย ต้นทุนเฉลี่ยต่อชิ้น และปรับสต๊อก'
                : 'ติดตามยอดเบิกวัสดุสิ้นเปลือง หน่วยที่เบิก ผู้ที่เบิก และสรุปต้นทุน (บาท)'}{' '}
              ·{' '}
              <b style={{ color: user.role === 'admin' ? '#ea580c' : '#7c3aed' }}>
                {user.role === 'admin'
                  ? '🛡️ สิทธิ์แอดมิน: เห็นทุกคลัง'
                  : isBranchManager
                    ? `👑 สิทธิ์ผู้จัดการ: เห็นทั้งหมดใน ${whList.find((w) => w.id === branchWh)?.name || branchWh}`
                    : '👑 สิทธิ์ผู้จัดการส่วนกลาง (ทุกคลัง)'}
              </b>
            </p>
          </div>
        </div>
        <div className="hist-header-right" style={{ gap: 8, flexWrap: 'wrap' }}>
          {view === 'items' && canManageItems && (
            <label className="dash-pill-btn soft">
              นำเข้า Excel/CSV
              <input
                type="file"
                accept=".xlsx,.csv"
                disabled={busy}
                aria-label="นำเข้ารายการวัสดุจาก Excel หรือ CSV"
                onChange={(e) => {
                  const file = e.currentTarget.files?.[0];
                  e.currentTarget.value = '';
                  if (file) void importFile(file);
                }}
              />
            </label>
          )}
          {view === 'items' && canManageItems && (
            <button
              type="button"
              className="dash-pill-btn primary"
              style={{ background: 'linear-gradient(135deg, #f59e0b, #ea580c)' }}
              onClick={openNewItem}
            >
              <span className="dash-pill-plus">＋</span> เพิ่มวัสดุ &amp; ราคา
            </button>
          )}
          {view === 'dash' && firstManageableWhId && activeItems.length > 0 && (
            <button
              type="button"
              className="dash-pill-btn soft"
              onClick={() => openWhStockModal(firstManageableWhId, 'in')}
            >
              📥 รับเข้าสต๊อกคลัง
            </button>
          )}
          <button
            type="button"
            className="dash-pill-btn primary"
            onClick={() => {
              setWithdrawInitWh('');
              openWithdrawModal();
            }}
            disabled={activeItems.length === 0}
          >
            📦 บันทึกเบิกวัสดุ
          </button>
          {isMgrOrAdmin && (
            <button
              disabled={loading || busy}
              type="button"
              className="dash-pill-btn soft"
              onClick={openExportModal}
            >
              ⬇ ส่งออกรายงาน
            </button>
          )}
          <button
            type="button"
            className="dash-pill-btn soft"
            disabled={loading}
            onClick={() => void loadData()}
          >
            🔄 อัปเดตข้อมูล
          </button>
        </div>
      </div>

      {view === 'dash' && (
        <div className="dash-kpi-grid" style={{ marginBottom: 14 }}>
          {(
            [
              {
                key: 'items',
                cls: 'dash-kpi-total',
                icon: '🏷️',
                value: fmtInt(reqSummary?.activeItemsCount ?? activeItems.length),
                label: 'รายการวัสดุที่ใช้งาน',
                sub: 'ตั้งค่ารายการและราคา ›',
                target: 'items' as const,
              },
              {
                key: 'reqs',
                cls: 'dash-kpi-inUse',
                icon: '📦',
                value: fmtInt(reqSummary?.requisitionsCount ?? 0),
                label: 'ใบเบิกสำเร็จ',
                sub: 'ดูประวัติการเบิก ›',
                target: 'history' as const,
              },
              {
                key: 'qty',
                cls: 'dash-kpi-empty',
                icon: '🔢',
                value: formatQty(reqSummary?.totalUsedQty ?? 0),
                label: 'จำนวนที่เบิกรวม (หน่วยหลัก)',
                sub: 'ติดตามหน่วยที่เบิก ›',
                target: 'history' as const,
              },
              {
                key: 'amt',
                cls: 'dash-kpi-review',
                icon: '💰',
                value: `฿${fmtMoney2(reqSummary?.totalUsedAmount ?? 0)}`,
                label: 'มูลค่าเบิกรวม (บาท)',
                sub: 'สรุปต้นทุนรายคลัง/ผู้เบิก ›',
                target: 'reports' as const,
                borderColor: '#f59e0b',
                numColor: '#b45309',
              },
              {
                key: 'stockVal',
                cls: 'dash-kpi-transit',
                icon: '🏬',
                value: `฿${fmtMoney2(reqSummary?.totalStockValue ?? 0)}`,
                label: 'มูลค่าสต๊อกคงเหลือ',
                sub: isBranchManager
                  ? 'คงเหลือในคลังของคุณ ›'
                  : `ในคลัง ฿${fmtMoney2(inWhStockValue)} · สต๊อกกลาง ฿${fmtMoney2(unallocatedStockValue)}`,
                target: 'reports' as const,
                numColor: '#0f766e',
              },
              {
                key: 'low',
                cls: 'dash-kpi-damaged',
                icon: '⚠️',
                value: fmtInt(reqSummary?.lowStockCount ?? 0),
                label: 'รายการสต๊อกต่ำ/ใกล้หมด',
                sub: 'ตั้งค่าเกณฑ์สต๊อกขั้นต่ำ ›',
                target: 'items' as const,
              },
            ] as const
          ).map((kpi) => (
            <button
              key={kpi.key}
              type="button"
              className={`dash-kpi-card ${kpi.cls} clickable`}
              style={'borderColor' in kpi && kpi.borderColor ? { borderColor: kpi.borderColor } : undefined}
              onClick={() => onNavigateView(kpi.target)}
            >
              <div className="dash-kpi-icon" style={{ fontSize: 28 }}>
                {kpi.icon}
              </div>
              <div className="dash-kpi-body">
                <b
                  className="dash-kpi-num"
                  style={'numColor' in kpi && kpi.numColor ? { color: kpi.numColor } : undefined}
                >
                  {kpi.value}
                </b>
                <span className="dash-kpi-label">{kpi.label}</span>
                <span className="dash-kpi-sub">{kpi.sub}</span>
              </div>
            </button>
          ))}
        </div>
      )}

      {view === 'dash' && whList.length > 0 && (
        <>
          <div className="dash-section-head">
            <DashWarehouseHeaderIconSvg size={28} />
            <h2>{isBranchManager ? 'คลังของคุณ' : 'คลังทั้งหมด'}</h2>
          </div>
          <div className="dash-wh-grid">
            {(() => {
              const renderedWhCards = whList
                .map((w) => {
                  const colorHex = w.colorHex || warehouses.find((x) => x.id === w.id)?.colorHex || '';
                  const theme = resolveWarehouseTheme(colorHex);
                  const whRows = allWhItemStocks.filter((x) => x.warehouse.id === w.id && x.qty > 0);
                  if (!isBranchManager && whRows.length === 0) return null;
                  return (
                    <section
                      key={w.id}
                      className="dash-wh-card consumable-warehouse-card"
                      aria-labelledby={`consumable-warehouse-${w.id}`}
                      style={{ background: theme.gradient, boxShadow: theme.shadow }}
                    >
                      <div className="dash-wh-top">
                        <h3 className="dash-wh-name-wrap dash-wh-name" id={`consumable-warehouse-${w.id}`}>
                          <DashCardWarehouseIconSvg size={24} />
                          <span>{w.name}</span>
                        </h3>
                        <DashWarehouseCratesSvg variant={theme.crates} />
                      </div>
                      <ConsumableCardStockList rows={whRows} title="รายการสินค้าคงเหลือ" showValue />
                      <div className="consumable-warehouse-actions">
                        <button
                          type="button"
                          className="dash-pill-btn white"
                          onClick={() => {
                            setWithdrawInitWh(w.id);
                            openWithdrawModal();
                          }}
                        >
                          เบิกวัสดุ
                        </button>
                        {canManageWhStock(w.id) && (
                          <>
                            <button
                              type="button"
                              className="dash-pill-btn soft"
                              onClick={() => openWhStockModal(w.id, 'in')}
                            >
                              รับเข้า
                            </button>
                            <button
                              type="button"
                              className="dash-pill-btn soft"
                              onClick={() => openWhStockModal(w.id, 'adjust')}
                            >
                              ปรับยอด
                            </button>
                          </>
                        )}
                      </div>
                    </section>
                  );
                })
                .filter(Boolean);
              if (renderedWhCards.length === 0 && (isBranchManager || unallocatedRows.length === 0)) {
                return (
                  <div className="card muted" style={{ gridColumn: '1 / -1', textAlign: 'center', padding: 20 }}>
                    ยังไม่มีสต๊อกวัสดุสิ้นเปลืองคงเหลือในคลัง (กด &ldquo;รับเข้าสต๊อกคลัง&rdquo; เพื่อเติมสต๊อก)
                  </div>
                );
              }
              return renderedWhCards;
            })()}
            {!isBranchManager && unallocatedRows.length > 0 && (
              <section
                className="dash-wh-card consumable-warehouse-card"
                aria-label="สต๊อกกลางรอจัดสรรเข้าคลัง"
                style={{
                  background: 'linear-gradient(135deg, #b45309, #92400e)',
                  boxShadow: '0 10px 26px rgba(146, 64, 14, 0.24)',
                }}
              >
                <div className="dash-wh-top">
                  <h3 className="dash-wh-name-wrap dash-wh-name">
                    <DashCardWarehouseIconSvg size={24} />
                    <span>สต๊อกกลาง (รอจัดเข้าคลัง)</span>
                  </h3>
                  <DashWarehouseCratesSvg variant="orange" />
                </div>
                <ConsumableCardStockList
                  rows={unallocatedRows}
                  title="รายการสินค้ารอจัดเข้าคลัง"
                  showValue
                  showStatus={false}
                />
                {canManageItems && firstManageableWhId && (
                  <div className="consumable-warehouse-actions">
                    <button
                      type="button"
                      className="dash-pill-btn white"
                      onClick={() => openWhStockModal(firstManageableWhId, 'allocate', unallocatedRows[0]?.item.id)}
                    >
                      จัดเข้าคลัง
                    </button>
                  </div>
                )}
              </section>
            )}
          </div>

          <div className="consumable-dash-split">
            {[
              { key: 'wh', title: '🏭 ยอดเบิกและต้นทุนตามคลัง', colLabel: 'คลัง', rows: dashWhUsage },
              { key: 'actor', title: '👤 ยอดเบิกและต้นทุนตามผู้เบิก', colLabel: 'ผู้ที่เบิก', rows: dashActorUsage },
            ].map((panel) => {
              const activeRows = panel.rows.filter((r) => Number(r.used || 0) > 0 || Number(r.amount || 0) > 0);
              const tot = sumUsageTotals(activeRows);
              return (
                <div key={panel.key} className="card" style={{ margin: 0 }}>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                    <h3 style={{ margin: 0 }}>{panel.title}</h3>
                    <button
                      type="button"
                      className="hist-clear-btn"
                      onClick={() => onNavigateView('reports')}
                    >
                      ดูรายงานฉบับเต็ม ›
                    </button>
                  </div>
                  <div className="scroll">
                    <table className="hist-table">
                      <thead>
                        <tr>
                          <th>{panel.colLabel}</th>
                          <th>เบิกรวม (หน่วยหลัก)</th>
                          <th>ต้นทุนรวม (บาท)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeRows.length === 0 ? (
                          <tr>
                            <td colSpan={3} className="muted" style={{ textAlign: 'center', padding: 14 }}>
                              ยังไม่มีรายการเบิกใช้งาน
                            </td>
                          </tr>
                        ) : (
                          <>
                            {activeRows.map((r) => (
                              <tr key={r.groupKey}>
                                <td>
                                  <b>{r.label}</b>
                                </td>
                                <td>{formatQty(r.used)}</td>
                                <td>
                                  <b>฿{fmtMoney2(r.amount)}</b>
                                </td>
                              </tr>
                            ))}
                            <tr style={{ fontWeight: 700, background: '#f8fafc' }}>
                              <td>รวมทั้งหมด</td>
                              <td>{formatQty(tot.used)}</td>
                              <td>฿{fmtMoney2(tot.amount)}</td>
                            </tr>
                          </>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="card" style={{ marginTop: 14 }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
              <h3 style={{ margin: 0 }}>📋 รายการเบิกล่าสุด</h3>
              <button
                type="button"
                className="hist-clear-btn"
                onClick={() => onNavigateView('history')}
              >
                ดูประวัติทั้งหมด ({fmtInt(requisitions.length)}) ›
              </button>
            </div>
            <div className="scroll">
              <table className="hist-table">
                <thead>
                  <tr>
                    <th>เลขใบเบิก</th>
                    <th>วัน-เวลา</th>
                    <th>คลัง</th>
                    <th>ผู้ที่เบิก / รถ</th>
                    <th>รายการ &amp; หน่วยที่เบิก</th>
                    <th>ต้นทุน (บาท)</th>
                    <th>สถานะ</th>
                  </tr>
                </thead>
                <tbody>
                  {requisitions.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="muted" style={{ textAlign: 'center', padding: 16 }}>
                        ยังไม่มีประวัติการเบิกวัสดุสิ้นเปลือง
                      </td>
                    </tr>
                  ) : (
                    requisitions.slice(0, 5).map((r) => (
                      <tr key={r.id}>
                        <td>
                          <button
                            type="button"
                            className="hist-clear-btn"
                            style={{ fontWeight: 700, padding: '2px 8px' }}
                            onClick={() => {
                              setViewReq(r);
                              setCancelling(false);
                              setCancelReason('');
                            }}
                          >
                            {r.id}
                          </button>
                        </td>
                        <td style={{ whiteSpace: 'nowrap' }}>{formatThaiTime(r.createdAt)}</td>
                        <td>{r.warehouseName}</td>
                        <td>
                          <b>{r.actorName}</b>
                          {r.vehicleLabel ? <div className="muted" style={{ fontSize: 12 }}>🚚 {r.vehicleLabel}</div> : null}
                        </td>
                        <td>
                          {r.items.map((it) => (
                            <div key={it.id} style={{ fontSize: 13 }}>
                              {it.consumableName} × <b>{formatQty(it.qty)}</b> {it.unit}
                            </div>
                          ))}
                        </td>
                        <td>
                          <b>฿{fmtMoney2(r.totalAmount)}</b>
                        </td>
                        <td>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '2px 8px',
                              borderRadius: 999,
                              fontSize: 12,
                              fontWeight: 700,
                              background: r.status === 'cancelled' ? '#fee2e2' : '#dcfce7',
                              color: r.status === 'cancelled' ? '#b91c1c' : '#15803d',
                            }}
                          >
                            {r.status === 'cancelled' ? 'ยกเลิก' : 'เบิกสำเร็จ'}
                          </span>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

      {view === 'reports' && (
        <div className="card">
          <h3>สรุปยอดคงเหลือและมูลค่า</h3>
          <div className="hist-date-group" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {!branchWh && (
              <label className="hist-date-label">
                <span>คลัง</span>
                <select
                  aria-label="คลังในรายงาน"
                  value={filterWh}
                  onChange={(e) => setFilterWh(e.target.value)}
                  style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
                >
                  <option value="all">ทุกคลัง</option>
                  {whList.map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label className="hist-date-label">
              <span>ผู้เบิก</span>
              <select
                aria-label="ผู้เบิกในรายงาน"
                value={filterActor}
                onChange={(e) => setFilterActor(e.target.value)}
                style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
              >
                <option value="all">ทุกคน</option>
                {actorOptions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="hist-date-label">
              <span>รายการ</span>
              <select
                aria-label="วัสดุในรายงาน"
                value={filterItem}
                onChange={(e) => setFilterItem(e.target.value)}
                style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
              >
                <option value="all">วัสดุทุกรายการ</option>
                {consumables.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} ({c.code})
                  </option>
                ))}
              </select>
            </label>
            <label className="hist-date-label">
              <span>จากวันที่</span>
              <input type="date" aria-label="รายงานตั้งแต่วันที่" value={dfrom} onChange={(e) => setDfrom(e.target.value)} />
            </label>
            <label className="hist-date-label">
              <span>ถึงวันที่</span>
              <input type="date" aria-label="รายงานถึงวันที่" value={dto} onChange={(e) => setDto(e.target.value)} />
            </label>
            {(filterWh !== (branchWh || 'all') ||
              filterItem !== 'all' ||
              filterActor !== 'all' ||
              dfrom ||
              dto) && (
              <button
                type="button"
                className="hist-clear-btn"
                onClick={() => {
                  setFilterWh(branchWh || 'all');
                  setFilterItem('all');
                  setFilterActor('all');
                  setDfrom('');
                  setDto('');
                }}
              >
                ล้างตัวกรอง
              </button>
            )}
          </div>
          <div className="scroll">
            <table className="hist-table">
              <thead>
                <tr>
                  <th>คลัง</th>
                  <th>รายการวัสดุ</th>
                  <th>หน่วย</th>
                  <th>ยอดคงเหลือ</th>
                  <th>มูลค่าสต็อก</th>
                  <th>สถานะ</th>
                </tr>
              </thead>
              <tbody>
                {reportStockList.map(({ key, warehouseName, item, qty, statusText }) => (
                  <tr key={key}>
                    <td>{warehouseName}</td>
                    <td>{item.name}</td>
                    <td>{item.unit}</td>
                    <td>{formatQty(qty)}</td>
                    <td>฿{fmtMoney2(roundConsumableMoney(qty * item.unitPrice))}</td>
                    <td>{statusText}</td>
                  </tr>
                ))}
              </tbody>
              {reportStockList.length > 0 && (
                <tfoot>
                  <tr style={{ fontWeight: 800, background: '#f8fafc' }}>
                    <td colSpan={3}>รวมทั้งหมด</td>
                    <td>{formatQty(reportTotalQty)}</td>
                    <td>฿{fmtMoney2(reportTotalValue)}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {view === 'reports' && (
        <div className="card">
          <div className="row sp" style={{ flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>สรุปการเบิกใช้และมูลค่า</h3>
            <div className="row" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className="muted" style={{ fontSize: 13, fontWeight: 700 }}>
                รายการเลือกดู:
              </span>
              <div
                className="export-theme-seg"
                role="group"
                aria-label="มุมมองรายงาน"
                style={{ flexWrap: 'wrap' }}
              >
                {REPORT_VIEW_OPTIONS.map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    aria-pressed={reportGroupBy === opt.key}
                    className={`export-theme-btn${reportGroupBy === opt.key ? ' active' : ''}`}
                    onClick={() => setReportGroupBy(opt.key)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <div className="scroll">
            <table className="hist-table">
              <thead>
                <tr>
                  <th>{usageColLabel}</th>
                  <th>จำนวนเบิกรวม</th>
                  <th>มูลค่า</th>
                  <th>ยอดรับเข้า</th>
                  <th>ยอดปรับ</th>
                </tr>
              </thead>
              <tbody>
                {usageLoaded &&
                  usageRows.map((row) => (
                    <tr key={row.groupKey ?? row.label}>
                      <td>{row.label}</td>
                      <td>{formatQty(row.used)}</td>
                      <td>฿{fmtMoney2(row.amount)}</td>
                      <td>{formatQty(row.received)}</td>
                      <td>{formatQty(row.adjusted)}</td>
                    </tr>
                  ))}
                {usageLoaded && usageRows.length === 0 && (
                  <tr>
                    <td colSpan={5} className="muted" style={{ textAlign: 'center', padding: 14 }}>
                      ไม่พบข้อมูลการเบิกใช้ตามตัวกรองที่เลือก
                    </td>
                  </tr>
                )}
              </tbody>
              {usageLoaded && usageRows.length > 0 && (
                <tfoot>
                  <tr style={{ fontWeight: 800, background: '#f8fafc' }}>
                    <td>รวมทั้งหมด</td>
                    <td>{formatQty(usageTotalUsed)}</td>
                    <td>฿{fmtMoney2(usageTotalAmount)}</td>
                    <td>{formatQty(usageTotalReceived)}</td>
                    <td>{formatQty(usageTotalAdjusted)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      )}

      {view === 'missing' && (
        <div className="card">
          <h3>รายการวัสดุหาย</h3>
          {firstManageableWhId && (
            <button
              className="dash-pill-btn primary"
              onClick={() => openWhStockModal(firstManageableWhId, 'missing')}
            >
              บันทึกวัสดุหาย
            </button>
          )}
          <ul>
            {stockLogs
              .filter((l) => l.warehouseAction === 'missing')
              .map((l) => (
                <li key={l.id} className="row sp" style={{ gap: 8, padding: '6px 0', borderBottom: '1px solid var(--line)' }}>
                  <span>
                    {formatThaiTime(l.createdAt)} · <b>{l.consumableName}</b> · {formatQty(l.qtyDelta)} · {l.actorName} ·{' '}
                    {l.note}
                  </span>
                  {isAdmin && (
                    <button
                      type="button"
                      className="hist-clear-btn"
                      style={{ color: '#b91c1c', borderColor: '#fecaca', background: '#fff5f5' }}
                      disabled={busy}
                      onClick={() => {
                        setAdminDelReason('');
                        setAdminDelModal({ kind: 'stockLog', log: l });
                      }}
                    >
                      🗑️ ลบ
                    </button>
                  )}
                </li>
              ))}
          </ul>
          {renderPager('stock')}
        </div>
      )}

      {view === 'history' && (
        <>
          <div className="hist-filter-bar" style={{ gap: 8, marginBottom: 12 }}>
            <input
              aria-label="ค้นหาวัสดุในประวัติ"
              placeholder="ค้นหาวัสดุในประวัติ"
              value={histSearch}
              onChange={(e) => setHistSearch(e.target.value)}
            />
            {isMgrOrAdmin && (
              <select
                aria-label="ประเภทประวัติ"
                value={histKind}
                onChange={(e) => setHistKind(e.target.value)}
              >
                <option value="all">ทุกประเภท</option>
                <option value="requisition">เบิกใช้</option>
                <option value="in">รับเข้า</option>
                <option value="adjust">ปรับยอด</option>
                <option value="missing">วัสดุหาย</option>
              </select>
            )}
          </div>

          <div className="hist-filter-bar" style={{ marginBottom: 12 }}>
            <div className="hist-date-group" style={{ flexWrap: 'wrap', gap: 8 }}>
              {!isBranchManager && (
                <label className="hist-date-label">
                  <span>คลัง</span>
                  <select
                    value={filterWh}
                    onChange={(e) => setFilterWh(e.target.value)}
                    style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
                  >
                    <option value="all">ทุกคลัง</option>
                    {whList.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label className="hist-date-label">
                <span>ผู้เบิก</span>
                <select
                  value={filterActor}
                  onChange={(e) => setFilterActor(e.target.value)}
                  style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
                >
                  <option value="all">ทุกคน</option>
                  {actorOptions.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="hist-date-label">
                <span>วัสดุ</span>
                <select
                  value={filterItem}
                  onChange={(e) => setFilterItem(e.target.value)}
                  style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
                >
                  <option value="all">ทุกรายการ</option>
                  {consumables.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              </label>
              <label className="hist-date-label">
                <span>สถานะ</span>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  style={{ minHeight: 36, fontSize: 14, padding: '4px 10px' }}
                >
                  <option value="all">ทั้งหมด</option>
                  <option value="completed">เบิกสำเร็จ</option>
                  <option value="cancelled">ยกเลิกแล้ว</option>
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
              {(filterWh !== (branchWh || 'all') ||
                filterItem !== 'all' ||
                filterStatus !== 'all' ||
                filterActor !== 'all' ||
                dfrom ||
                dto) && (
                <button
                  type="button"
                  className="hist-clear-btn"
                  onClick={() => {
                    setFilterWh(branchWh || 'all');
                    setFilterItem('all');
                    setFilterStatus('all');
                    setFilterActor('all');
                    setDfrom('');
                    setDto('');
                  }}
                >
                  ล้างตัวกรอง
                </button>
              )}
            </div>
          </div>

          {(histKind === 'all' || histKind === 'requisition') && (
            <div className="card hist-table-card">
              <div className="hist-info-strip">
                <span className="hist-info-badge" aria-hidden="true">
                  i
                </span>
                <span>
                  ประวัติการเบิกวัสดุสิ้นเปลือง ({requisitions.length} ใบเบิก
                  {requisitions.some((r) => r.status === 'cancelled')
                    ? ` · สำเร็จ ${requisitions.filter((r) => r.status === 'completed').length} / ยกเลิก ${requisitions.filter((r) => r.status === 'cancelled').length}`
                    : ''}
                  ) · แตะแถวเพื่อดูรายละเอียดหรือยกเลิกใบเบิก
                </span>
              </div>

              {loading ? (
                <div className="muted" style={{ textAlign: 'center', padding: 28 }}>
                  กำลังโหลดข้อมูล...
                </div>
              ) : requisitions.length === 0 ? (
                <div className="empty-modern-box">
                  <div style={{ fontSize: 48, marginBottom: 8 }}>📦</div>
                  <div className="empty-modern-title">ยังไม่มีประวัติการเบิกวัสดุสิ้นเปลือง</div>
                  <div className="muted">
                    {activeItems.length === 0
                      ? 'กรุณาเพิ่มรายการวัสดุผ่านปุ่ม "＋ เพิ่มวัสดุ & ราคา" ก่อน เพื่อเปิดให้พนักงานเบิกใช้งาน'
                      : 'เมื่อพนักงานขนส่งหรือคลังทำรายการเบิกวัสดุสิ้นเปลือง รายการและมูลค่าจะแสดงที่นี่ทันที'}
                  </div>
                </div>
              ) : (
                <div className="scroll hist-table-wrap">
                  <table className="hist-table">
                    <thead>
                      <tr>
                        <th>เลขใบเบิก</th>
                        <th>วัน-เวลา</th>
                        <th>ประเภท</th>
                        <th>คลัง</th>
                        <th>ผู้ที่เบิก</th>
                        <th>รายการวัสดุ</th>
                        <th>จำนวน</th>
                        <th>หน่วย</th>
                        <th>ราคาต่อหน่วย</th>
                        <th>หมายเหตุ</th>
                        <th style={{ textAlign: 'right' }}>มูลค่ารวม</th>
                        <th>สถานะ</th>
                        <th style={{ textAlign: 'center' }}>🖼️ รูป</th>
                      </tr>
                    </thead>
                    <tbody>
                      {requisitions.map((r) => (
                        <tr
                          key={r.id}
                          style={{ cursor: 'pointer', opacity: r.status === 'cancelled' ? 0.65 : 1 }}
                          onClick={() => {
                            setViewReq(r);
                            setCancelling(false);
                            setCancelReason('');
                          }}
                        >
                          <td
                            style={{
                              borderLeft: `5px solid ${r.status === 'cancelled' ? '#94a3b8' : '#f59e0b'}`,
                              fontWeight: 800,
                              color: '#9a3412',
                            }}
                          >
                            {r.id}
                          </td>
                          <td style={{ whiteSpace: 'nowrap' }}>{formatThaiTime(r.createdAt)}</td>
                          <td>เบิกใช้</td>
                          <td>
                            <div style={{ fontWeight: 700 }}>{r.warehouseName}</div>
                          </td>
                          <td>{r.actorName}</td>
                          <td>
                            {r.items.map((it) => (
                              <div key={it.id}>{it.consumableName}</div>
                            ))}
                          </td>
                          <td>
                            {r.items.map((it) => (
                              <div key={it.id}>{formatQty(it.qty)}</div>
                            ))}
                          </td>
                          <td>
                            {r.items.map((it) => (
                              <div key={it.id}>{it.unit}</div>
                            ))}
                          </td>
                          <td>
                            {r.items.map((it) => (
                              <div key={it.id}>฿{formatMoney(it.unitPrice)}</div>
                            ))}
                          </td>
                          <td>{r.note || '—'}</td>
                          <td
                            style={{
                              textAlign: 'right',
                              fontWeight: 800,
                              color: '#b45309',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            ฿{fmtMoney2(r.totalAmount)}
                          </td>
                          <td>
                            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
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
                              {isAdmin && (
                                <button
                                  type="button"
                                  className="hist-clear-btn"
                                  style={{ color: '#b91c1c', borderColor: '#fecaca', background: '#fff5f5' }}
                                  disabled={busy}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setAdminDelReason('');
                                    setAdminDelModal({ kind: 'requisition', req: r });
                                  }}
                                >
                                  🗑️ ลบ
                                </button>
                              )}
                            </div>
                          </td>
                          <td style={{ textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                            {r.photos && r.photos.length > 0 ? (
                              <div className="photos compact-photos" style={{ justifyContent: 'center' }}>
                                {r.photos.map((p) => (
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
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {renderPager('requisitions')}
            </div>
          )}
        </>
      )}

      {view === 'history' && isMgrOrAdmin && histKind !== 'requisition' && (
        <div className="card">
          <h3>รับเข้า ปรับยอด และวัสดุหาย</h3>
          <div className="scroll">
            <table className="hist-table">
              <thead>
                <tr>
                  <th>วัน-เวลา</th>
                  <th>ประเภท</th>
                  <th>คลัง</th>
                  <th>วัสดุ</th>
                  <th>จำนวน</th>
                  <th>หน่วย</th>
                  <th>ราคา/หน่วย</th>
                  <th>มูลค่า</th>
                  <th>ผู้ทำรายการ</th>
                  <th>หมายเหตุ</th>
                  {isAdmin && <th style={{ textAlign: 'center' }}>จัดการ</th>}
                </tr>
              </thead>
              <tbody>
                {stockLogs.map((l) => (
                  <tr key={l.id}>
                    <td>{formatThaiTime(l.createdAt)}</td>
                    <td>{NON_REQ_ACTION_LABELS[l.warehouseAction || l.kind] ?? 'ยกเลิกเบิก'}</td>
                    <td>{whList.find((w) => w.id === l.warehouseId)?.name ?? 'ไม่ระบุคลัง'}</td>
                    <td>{l.consumableName}</td>
                    <td>{formatQty(l.qtyDelta)}</td>
                    <td>{consumables.find((c) => c.id === l.consumableId)?.unit ?? '—'}</td>
                    <td>฿{fmtMoney2(l.unitPrice)}</td>
                    <td>฿{fmtMoney2(roundConsumableMoney(l.qtyDelta * l.unitPrice))}</td>
                    <td>{l.actorName}</td>
                    <td>{l.note}</td>
                    {isAdmin && (
                      <td style={{ textAlign: 'center' }}>
                        {(l.kind === 'in' || l.kind === 'adjust') && (
                          <button
                            type="button"
                            className="hist-clear-btn"
                            style={{ color: '#b91c1c', borderColor: '#fecaca', background: '#fff5f5' }}
                            disabled={busy}
                            onClick={() => {
                              setAdminDelReason('');
                              setAdminDelModal({ kind: 'stockLog', log: l });
                            }}
                          >
                            🗑️ ลบ
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {renderPager('stock')}
        </div>
      )}

      {view === 'items' && canManageItems && firstManageableWhId && activeItems.some((c) => unallocatedOf(c) > 0) && (
        <div className="card">
          <h3>ยอดเดิมรอจัดเข้าคลัง</h3>
          {activeItems
            .filter((c) => unallocatedOf(c) > 0)
            .map((c) => (
              <p key={c.id}>
                {c.name} · {formatQty(unallocatedOf(c))} {c.unit}{' '}
                <button
                  className="dash-pill-btn soft"
                  onClick={() => openWhStockModal(firstManageableWhId, 'allocate', c.id)}
                >
                  จัดเข้าคลัง
                </button>
              </p>
            ))}
        </div>
      )}

      {stockModal && (
        <Modal title={WAREHOUSE_ACTION_LABELS[stockModal.action]} onClose={() => { if (!busy) setStockModal(null); }}>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void submitWhStockModal();
            }}
          >
            <label>
              คลัง
              <select
                value={stockModal.warehouseId}
                onChange={(e) => setStockModal({ ...stockModal, warehouseId: e.target.value })}
              >
                {whList
                  .filter((w) => canManageWhStock(w.id))
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              วัสดุ
              <select value={stockItemId} onChange={(e) => setStockItemId(e.target.value)}>
                {activeItems.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <p>ยอดคลังปัจจุบัน {formatQty(findWhStock(stockModal.warehouseId, stockItemId)?.qty ?? 0)}</p>
            <label>
              {stockModal.action === 'adjust' ? 'ยอดใหม่' : 'จำนวน'}
              <input
                type="number"
                required
                min="0"
                step="0.0001"
                value={stockQtyStr}
                onChange={(e) => setStockQtyStr(e.target.value)}
              />
            </label>
            <label>
              หมายเหตุ
              <input
                required={stockModal.action === 'missing'}
                value={stockNote}
                onChange={(e) => setStockNote(e.target.value)}
              />
            </label>
            <button className="dash-pill-btn primary" disabled={busy || !stockItemId}>
              บันทึก
            </button>
          </form>
        </Modal>
      )}

      {view === 'items' && (
        <>
          {(filterWh !== (branchWh || 'all') || dfrom || dto) && (
            <div
              className="card row sp"
              style={{
                marginBottom: 10,
                padding: '8px 14px',
                background: '#eff6ff',
                borderColor: '#bfdbfe',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ fontSize: 13.5, fontWeight: 700, color: '#1e40af' }}>
                🔎 ยอด "เบิกสะสม" กำลังกรองตาม:
                {filterWh !== (branchWh || 'all')
                  ? ` คลัง ${whList.find((w) => w.id === filterWh)?.name || filterWh}`
                  : ''}
                {dfrom || dto ? ` ช่วงวันที่ ${dfrom || '...'} ถึง ${dto || '...'}` : ''}
              </span>
              <button
                type="button"
                className="hist-clear-btn"
                onClick={() => {
                  setFilterWh(branchWh || 'all');
                  setDfrom('');
                  setDto('');
                }}
              >
                ล้างตัวกรอง
              </button>
            </div>
          )}

          <div className="hist-filter-bar" style={{ marginBottom: 12 }}>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap', flex: 1 }}>
              <input
                value={itemSearch}
                onChange={(e) => setItemSearch(e.target.value)}
                placeholder="🔍 ค้นหาชื่อวัสดุ / รหัส / หน่วยนับ..."
                style={{ minWidth: 240, flex: '1 1 260px', borderRadius: 99, padding: '8px 16px' }}
              />
              <label
                className="row"
                style={{ gap: 6, cursor: 'pointer', fontSize: 14, fontWeight: 700, color: '#334155' }}
              >
                <input
                  type="checkbox"
                  checked={showInactive}
                  onChange={(e) => setShowInactive(e.target.checked)}
                  style={{ width: 18, height: 18 }}
                />
                <span>แสดงรายการที่ปิดใช้งาน</span>
              </label>
            </div>
          </div>

          <div className="card hist-table-card">
            {loading ? (
              <div className="muted" style={{ textAlign: 'center', padding: 28 }}>
                กำลังโหลดรายการวัสดุ...
              </div>
            ) : filteredItems.length === 0 ? (
              <div className="empty-modern-box">
                <div style={{ fontSize: 48, marginBottom: 8 }}>🏷️</div>
                <div className="empty-modern-title">ยังไม่มีรายการวัสดุสิ้นเปลือง</div>
                <div className="muted" style={{ marginBottom: 14 }}>
                  {canManageItems
                    ? 'เพิ่มรายการวัสดุสิ้นเปลืองพร้อมหน่วยนับ ราคาต่อหน่วย และสต๊อกตั้งต้นได้ทันที'
                    : 'ยังไม่มีรายการวัสดุสิ้นเปลืองที่กำหนดไว้ในระบบ (เพิ่ม/แก้ไขรายการโดยผู้จัดการส่วนกลางหรือแอดมิน)'}
                </div>
                {canManageItems && (
                  <button type="button" className="btn green sm" onClick={openNewItem}>
                    ＋ เพิ่มวัสดุสิ้นเปลืองรายการแรก
                  </button>
                )}
              </div>
            ) : (
              <div className="scroll hist-table-wrap">
                <table className="hist-table">
                  <thead>
                    <tr>
                      <th>รายการวัสดุสิ้นเปลือง</th>
                      <th style={{ textAlign: 'right' }}>ราคา/หน่วย</th>
                      <th>หน่วย</th>
                      <th style={{ textAlign: 'center' }}>จำนวนชิ้น</th>
                      <th style={{ textAlign: 'right' }}>ต้นทุนเฉลี่ย/ชิ้น</th>
                      <th style={{ textAlign: 'center' }}>{isBranchManager ? 'สต๊อกในคลังนี้' : 'สต๊อกคงเหลือ'}</th>
                      <th style={{ textAlign: 'right' }}>เบิกสะสม (บาท)</th>
                      <th>สถานะ</th>
                      {canManageItems && <th>จัดการ</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {filteredItems.map((c) => {
                      const isOut = c.isActive && c.minStock > 0 && c.stockQty <= 0;
                      const isLow = c.isActive && c.stockQty > 0 && c.minStock > 0 && c.stockQty <= c.minStock;
                      return (
                        <tr key={c.id} style={{ opacity: c.isActive ? 1 : 0.6 }}>
                          <td>
                            <div style={{ fontWeight: 800, color: '#0f172a' }}>
                              {c.name}{' '}
                              <code style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>
                                {c.code}
                              </code>
                            </div>
                            <div className="row" style={{ gap: 6, marginTop: 2, flexWrap: 'wrap' }}>
                              {c.isActive && c.unitPrice === 0 && (
                                <span
                                  className="st"
                                  style={{ background: '#fef3c7', color: '#92400e', fontSize: 11.5 }}
                                >
                                  ⚠️ ยังไม่ตั้งราคา (฿0)
                                </span>
                              )}
                              {isOut && (
                                <span
                                  className="st"
                                  style={{ background: '#fee2e2', color: '#991b1b', fontSize: 11.5 }}
                                >
                                  🔴 หมดสต๊อก (ขั้นต่ำ {fmtInt(c.minStock)})
                                </span>
                              )}
                              {isLow && (
                                <span
                                  className="st"
                                  style={{ background: '#fee2e2', color: '#b91c1c', fontSize: 11.5 }}
                                >
                                  ⚠️ สต๊อกต่ำ (ขั้นต่ำ {fmtInt(c.minStock)})
                                </span>
                              )}
                              {c.enforceStock && (
                                <span
                                  className="st"
                                  style={{ background: '#e0f2fe', color: '#0369a1', fontSize: 11.5 }}
                                >
                                  🔒 ห้ามเบิกเกินสต๊อก
                                </span>
                              )}
                              {c.note && (
                                <span className="muted" style={{ fontSize: 12 }}>
                                  {c.note}
                                </span>
                              )}
                            </div>
                          </td>
                          <td
                            style={{
                              textAlign: 'right',
                              fontWeight: 800,
                              color: '#1e3a8a',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            ฿{fmtMoney2(c.unitPrice)}
                          </td>
                          <td>{c.unit}</td>
                          <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <b>{fmtInt(c.piecesPerUnit || 1)}</b>{' '}
                            <span className="muted" style={{ fontSize: 12 }}>
                              {c.pieceUnit || 'ชิ้น'}
                            </span>
                          </td>
                          <td
                            style={{
                              textAlign: 'right',
                              fontWeight: 800,
                              color: '#0f766e',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            ฿{formatMoney(c.avgCostPerPiece ?? c.unitPrice)}
                            <span className="muted" style={{ fontSize: 11.5 }}>
                              /{c.pieceUnit || 'ชิ้น'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <div
                              style={{
                                fontWeight: 800,
                                fontSize: 17,
                                color: isLow || isOut ? '#dc2626' : '#0f172a',
                              }}
                            >
                              {formatQty(c.stockQty)}{' '}
                              <span style={{ fontSize: 12, fontWeight: 600 }}>{c.unit}</span>
                            </div>
                            <div className="muted" style={{ fontSize: 11.5 }}>
                              {c.piecesPerUnit > 1
                                ? `(${fmtInt(Math.round(c.stockQty * c.piecesPerUnit))} ${c.pieceUnit}) · `
                                : ''}
                              ฿{fmtMoney2(roundConsumableMoney(c.stockQty * c.unitPrice))}
                            </div>
                          </td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                            <div style={{ fontWeight: 800, color: '#b45309' }}>
                              ฿{fmtMoney2(c.totalUsedAmount ?? 0)}
                            </div>
                            <div className="muted" style={{ fontSize: 11.5 }}>
                              {formatQty(c.totalUsedQty ?? 0)} {c.unit}
                            </div>
                          </td>
                          <td>
                            <span
                              className="st"
                              style={{
                                background: c.isActive ? '#dcfce7' : '#f1f5f9',
                                color: c.isActive ? '#15803d' : '#64748b',
                              }}
                            >
                              {c.isActive ? 'ใช้งาน' : 'ปิดใช้งาน'}
                            </span>
                          </td>
                          {canManageItems && (
                            <td>
                              <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className="hist-clear-btn"
                                  style={{ color: '#15803d', borderColor: '#bbf7d0', background: '#f0fdf4' }}
                                  disabled={busy || !firstManageableWhId || !c.isActive}
                                  onClick={() => openWhStockModal(firstManageableWhId, 'in', c.id)}
                                >
                                  📥 รับเข้า/สต๊อก
                                </button>
                                <button
                                  type="button"
                                  className="hist-clear-btn"
                                  disabled={busy}
                                  onClick={() => openEditItem(c)}
                                >
                                  ✏️ แก้ไข
                                </button>
                                <button
                                  type="button"
                                  className="hist-clear-btn"
                                  disabled={busy}
                                  onClick={() => void toggleItemActive(c)}
                                >
                                  {c.isActive ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                                </button>
                                {!c.hasHistory &&
                                (c.totalUsedQty ?? 0) === 0 &&
                                c.stockQty === 0 &&
                                !warehouseStocks.some((s) => s.consumableId === c.id && s.qty > 0) ? (
                                  <button
                                    type="button"
                                    className="hist-clear-btn"
                                    style={{ color: '#b91c1c', borderColor: '#fecaca', background: '#fff5f5' }}
                                    disabled={busy}
                                    onClick={() => void deleteItem(c)}
                                  >
                                    ลบ
                                  </button>
                                ) : (
                                  isAdmin &&
                                  c.stockQty === 0 &&
                                  !warehouseStocks.some((s) => s.consumableId === c.id && s.qty > 0) && (
                                    <button
                                      type="button"
                                      className="hist-clear-btn"
                                      style={{ color: '#991b1b', borderColor: '#fca5a5', background: '#fef2f2' }}
                                      disabled={busy}
                                      onClick={() => {
                                        setAdminDelReason('');
                                        setAdminDelModal({ kind: 'item', item: c });
                                      }}
                                    >
                                      🗑️ ลบถาวร
                                    </button>
                                  )
                                )}
                              </div>
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {stockLogs.length > 0 && (
            <div className="card hist-table-card" style={{ marginTop: 14 }}>
              <div className="hist-info-strip">
                <span className="hist-info-badge" aria-hidden="true">
                  📋
                </span>
                <span>ประวัติการเคลื่อนไหวสต๊อกวัสดุสิ้นเปลืองทั้งหมด ({stockLogs.length} รายการ)</span>
              </div>
              <div className="scroll hist-table-wrap">
                <table className="hist-table">
                  <thead>
                    <tr>
                      <th>วัน-เวลา</th>
                      <th>คลัง</th>
                      <th>รายการวัสดุ</th>
                      <th>ประเภทรายการ</th>
                      <th style={{ textAlign: 'center' }}>ก่อน → หลัง</th>
                      <th style={{ textAlign: 'right' }}>ราคา/หน่วย</th>
                      <th>ผู้ดำเนินการ</th>
                      <th>หมายเหตุ</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stockLogs.map((l) => {
                      const actionKey = l.warehouseAction || l.kind;
                      const badge =
                        actionKey === 'missing'
                          ? { label: 'วัสดุหาย', bg: '#fee2e2', fg: '#b91c1c' }
                          : actionKey === 'allocate'
                            ? { label: 'จัดยอดเดิมเข้าคลัง', bg: '#e0e7ff', fg: '#4338ca' }
                            : LOG_KIND_BADGE[l.kind];
                      const logWhName = l.warehouseId
                        ? whList.find((w) => w.id === l.warehouseId)?.name ?? 'ไม่ระบุคลัง'
                        : 'สต๊อกรวม/กลาง';
                      return (
                        <tr key={l.id}>
                          <td style={{ whiteSpace: 'nowrap' }}>{formatThaiTime(l.createdAt)}</td>
                          <td>{logWhName}</td>
                          <td style={{ fontWeight: 700 }}>{l.consumableName}</td>
                          <td>
                            <span className="st" style={{ background: badge.bg, color: badge.fg }}>
                              {badge.label}
                            </span>
                          </td>
                          <td style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                            {formatQty(l.qtyBefore)} → <b>{formatQty(l.qtyAfter)}</b>{' '}
                            <span
                              style={{
                                color: l.qtyDelta >= 0 ? '#15803d' : '#dc2626',
                                fontWeight: 800,
                              }}
                            >
                              (
                              {l.qtyDelta >= 0
                                ? `+${formatQty(l.qtyDelta)}`
                                : `-${formatQty(Math.abs(l.qtyDelta))}`}
                              )
                            </span>
                          </td>
                          <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>฿{fmtMoney2(l.unitPrice)}</td>
                          <td>{l.actorName}</td>
                          <td>{l.note || '-'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {itemModal && (
        <Modal
          title={
            itemModal === 'new'
              ? '＋ เพิ่มวัสดุสิ้นเปลืองและราคา'
              : `✏️ แก้ไขวัสดุสิ้นเปลือง (${itemModal.code})`
          }
          color="linear-gradient(135deg, #f59e0b, #ea580c)"
          maxWidth="580px"
          onClose={() => !busy && setItemModal(null)}
        >
          <div className="form" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <div style={{ gridColumn: '1 / -1' }}>
              <label>ชื่อวัสดุสิ้นเปลือง *</label>
              <input
                value={itemName}
                onChange={(e) => setItemName(e.target.value)}
                placeholder="เช่น ถุงพลาสติกใส่เนื้อ / เทปกาว / เชือกฟาง / กล่องโฟม"
              />
            </div>
            <div>
              <label>รหัสย่อ (ไม่บังคับ)</label>
              <input
                value={itemCode}
                onChange={(e) => setItemCode(e.target.value.toUpperCase())}
                placeholder="เช่น BAG01 / TAPE"
              />
            </div>
            <div>
              <label>หน่วยหลัก *</label>
              <input
                value={itemUnit}
                onChange={(e) => setItemUnit(e.target.value)}
                placeholder="เช่น แพ็ค, ม้วน, กล่อง, กก."
              />
            </div>
            <div>
              <label>ราคาต่อหน่วย (บาท) *</label>
              <input
                type="text"
                inputMode="decimal"
                value={itemPrice}
                onKeyDown={blockNonDecimalKey}
                onChange={(e) => setItemPrice(sanitizeDecimalDraft(e.target.value))}
                placeholder="เช่น 840"
              />
            </div>
            <div>
              <label>จำนวนชิ้นต่อหน่วย</label>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={itemPpu}
                onKeyDown={blockNonDigitKey}
                onChange={(e) => setItemPpu(sanitizeIntDraft(e.target.value, 1))}
                placeholder="เช่น 100 (1 แพ็ค = 100 ชิ้น)"
              />
            </div>
            <div>
              <label>ชื่อหน่วยย่อย (สำหรับแบ่งเบิก)</label>
              <input
                value={itemPieceUnit}
                onChange={(e) => setItemPieceUnit(e.target.value)}
                placeholder="เช่น ชิ้น, ใบ, เส้น"
              />
            </div>
            <div
              style={{
                gridColumn: '1 / -1',
                background: '#f0fdfa',
                border: '1.5px solid #99f6e4',
                borderRadius: 12,
                padding: '8px 12px',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 6,
              }}
            >
              <span style={{ fontWeight: 700, color: '#0f766e', fontSize: 14 }}>
                🧮 ต้นทุนเฉลี่ยต่อ{itemPieceUnit.trim() || 'ชิ้น'} (คำนวณอัตโนมัติ):
              </span>
              <b style={{ fontSize: 18, color: '#0f766e' }}>
                ฿{formatMoney((Number(itemPrice || 0) || 0) / Math.max(1, Math.floor(Number(itemPpu || 1) || 1)))}{' '}
                / {itemPieceUnit.trim() || 'ชิ้น'}
              </b>
            </div>
            {itemModal === 'new' ? (
              <div>
                <label>สต๊อกตั้งต้นรอจัดเข้าคลัง</label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={itemInitStock}
                  onKeyDown={blockNonDecimalKey}
                  onChange={(e) => setItemInitStock(sanitizePositiveDecimalDraft(e.target.value))}
                  placeholder="0"
                />
              </div>
            ) : (
              <div>
                <label>สต๊อกคงเหลือปัจจุบัน</label>
                <input
                  value={`${formatQty(itemModal.stockQty)} ${itemModal.unit} (ปรับได้ผ่านปุ่ม รับเข้า/สต๊อก)`}
                  disabled
                  readOnly
                />
              </div>
            )}
            <div>
              <label>จุดแจ้งเตือนสต๊อกต่ำ</label>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                value={itemMinStock}
                onKeyDown={blockNonDigitKey}
                onChange={(e) => setItemMinStock(sanitizeIntDraft(e.target.value, 0))}
                placeholder="0 = ไม่แจ้งเตือน"
              />
            </div>
            <div style={{ gridColumn: '1 / -1' }}>
              <label>หมายเหตุ / รายละเอียดเพิ่มเติม</label>
              <input
                value={itemNote}
                onChange={(e) => setItemNote(e.target.value)}
                placeholder="เช่น ขนาด 12x18 นิ้ว แพ็คละ 100 ใบ"
              />
            </div>
          </div>
          <div className="row" style={{ marginTop: 16, gap: 8, justifyContent: 'flex-end' }}>
            <button type="button" className="btn sec sm" disabled={busy} onClick={() => setItemModal(null)}>
              ยกเลิก
            </button>
            <button type="button" className="btn green sm" disabled={busy} onClick={() => void saveItem()}>
              {busy ? 'กำลังบันทึก...' : '💾 บันทึกข้อมูล'}
            </button>
          </div>
        </Modal>
      )}

      {withdrawOpen && (
        <Modal
          title="📦 บันทึกเบิกวัสดุสิ้นเปลือง"
          color="linear-gradient(135deg, #f59e0b, #ea580c)"
          maxWidth="640px"
          closeOnBackdrop={false}
          onClose={() => {
            if (!busy) {
              withdrawIdemRef.current = null;
              setWithdrawOpen(false);
            }
          }}
        >
          <ConsumableWithdrawPanel
            warehouses={whList as WarehouseDto[]}
            initialWarehouseId={withdrawInitWh || branchWh || user.warehouseId || whList[0]?.id || ''}
            lockWarehouse={isBranchManager}
            vehicles={[]}
            consumables={consumables}
            warehouseStocks={warehouseStocks}
            showPrices={true}
            busy={busy}
            onCancel={() => {
              if (!busy) {
                withdrawIdemRef.current = null;
                setWithdrawOpen(false);
              }
            }}
            onZoom={onZoom}
            onToast={onToast}
            onSubmit={submitWithdraw}
          />
        </Modal>
      )}

      {receipt && (
        <ConsumableWithdrawReceiptModal
          summary={receipt}
          showPrices={true}
          onClose={() => setReceipt(null)}
        />
      )}

      {viewReq && (
        <Modal
          title={`📦 รายละเอียดใบเบิก ${viewReq.id}`}
          color={viewReq.status === 'cancelled' ? '#475569' : 'linear-gradient(135deg, #f59e0b, #ea580c)'}
          maxWidth="640px"
          onClose={() => {
            if (busy) return;
            setViewReq(null);
            setCancelling(false);
            setCancelReason('');
          }}
        >
          <div className="row sp" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 6 }}>
            <div>
              <div style={{ fontWeight: 800, fontSize: 18 }}>{viewReq.warehouseName}</div>
              <div className="muted" style={{ fontSize: 13 }}>
                {formatThaiTime(viewReq.createdAt)} · ผู้เบิก: <b>{viewReq.actorName}</b>
              </div>
            </div>
            <span
              className="st"
              style={
                viewReq.status === 'cancelled'
                  ? { background: '#f1f5f9', color: '#64748b' }
                  : { background: '#dcfce7', color: '#15803d' }
              }
            >
              {viewReq.status === 'cancelled' ? 'ยกเลิกแล้ว' : 'เบิกสำเร็จ'}
            </span>
          </div>
          {viewReq.note && (
            <div className="warn" style={{ margin: '8px 0', textAlign: 'left', fontSize: 14, padding: '8px 12px' }}>
              📝 หมายเหตุ: {viewReq.note}
            </div>
          )}
          {viewReq.status === 'cancelled' && (
            <div
              className="card"
              style={{
                boxShadow: 'none',
                background: '#fef2f2',
                borderColor: '#fecaca',
                padding: '8px 12px',
                marginBottom: 10,
              }}
            >
              <b style={{ color: '#b91c1c' }}>ยกเลิกแล้ว:</b> {viewReq.cancelReason}{' '}
              {viewReq.cancelledByName ? `(โดย ${viewReq.cancelledByName})` : ''}
            </div>
          )}
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>รายการวัสดุ</th>
                  <th style={{ textAlign: 'center' }}>จำนวน</th>
                  <th style={{ textAlign: 'right' }}>ราคา/หน่วย</th>
                  <th style={{ textAlign: 'right' }}>รวมเป็นเงิน</th>
                </tr>
              </thead>
              <tbody>
                {viewReq.items.map((it) => (
                  <tr key={it.id}>
                    <td>
                      <b>{it.consumableName}</b>{' '}
                      <code style={{ fontSize: 12 }}>{it.consumableCode}</code>
                    </td>
                    <td style={{ textAlign: 'center' }}>
                      <b>{fmtInt(it.qty)}</b> {it.unit}
                    </td>
                    <td style={{ textAlign: 'right' }}>฿{formatMoney(it.unitPrice)}</td>
                    <td style={{ textAlign: 'right', fontWeight: 800 }}>฿{fmtMoney2(it.lineTotal)}</td>
                  </tr>
                ))}
                <tr style={{ background: '#fffbeb' }}>
                  <td colSpan={3}>
                    <b>รวมมูลค่าทั้งใบเบิก</b>
                  </td>
                  <td style={{ textAlign: 'right', fontWeight: 900, color: '#b45309', fontSize: 17 }}>
                    ฿{fmtMoney2(viewReq.totalAmount)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          {viewReq.photos.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div style={{ fontWeight: 700, fontSize: 13.5, marginBottom: 4 }}>📷 รูปหลักฐานตอนเบิก</div>
              <PhotosRow photos={viewReq.photos} onZoom={onZoom} />
            </div>
          )}
          {viewReq.status === 'completed' && isMgrOrAdmin && (
            <div style={{ marginTop: 14, borderTop: '1px solid var(--line)', paddingTop: 12 }}>
              {cancelling ? (
                <div className="grid" style={{ gap: 8 }}>
                  <input
                    value={cancelReason}
                    onChange={(e) => setCancelReason(e.target.value)}
                    placeholder="ระบุเหตุผลในการยกเลิกใบเบิก..."
                  />
                  <div className="row" style={{ gap: 8 }}>
                    <button
                      type="button"
                      className="btn red sm"
                      disabled={busy || !cancelReason.trim()}
                      onClick={() => void confirmCancelReq()}
                    >
                      {busy ? 'กำลังยกเลิก...' : '✓ ยืนยันยกเลิกใบเบิก'}
                    </button>
                    <button
                      type="button"
                      className="btn sec sm"
                      disabled={busy}
                      onClick={() => setCancelling(false)}
                    >
                      ปิด
                    </button>
                  </div>
                </div>
              ) : (
                  <button type="button" className="btn red sm" onClick={() => setCancelling(true)}>
                    ↩ ยกเลิกใบเบิก &amp; คืนสต๊อก
                  </button>
              )}
            </div>
          )}
          {isAdmin && (
            <div style={{ marginTop: 10, display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn red sm"
                disabled={busy}
                onClick={() => {
                  setAdminDelReason('');
                  setAdminDelModal({ kind: 'requisition', req: viewReq });
                }}
              >
                🗑️ ลบใบเบิกถาวร (เฉพาะ Admin)
              </button>
            </div>
          )}
        </Modal>
      )}
      {adminDelModal && (
        <Modal
          title={
            adminDelModal.kind === 'item'
              ? `🗑️ ลบวัสดุถาวร: ${adminDelModal.item.name}`
              : adminDelModal.kind === 'requisition'
                ? `🗑️ ลบใบเบิกถาวร: ${adminDelModal.req.id}`
                : `🗑️ ลบรายการปรับสต๊อก: ${adminDelModal.log.consumableName}`
          }
          color="linear-gradient(135deg, #b91c1c, #7f1d1d)"
          closeOnBackdrop={false}
          onClose={() => !busy && setAdminDelModal(null)}
        >
          <div className="warn" style={{ marginBottom: 12, textAlign: 'left', fontSize: 14, padding: '10px 12px' }}>
            {adminDelModal.kind === 'item' &&
              '⚠️ ระบบจะลบรายการวัสดุนี้ออกจากระบบรวมถึงประวัติสต๊อกและการอ้างอิงเดิมทั้งหมด (ต้องมียอดคงเหลือ 0) และบันทึกเหตุผลไว้ใน Audit Log'}
            {adminDelModal.kind === 'requisition' &&
              (adminDelModal.req.status === 'completed'
                ? `⚠️ ระบบจะลบใบเบิก ${adminDelModal.req.id} และรูปหลักฐานทั้งหมด พร้อมคืนยอดวัสดุเข้าคลัง ${adminDelModal.req.warehouseName} และส่วนกลางโดยอัตโนมัติ (บันทึกใน Audit Log)`
                : `⚠️ ใบเบิก ${adminDelModal.req.id} ถูกยกเลิกไว้แล้ว ระบบจะลบใบเบิกและประวัติอ้างอิงออกจากระบบโดยไม่ปรับสต๊อกซ้ำ (บันทึกใน Audit Log)`)}
            {adminDelModal.kind === 'stockLog' &&
              `⚠️ ระบบจะลบรายการ "${NON_REQ_ACTION_LABELS[adminDelModal.log.warehouseAction || adminDelModal.log.kind] ?? adminDelModal.log.kind}" (${formatQty(adminDelModal.log.qtyDelta)}) และปรับยอดคงเหลือย้อนกลับให้ตรงความจริง (หากสต็อกถูกใช้ไปแล้วระบบจะไม่อนุญาตให้ลบ) พร้อมบันทึกใน Audit Log`}
          </div>
          <div className="form" style={{ gridTemplateColumns: '1fr', gap: 12 }}>
            <div>
              <label>เหตุผลในการลบ (จำเป็น) *</label>
              <input
                value={adminDelReason}
                onChange={(e) => setAdminDelReason(e.target.value)}
                placeholder="เช่น บันทึกตัวเลขคลาดเคลื่อน / สร้างรายการซ้ำ / บันทึกผิดคลัง"
              />
            </div>
            <div className="row" style={{ gap: 8, justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn red sm"
                disabled={busy || !adminDelReason.trim()}
                onClick={() => void confirmAdminDelete()}
              >
                {busy ? 'กำลังลบ...' : '✓ ยืนยันลบถาวร'}
              </button>
              <button
                type="button"
                className="btn sec sm"
                disabled={busy}
                onClick={() => setAdminDelModal(null)}
              >
                ปิด
              </button>
            </div>
          </div>
        </Modal>
      )}

      {exportOpen && (
        <Modal
          title="📋 ส่งออกรายงานวัสดุสิ้นเปลืองครบวงจร"
          color="linear-gradient(135deg, #1d4ed8, #1e3a8a)"
          maxWidth="620px"
          onClose={() => setExportOpen(false)}
        >
          <div className="muted" style={{ marginBottom: 10 }}>
            เลือกรูปแบบข้อมูลและตัวกรองได้ครบทุกส่วน (สรุปต้นทุน · ประวัติการเบิก · ความเคลื่อนไหวสต๊อก · คงเหลือปัจจุบัน — ไม่รวมรูปหลักฐานในไฟล์เอกสาร)
          </div>

          <div className="export-filter-box" style={{ marginBottom: 12 }}>
            <div className="export-filter-row">
              <span className="export-filter-lbl">🏭 {isBranchManager ? 'คลัง' : 'เลือกคลัง'}</span>
              <select
                aria-label="เลือกคลังที่จะส่งออก"
                value={branchWh || expWh}
                disabled={isBranchManager}
                onChange={(e) => setExpWh(e.target.value)}
                className="export-select"
              >
                {!isBranchManager && <option value="all">ทุกคลังสินค้า</option>}
                {whList.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="export-filter-row" style={{ marginTop: 8 }}>
              <span className="export-filter-lbl">📦 รายการวัสดุ</span>
              <select
                aria-label="เลือกรายการวัสดุที่จะส่งออก"
                value={expItem}
                onChange={(e) => setExpItem(e.target.value)}
                className="export-select"
              >
                <option value="all">ทุกรายการวัสดุ</option>
                {consumables.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code ? `${c.code} · ` : ''}{c.name}{c.isActive ? '' : ' (ปิดใช้งาน)'}
                  </option>
                ))}
              </select>
            </div>

            <div className="export-filter-row" style={{ marginTop: 8 }}>
              <span className="export-filter-lbl">👤 ผู้ที่เบิก / ผู้ทำรายการ</span>
              <select
                aria-label="เลือกผู้เบิกที่จะส่งออก"
                value={expActor}
                onChange={(e) => setExpActor(e.target.value)}
                className="export-select"
              >
                <option value="all">ทุกคน</option>
                {actorOptions.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="export-dates-row">
              <label className="export-date-item">
                <span>จากวันที่</span>
                <input type="date" value={expFrom} onChange={(e) => setExpFrom(e.target.value)} />
              </label>
              <label className="export-date-item">
                <span>ถึงวันที่</span>
                <input type="date" value={expTo} onChange={(e) => setExpTo(e.target.value)} />
              </label>
            </div>
            <div className="consumable-preset-chips">
              {[
                { label: 'ทุกวันที่มีข้อมูล', fn: () => { setExpFrom(''); setExpTo(''); } },
                { label: 'วันนี้', fn: () => { const d = bangkokYmd(); setExpFrom(d); setExpTo(d); } },
                { label: '7 วันล่าสุด', fn: () => { setExpFrom(bangkokYmd(Date.now() - 6 * 86400000)); setExpTo(bangkokYmd()); } },
                { label: 'เดือนนี้', fn: () => { const d = bangkokYmd(); setExpFrom(`${d.slice(0, 7)}-01`); setExpTo(d); } },
              ].map((p) => (
                <button key={p.label} type="button" className="hist-clear-btn" onClick={p.fn}>
                  {p.label}
                </button>
              ))}
            </div>

            <div className="export-filter-row" style={{ marginTop: 8 }}>
              <span className="export-filter-lbl">🔍 คำค้นหา</span>
              <input
                type="search"
                aria-label="ค้นหาเลขใบเบิก รหัส หรือชื่อวัสดุในรายงาน"
                className="export-select"
                value={expSearch}
                onChange={(e) => setExpSearch(e.target.value)}
                placeholder="เลขใบเบิก / รหัส / ชื่อวัสดุ (ไม่บังคับ)"
              />
            </div>

            <div className="export-filter-row" style={{ marginTop: 8 }}>
              <span className="export-filter-lbl">🗂️ สถานะใบเบิก</span>
              <select
                aria-label="สถานะใบเบิกที่จะส่งออก"
                value={expStatus}
                onChange={(e) => setExpStatus(e.target.value)}
                className="export-select"
              >
                <option value="all">ทุกสถานะ (สำเร็จ + ยกเลิก)</option>
                <option value="completed">เฉพาะเบิกสำเร็จ</option>
                <option value="cancelled">เฉพาะยกเลิก</option>
              </select>
            </div>

            <div className="export-filter-row" style={{ marginTop: 8 }}>
              <span className="export-filter-lbl">📑 ความเคลื่อนไหวสต๊อก</span>
              <select
                aria-label="ประเภทความเคลื่อนไหวสต๊อกที่จะส่งออก"
                value={expKind}
                onChange={(e) => setExpKind(e.target.value)}
                className="export-select"
              >
                <option value="all">ทุกความเคลื่อนไหว (รับเข้า + ปรับยอด + หาย + จัดสรร + คืน)</option>
                <option value="in">เฉพาะรับเข้าสต๊อก</option>
                <option value="adjust">เฉพาะปรับยอดสต๊อก</option>
                <option value="missing">เฉพาะวัสดุหาย</option>
                <option value="allocate">เฉพาะจัดสรรเข้าคลัง</option>
                <option value="cancel">เฉพาะคืนสต๊อก (ยกเลิกเบิก)</option>
              </select>
            </div>

            <div className="export-filter-row" style={{ marginTop: 8 }}>
              <span className="export-filter-lbl">📊 จัดกลุ่มสรุปต้นทุน</span>
              <select
                aria-label="มุมมองจัดกลุ่มสรุปต้นทุน"
                value={expGroupBy}
                onChange={(e) => setExpGroupBy(e.target.value as ReportGroupBy)}
                className="export-select"
              >
                {REPORT_VIEW_OPTIONS.map((o) => (
                  <option key={o.key} value={o.key}>
                    {o.label}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #e2e8f0' }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 6 }}>
                <div className="export-filter-lbl" style={{ marginBottom: 0 }}>
                  🧩 ส่วนประกอบในเอกสาร / ชีต Excel
                </div>
                <div className="consumable-preset-chips" style={{ marginTop: 0 }}>
                  <button
                    type="button"
                    className="hist-clear-btn"
                    onClick={() => setExpInclude({ summary: true, requisitions: true, stockLogs: true, balances: true })}
                  >
                    เลือกทั้งหมด
                  </button>
                  <button
                    type="button"
                    className="hist-clear-btn"
                    onClick={() => setExpInclude({ summary: true, requisitions: false, stockLogs: false, balances: true })}
                  >
                    เฉพาะสรุป &amp; คงเหลือ
                  </button>
                  <button
                    type="button"
                    className="hist-clear-btn"
                    onClick={() => setExpInclude({ summary: false, requisitions: true, stockLogs: true, balances: false })}
                  >
                    เฉพาะประวัติ &amp; สต๊อก
                  </button>
                </div>
              </div>
              <div className="consumable-export-checks">
                {(
                  [
                    ['summary', 'สรุปยอดเบิกและต้นทุน (บาท)'],
                    ['requisitions', 'ประวัติการเบิก (รหัส · รถ · หน่วย · ต้นทุน)'],
                    ['stockLogs', 'รับเข้า / ปรับยอด / วัสดุหาย (ก่อน-หลัง)'],
                    ['balances', 'ยอดคงเหลือแยกคลัง & สต๊อกกลางปัจจุบัน'],
                  ] as const
                ).map(([k, lbl]) => (
                  <label
                    key={k}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      fontSize: 13.5,
                      padding: '6px 8px',
                      borderRadius: 8,
                      border: '1px solid #e2e8f0',
                      background: expInclude[k] ? '#eff6ff' : '#fff',
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={expInclude[k]}
                      onChange={(e) => setExpInclude((prev) => ({ ...prev, [k]: e.target.checked }))}
                    />
                    <span>{lbl}</span>
                  </label>
                ))}
              </div>
              {!hasAnyExportSection && (
                <div style={{ color: '#dc2626', fontSize: 12.5, marginTop: 6, fontWeight: 700 }}>
                  กรุณาเลือกอย่างน้อย 1 ส่วนประกอบรายงาน
                </div>
              )}
            </div>

            <div className="export-theme-row" style={{ marginTop: 10 }}>
              <span className="export-filter-lbl">🖨️ รูปแบบเอกสาร</span>
              <div className="export-theme-seg">
                <button
                  type="button"
                  className={`export-theme-btn${!bwExport ? ' active' : ''}`}
                  onClick={() => setBwExport(false)}
                >
                  🎨 สีมาตรฐาน
                </button>
                <button
                  type="button"
                  className={`export-theme-btn bw${bwExport ? ' active' : ''}`}
                  onClick={() => setBwExport(true)}
                >
                  🖨️ ขาวดำ (เอกสารทางการ)
                </button>
              </div>
            </div>
          </div>

          <div className={`grid g3 export-btn-grid${bwExport ? ' bw' : ''}`}>
            <button
              type="button"
              className="export-fmt-btn export-fmt-green"
              disabled={busy || !hasAnyExportSection}
              onClick={() => void handleExportXlsx()}
            >
              <span className="export-fmt-title">📊 Excel (.xlsx)</span>
              <span className="export-fmt-sub">
                ครบทุกชีตที่เลือก · แยกคลัง/รหัส · ไม่มีรูปภาพ
              </span>
            </button>
            <button
              type="button"
              className="export-fmt-btn export-fmt-red"
              disabled={busy || !hasAnyExportSection}
              onClick={() => void handleExportPdf()}
            >
              <span className="export-fmt-title">📄 PDF / พิมพ์เอกสาร</span>
              <span className="export-fmt-sub">
                เอกสารพร้อมลงนาม 3 ฝ่าย · ไม่มีรูปภาพ
              </span>
            </button>
            <button
              type="button"
              className="export-fmt-btn export-fmt-blue"
              disabled={busy || !hasAnyExportSection}
              onClick={() => void handleExportJpeg()}
            >
              <span className="export-fmt-title">🖼️ รูปภาพสรุป (JPEG)</span>
              <span className="export-fmt-sub">
                การ์ดสรุปข้อมูลหลักและตารางสรุป
              </span>
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
