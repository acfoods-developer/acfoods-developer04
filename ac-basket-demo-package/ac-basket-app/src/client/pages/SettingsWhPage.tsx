import { useEffect, useRef, useState } from 'react';
import {
  BASKET_TYPE_PALETTE,
  BUCKETS,
  BUCKET_BG,
  BUCKET_COLORS,
  BUCKET_ICONS,
  DEFAULT_BASKET_TYPE_ID,
  DEFAULT_BUCKET_LABELS,
  WAREHOUSE_PALETTE,
  hasCustomBucketLabels,
  resolveBucketLabels,
  resolveTypeBucketLabels,
  type AdjustmentReportDto,
  type BasketTypeDto,
  type Bucket,
  type BucketLabelsMap,
  type SystemSettingsDto,
  type UserPublic,
  type WarehouseDto,
} from '@shared/types';
import { api } from '../lib/api';
import {
  buildA4AdjustmentReportHtml,
  exportAdjustmentJpeg,
  exportAdjustmentXlsx,
  formatThaiTime,
  triggerPrintHtml,
} from '../lib/export';
import { blockNonDigitKey, resolveWarehouseTheme, sanitizeIntDraft } from '../lib/warehouseTheme';
import { Modal } from '../components/Modal';
import {
  DashCardWarehouseIconSvg,
  DashLegendIconSvg,
  DashWarehouseCratesSvg,
  PageBadgeIconSvg,
} from '../components/Illustrations';

const PLACEHOLDERS: Record<Bucket, string> = {
  damaged: 'ระบุสาเหตุการชำรุด เช่น ชำรุดระหว่างขนส่ง',
  inUse: 'เช่น ตรวจนับขาดจำนวน 3 หน่วย',
  empty: 'เช่น ยังไม่ได้รับส่งคืน',
  destroy: 'เช่น ดำเนินการทำลายแล้ว',
};

export function SettingsWhPage({
  user,
  settings,
  warehouses,
  basketTypes,
  onSettingsUpdated,
  onRefresh,
  onToast,
}: {
  user: UserPublic;
  settings?: SystemSettingsDto | null;
  warehouses: WarehouseDto[];
  basketTypes: BasketTypeDto[];
  onSettingsUpdated?: (s: SystemSettingsDto) => void;
  onRefresh: () => Promise<void>;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const isAdmin = user.role === 'admin';
  const isBranchManager = user.role === 'manager' && Boolean(user.warehouseId);
  const canManageBasketTypes = !isBranchManager && (user.role === 'admin' || user.role === 'manager');
  const [delBtTarget, setDelBtTarget] = useState<BasketTypeDto | null>(null);
  const [delBtReason, setDelBtReason] = useState('');
  const globalBucketLabels = resolveBucketLabels(settings?.bucketLabels);
  const visibleWarehouses = isBranchManager
    ? warehouses.filter((w) => w.id === user.warehouseId)
    : warehouses;

  const [modalWhId, setModalWhId] = useState<string | 'new' | null>(null);
  const [wt, setWt] = useState<'base' | 'move' | 'adj' | 'hist'>('base');
  const [selectedTypeId, setSelectedTypeId] = useState<string>(
    basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID,
  );
  const [moveFrom, setMoveFrom] = useState<Bucket>('inUse');
  const [moveTo, setMoveTo] = useState<Bucket>('empty');
  const [moveQty, setMoveQty] = useState<number>(1);
  const [moveQtyDraft, setMoveQtyDraft] = useState<string>('1');
  const [moveNote, setMoveNote] = useState<string>('');
  const [newName, setNewName] = useState('');
  const [newQty, setNewQty] = useState(100);
  const [newQtyDraft, setNewQtyDraft] = useState('100');
  const [newWhTypeId, setNewWhTypeId] = useState<string>(basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID);
  const [newWhColor, setNewWhColor] = useState<string>(
    WAREHOUSE_PALETTE[warehouses.length % WAREHOUSE_PALETTE.length],
  );
  const [renameVal, setRenameVal] = useState('');
  const [editWhColor, setEditWhColor] = useState<string>(WAREHOUSE_PALETTE[0]);
  const [afterMap, setAfterMap] = useState<Record<Bucket, number>>({
    inUse: 0,
    empty: 0,
    damaged: 0,
    destroy: 0,
  });
  const [afterDraftMap, setAfterDraftMap] = useState<Record<Bucket, string>>({
    inUse: '0',
    empty: '0',
    damaged: '0',
    destroy: '0',
  });
  const [notesMap, setNotesMap] = useState<Record<Bucket, string>>({
    inUse: '',
    empty: '',
    damaged: '',
    destroy: '',
  });
  const [adjReloadKey, setAdjReloadKey] = useState(0);
  const [reports, setReports] = useState<AdjustmentReportDto[]>([]);
  const [reportsLoading, setReportsLoading] = useState(false);
  const [reportsError, setReportsError] = useState(false);
  const [adjStale, setAdjStale] = useState(false);
  const baselineRef = useRef<{
    whId: string;
    typeId: string;
    buckets: Record<Bucket, number>;
    version?: number;
  } | null>(null);
  const submittingRef = useRef(false);
  const adjIdemRef = useRef<string | null>(null);
  const moveIdemRef = useRef<string | null>(null);
  const [viewReport, setViewReport] = useState<AdjustmentReportDto | null>(null);
  const [bwReport, setBwReport] = useState(true);
  const [busy, setBusy] = useState(false);
  const [labelModalOpen, setLabelModalOpen] = useState(false);
  const [labelsScope, setLabelsScope] = useState<string>('global');
  const [labelDraft, setLabelDraft] = useState<BucketLabelsMap>(globalBucketLabels);

  const [btModalOpen, setBtModalOpen] = useState(false);
  const [allBasketTypes, setAllBasketTypes] = useState<BasketTypeDto[]>([]);
  const [btLoading, setBtLoading] = useState(false);
  const [btName, setBtName] = useState('');
  const [btCode, setBtCode] = useState('');
  const [btColor, setBtColor] = useState<string>(BASKET_TYPE_PALETTE[1]);
  const [btCustomLabels, setBtCustomLabels] = useState<BucketLabelsMap>({
    inUse: '',
    empty: '',
    damaged: '',
    destroy: '',
  });
  const [editBtId, setEditBtId] = useState<string | null>(null);
  const [editBtName, setEditBtName] = useState('');
  const [editBtCode, setEditBtCode] = useState('');
  const [editBtColor, setEditBtColor] = useState<string>(BASKET_TYPE_PALETTE[0]);

  const [inactiveList, setInactiveList] = useState<WarehouseDto[]>([]);
  const [inactiveModalOpen, setInactiveModalOpen] = useState(false);
  const [inactiveLoading, setInactiveLoading] = useState(false);

  const editWh =
    modalWhId && modalWhId !== 'new' ? warehouses.find((w) => w.id === modalWhId) || null : null;

  const loadInactiveWarehouses = async () => {
    if (user.role !== 'admin') return;
    setInactiveLoading(true);
    try {
      const res = await api.getWarehouses({ all: true });
      setInactiveList(res.warehouses.filter((w) => !w.isActive));
    } catch {
      // Ignore non-fatal load failure
    } finally {
      setInactiveLoading(false);
    }
  };

  useEffect(() => {
    void loadInactiveWarehouses();
  }, [user.role, warehouses.length]);

  useEffect(() => {
    if (basketTypes.length > 0 && !basketTypes.some((b) => b.id === selectedTypeId)) {
      setSelectedTypeId(basketTypes[0].id);
    }
    if (basketTypes.length > 0 && !basketTypes.some((b) => b.id === newWhTypeId)) {
      setNewWhTypeId(basketTypes[0].id);
    }
  }, [basketTypes, selectedTypeId, newWhTypeId]);

  const activeBtRow = editWh?.byType?.find((bt) => bt.basketTypeId === selectedTypeId);
  const curTypeCounts: Record<Bucket, number> = activeBtRow
    ? {
        inUse: activeBtRow.inUse,
        empty: activeBtRow.empty,
        damaged: activeBtRow.damaged,
        destroy: activeBtRow.destroy,
      }
    : editWh && basketTypes.length <= 1
      ? { inUse: editWh.inUse, empty: editWh.empty, damaged: editWh.damaged, destroy: editWh.destroy }
      : { inUse: 0, empty: 0, damaged: 0, destroy: 0 };
  const curTypeTotal =
    curTypeCounts.inUse + curTypeCounts.empty + curTypeCounts.damaged + curTypeCounts.destroy;
  const activeBtObj = basketTypes.find((b) => b.id === selectedTypeId) || basketTypes[0];
  const activeTypeName = activeBtObj?.name || selectedTypeId;
  const activeTypeLabels = resolveTypeBucketLabels(activeBtObj, settings?.bucketLabels);
  const cardBucketLabels =
    basketTypes.length === 1
      ? resolveTypeBucketLabels(basketTypes[0], settings?.bucketLabels)
      : globalBucketLabels;
  const newWhTypeObj = basketTypes.find((b) => b.id === newWhTypeId) || basketTypes[0];
  const newWhTypeLabels = resolveTypeBucketLabels(newWhTypeObj, settings?.bucketLabels);

  const allKnownTypes: BasketTypeDto[] = (() => {
    const m = new Map<string, BasketTypeDto>();
    for (const bt of basketTypes) m.set(bt.id, bt);
    for (const bt of allBasketTypes) {
      if (!m.has(bt.id)) m.set(bt.id, bt);
    }
    return Array.from(m.values());
  })();

  const scopedTypeObj =
    (labelsScope !== 'global' && allKnownTypes.find((b) => b.id === labelsScope)) || null;

  const selectLabelsScope = (scope: string, pool: BasketTypeDto[] = allKnownTypes) => {
    setLabelsScope(scope);
    if (scope === 'global') {
      setLabelDraft(resolveBucketLabels(settings?.bucketLabels));
    } else {
      const bt = pool.find((b) => b.id === scope);
      setLabelDraft({
        inUse: bt?.bucketLabels?.inUse || '',
        empty: bt?.bucketLabels?.empty || '',
        damaged: bt?.bucketLabels?.damaged || '',
        destroy: bt?.bucketLabels?.destroy || '',
      });
    }
  };

  const openLabelsModal = (scope = 'global') => {
    selectLabelsScope(scope);
    setLabelModalOpen(true);
  };

  useEffect(() => {
    if (!editWh) return;
    setRenameVal(editWh.name);
    setEditWhColor(editWh.colorHex || WAREHOUSE_PALETTE[0]);
  }, [editWh?.id]);

  useEffect(() => {
    if (!editWh) {
      baselineRef.current = null;
      adjIdemRef.current = null;
      moveIdemRef.current = null;
      setAdjStale(false);
      setReports([]);
      return;
    }
    const base: Record<Bucket, number> = {
      inUse: curTypeCounts.inUse,
      empty: curTypeCounts.empty,
      damaged: curTypeCounts.damaged,
      destroy: curTypeCounts.destroy,
    };
    baselineRef.current = {
      whId: editWh.id,
      typeId: selectedTypeId,
      buckets: base,
      version: activeBtRow?.version,
    };
    adjIdemRef.current = null;
    moveIdemRef.current = null;
    setAdjStale(false);
    setAfterMap(base);
    setAfterDraftMap({
      inUse: String(base.inUse),
      empty: String(base.empty),
      damaged: String(base.damaged),
      destroy: String(base.destroy),
    });
    setNotesMap({ inUse: '', empty: '', damaged: '', destroy: '' });
    setMoveFrom('inUse');
    setMoveTo('empty');
    setMoveQty(1);
    setMoveQtyDraft('1');
    setMoveNote('');
    setReports([]);
    setReportsLoading(true);
    setReportsError(false);

    let active = true;
    api
      .getAdjustmentReports(editWh.id, selectedTypeId)
      .then((res) => {
        if (!active) return;
        setReports(res.reports);
        setReportsLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setReports([]);
        setReportsError(true);
        setReportsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [editWh?.id, selectedTypeId, adjReloadKey]);

  useEffect(() => {
    if (!editWh) return;
    const base = baselineRef.current;
    if (!base || base.whId !== editWh.id || base.typeId !== selectedTypeId) return;
    const serverChanged =
      BUCKETS.some((b) => base.buckets[b] !== curTypeCounts[b]) ||
      (activeBtRow?.version !== undefined && base.version !== activeBtRow.version);
    if (!serverChanged) return;

    const userDirty = BUCKETS.some(
      (b) => afterMap[b] !== base.buckets[b] || (notesMap[b] || '').trim().length > 0,
    );
    if (userDirty) {
      setAdjStale(true);
    } else {
      const nextBase: Record<Bucket, number> = {
        inUse: curTypeCounts.inUse,
        empty: curTypeCounts.empty,
        damaged: curTypeCounts.damaged,
        destroy: curTypeCounts.destroy,
      };
      baselineRef.current = {
        whId: editWh.id,
        typeId: selectedTypeId,
        buckets: nextBase,
        version: activeBtRow?.version,
      };
      setAfterMap(nextBase);
      setAfterDraftMap({
        inUse: String(nextBase.inUse),
        empty: String(nextBase.empty),
        damaged: String(nextBase.damaged),
        destroy: String(nextBase.destroy),
      });
      setAdjStale(false);
    }
  }, [
    editWh?.id,
    selectedTypeId,
    curTypeCounts.inUse,
    curTypeCounts.empty,
    curTypeCounts.damaged,
    curTypeCounts.destroy,
    activeBtRow?.version,
    afterMap,
    notesMap,
  ]);

  const loadAllBasketTypes = async () => {
    setBtLoading(true);
    try {
      const res = await api.getBasketTypes({ all: true, includeTotals: true });
      setAllBasketTypes(res.basketTypes);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'โหลดประเภทไม่สำเร็จ', true);
    } finally {
      setBtLoading(false);
    }
  };

  const openBasketTypesModal = () => {
    setBtModalOpen(true);
    setEditBtId(null);
    setDelBtTarget(null);
    setDelBtReason('');
    setBtName('');
    setBtCode('');
    setBtColor(BASKET_TYPE_PALETTE[(basketTypes.length || 1) % BASKET_TYPE_PALETTE.length]);
    setBtCustomLabels({ inUse: '', empty: '', damaged: '', destroy: '' });
    void loadAllBasketTypes();
  };

  const addBasketType = async () => {
    if (busy) return;
    if (!btName.trim()) {
      onToast('กรุณากรอกชื่อประเภท', true);
      return;
    }
    setBusy(true);
    try {
      const customObj = {
        inUse: btCustomLabels.inUse.trim() || null,
        empty: btCustomLabels.empty.trim() || null,
        damaged: btCustomLabels.damaged.trim() || null,
        destroy: btCustomLabels.destroy.trim() || null,
      };
      const hasCustom = Boolean(
        customObj.inUse || customObj.empty || customObj.damaged || customObj.destroy,
      );
      await api.createBasketType({
        name: btName.trim(),
        code: btCode.trim() || undefined,
        colorHex: btColor,
        bucketLabels: hasCustom ? customObj : undefined,
      });
      onToast(`เพิ่มประเภท "${btName.trim()}" แล้ว`);
      setBtName('');
      setBtCode('');
      setBtColor(BASKET_TYPE_PALETTE[(allBasketTypes.length + 1) % BASKET_TYPE_PALETTE.length]);
      setBtCustomLabels({ inUse: '', empty: '', damaged: '', destroy: '' });
      await Promise.all([loadAllBasketTypes(), onRefresh()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เพิ่มประเภทไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const saveEditBasketType = async (id: string) => {
    if (busy) return;
    if (!editBtName.trim()) {
      onToast('กรุณากรอกชื่อประเภท', true);
      return;
    }
    setBusy(true);
    try {
      await api.updateBasketType(id, {
        name: editBtName.trim(),
        code: editBtCode.trim() || undefined,
        colorHex: editBtColor,
      });
      onToast('บันทึกการแก้ไขประเภทแล้ว');
      setEditBtId(null);
      await Promise.all([loadAllBasketTypes(), onRefresh()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'แก้ไขประเภทไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const toggleBasketTypeActive = async (bt: BasketTypeDto) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.updateBasketType(bt.id, { isActive: !bt.isActive });
      onToast(bt.isActive ? `ปิดใช้งาน "${bt.name}" แล้ว` : `เปิดใช้งาน "${bt.name}" แล้ว`);
      await Promise.all([loadAllBasketTypes(), onRefresh()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เปลี่ยนสถานะไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const deleteBasketType = async (bt: BasketTypeDto) => {
    if (busy) return;
    if (isAdmin) {
      setDelBtTarget(bt);
      setDelBtReason('');
      return;
    }
    if (
      !window.confirm(
        `ยืนยันลบประเภท "${bt.name}" (${bt.code}) ออกจากระบบ?\n(ลบได้เฉพาะประเภทที่ยังไม่เคยมีการใช้งานและมียอดคงเหลือ 0)`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await api.deleteBasketType(bt.id);
      onToast(`ลบประเภท "${bt.name}" แล้ว`);
      await Promise.all([loadAllBasketTypes(), onRefresh()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ไม่สามารถลบประเภทนี้ได้', true);
    } finally {
      setBusy(false);
    }
  };

  const confirmAdminDeleteBasketType = async () => {
    if (!delBtTarget || !delBtReason.trim() || busy) return;
    setBusy(true);
    try {
      await api.deleteBasketType(delBtTarget.id, delBtReason.trim());
      onToast(`ลบประเภท "${delBtTarget.name}" และบันทึก Audit Log แล้ว`);
      setDelBtTarget(null);
      setDelBtReason('');
      await Promise.all([loadAllBasketTypes(), onRefresh()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ไม่สามารถลบประเภทนี้ได้', true);
    } finally {
      setBusy(false);
    }
  };

  const addWarehouse = async () => {
    if (busy) return;
    if (!newName.trim()) {
      onToast('กรอกชื่อคลัง', true);
      return;
    }
    setBusy(true);
    try {
      await api.createWarehouse(newName.trim(), Math.max(0, newQty), newWhTypeId, newWhColor);
      onToast('เพิ่มคลังใหม่แล้ว');
      setNewName('');
      setNewQty(100);
      setNewQtyDraft('100');
      setNewWhColor(WAREHOUSE_PALETTE[(warehouses.length + 1) % WAREHOUSE_PALETTE.length]);
      setModalWhId(null);
      await onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เพิ่มคลังไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const saveWarehouseInfo = async () => {
    if (busy) return;
    if (!editWh || !renameVal.trim()) {
      onToast('กรุณากรอกชื่อคลัง', true);
      return;
    }
    setBusy(true);
    try {
      await api.updateWarehouse(editWh.id, { name: renameVal.trim(), colorHex: editWhColor });
      onToast('บันทึกข้อมูลคลังแล้ว');
      await onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกข้อมูลคลังไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const saveBucketLabels = async (draft: BucketLabelsMap | null) => {
    if (busy) return;
    setBusy(true);
    try {
      if (labelsScope === 'global') {
        const cleaned = resolveBucketLabels(draft || DEFAULT_BUCKET_LABELS);
        const res = await api.updateBucketLabels(cleaned);
        onSettingsUpdated?.(res.settings);
        onToast('บันทึกชื่อสถานะค่ากลางแล้ว');
      } else {
        const target = allKnownTypes.find((b) => b.id === labelsScope);
        const cleanedOverride = draft
          ? {
              inUse: draft.inUse.trim() || null,
              empty: draft.empty.trim() || null,
              damaged: draft.damaged.trim() || null,
              destroy: draft.destroy.trim() || null,
            }
          : null;
        await api.updateBasketType(labelsScope, { bucketLabels: cleanedOverride });
        onToast(
          draft
            ? `บันทึกชื่อสถานะของ "${target?.name || labelsScope}" แล้ว`
            : `คืนชื่อสถานะของ "${target?.name || labelsScope}" เป็นค่ากลางแล้ว`,
        );
        if (btModalOpen) await loadAllBasketTypes();
      }
      setLabelModalOpen(false);
      await onRefresh();
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกชื่อสถานะไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const deactivateWh = async () => {
    if (!editWh || busy) return;
    if (
      !window.confirm(
        `ยืนยันปิดใช้งานคลัง "${editWh.name}" ?\n\nคลังจะหายจากรายการและเลือกใช้งานไม่ได้อีก แต่ประวัติการเคลื่อนไหว งานขนส่ง และ Audit log จะยังเก็บไว้ครบ (Admin เปิดใช้งานกลับมาภายหลังได้)\nเงื่อนไข: ยอดทุกประเภทต้องเป็น 0, ไม่มีงานขนส่งค้าง และไม่มีผู้ใช้ผูกกับคลังนี้`,
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      await api.deactivateWarehouse(editWh.id);
      onToast(`ปิดใช้งานคลัง "${editWh.name}" แล้ว`);
      setModalWhId(null);
      await Promise.all([loadInactiveWarehouses(), onRefresh()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ปิดใช้งานคลังไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const reactivateWh = async (wh: WarehouseDto) => {
    if (busy) return;
    setBusy(true);
    try {
      await api.reactivateWarehouse(wh.id);
      onToast(`เปิดใช้งานคลัง "${wh.name}" กลับมาแล้ว`);
      await Promise.all([loadInactiveWarehouses(), onRefresh()]);
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'เปิดใช้งานคลังไม่สำเร็จ', true);
    } finally {
      setBusy(false);
    }
  };

  const executeMove = async () => {
    if (!editWh || submittingRef.current) return;
    if (moveFrom === moveTo) {
      onToast('สถานะต้นทางและปลายทางต้องต่างกัน', true);
      return;
    }
    const avail = curTypeCounts[moveFrom];
    if (moveQty < 1 || moveQty > avail) {
      onToast(`จำนวนในช่อง ${activeTypeLabels[moveFrom]} ไม่เพียงพอ (มี ${avail} หน่วย)`, true);
      return;
    }
    submittingRef.current = true;
    if (!moveIdemRef.current) {
      moveIdemRef.current = `mv-${editWh.id}-${selectedTypeId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    }
    setBusy(true);
    try {
      await api.moveBucket(
        editWh.id,
        moveFrom,
        moveTo,
        moveQty,
        moveNote.trim(),
        moveIdemRef.current,
        selectedTypeId,
      );
      moveIdemRef.current = null;
      onToast(`ย้ายจำนวน ${moveQty} หน่วย จากสถานะ${activeTypeLabels[moveFrom]}เป็นสถานะ${activeTypeLabels[moveTo]} เรียบร้อยแล้ว`);
      await onRefresh();
      setAdjReloadKey((k) => k + 1);
      setWt('base');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'ย้ายสถานะไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const hasChanges = editWh ? BUCKETS.some((b) => afterMap[b] !== curTypeCounts[b]) : false;
  const lostSum = editWh
    ? BUCKETS.reduce((s, b) => s + Math.max(0, curTypeCounts[b] - afterMap[b]), 0)
    : 0;
  const addSum = editWh
    ? BUCKETS.reduce((s, b) => s + Math.max(0, afterMap[b] - curTypeCounts[b]), 0)
    : 0;
  const totalChanged = lostSum !== addSum;
  const hasNoteForChanged = editWh
    ? BUCKETS.some((b) => afterMap[b] !== curTypeCounts[b] && (notesMap[b] || '').trim().length > 0)
    : false;

  const saveAdj = async () => {
    if (!editWh || submittingRef.current) return;
    if (adjStale) {
      onToast(
        'ยอดสต๊อกในคลังถูกอัปเดตระหว่างกำลังกรอก กรุณารีเซ็ตหรือเปิดหน้าต่างใหม่เพื่อตรวจสอบยอดล่าสุด',
        true,
      );
      return;
    }
    if (totalChanged && !hasNoteForChanged) {
      onToast('ยอดรวมคลังเปลี่ยนแปลง กรุณาระบุหมายเหตุ/เหตุผลในช่องที่ปรับก่อนบันทึก', true);
      return;
    }
    submittingRef.current = true;
    if (!adjIdemRef.current) {
      adjIdemRef.current = `adj-${editWh.id}-${selectedTypeId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    }
    setBusy(true);
    try {
      const rows = BUCKETS.map((b) => ({
        bucket: b,
        after: Math.max(0, Math.floor(afterMap[b] || 0)),
        note: (notesMap[b] || '').trim(),
      }));
      await api.saveAdjustment(
        editWh.id,
        rows,
        adjIdemRef.current,
        selectedTypeId,
        baselineRef.current?.version,
      );
      adjIdemRef.current = null;
      onToast(`บันทึกข้อมูลแล้ว (${activeTypeName})`);
      await onRefresh();
      setAdjReloadKey((k) => k + 1);
      setWt('hist');
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'บันทึกไม่สำเร็จ', true);
    } finally {
      submittingRef.current = false;
      setBusy(false);
    }
  };

  const getReportLabels = (rep: AdjustmentReportDto) =>
    resolveTypeBucketLabels(
      allKnownTypes.find((bt) => bt.id === rep.basketTypeId) || null,
      settings?.bucketLabels,
    );

  const handlePrintAdj = async (rep: AdjustmentReportDto, bw = bwReport) => {
    try {
      await triggerPrintHtml(buildA4AdjustmentReportHtml(rep, { bw, bucketLabels: getReportLabels(rep) }));
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'พิมพ์รายงานไม่สำเร็จ', true);
    }
  };

  return (
    <div className="hist-page">
      <div className="hist-header-bar">
        <div className="hist-header-left">
          <PageBadgeIconSvg kind="settings" size={46} />
          <div>
            <h1 className="hist-title">ตั้งค่าคลัง</h1>
          </div>
        </div>
        {canManageBasketTypes && (
          <div className="hist-header-right" style={{ gap: 8, flexWrap: 'wrap' }}>
            {user.role === 'admin' && (
              <button
                type="button"
                className="dash-pill-btn white"
                onClick={() => {
                  setInactiveModalOpen(true);
                  void loadInactiveWarehouses();
                }}
              >
                📦 คลังที่ปิดใช้งาน ({inactiveList.length})
              </button>
            )}
            <button type="button" className="dash-pill-btn soft" onClick={() => openLabelsModal('global')}>
              🏷️ ชื่อสถานะ (4 ช่อง)
            </button>
            <button type="button" className="dash-pill-btn soft" onClick={openBasketTypesModal}>
              🧺 จัดการประเภทวัสดุ ({basketTypes.length})
            </button>
            <button type="button" className="dash-pill-btn primary" onClick={() => setModalWhId('new')}>
              <span className="dash-pill-plus">＋</span> เพิ่มคลังใหม่
            </button>
          </div>
        )}
      </div>

      {basketTypes.length > 0 && (
        <div
          className="card"
          style={{
            marginBottom: 14,
            padding: '10px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: 8,
          }}
        >
          <div className="row" style={{ gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <span style={{ fontWeight: 800, color: '#1e3a8a', fontSize: 15 }}>🧺 ประเภทวัสดุที่ใช้งาน:</span>
            {basketTypes.map((bt) => (
              <span
                key={bt.id}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '3px 11px',
                  borderRadius: 99,
                  fontSize: 13.5,
                  fontWeight: 700,
                  background: `${bt.colorHex}16`,
                  color: bt.colorHex,
                  border: `1px solid ${bt.colorHex}44`,
                }}
              >
                <span style={{ width: 8, height: 8, borderRadius: 99, background: bt.colorHex }} />
                <span>{bt.name}</span>
                <span style={{ opacity: 0.7, fontSize: 11.5 }}>({bt.code})</span>
              </span>
            ))}
          </div>
          {canManageBasketTypes && (
            <button
              type="button"
              className="hist-clear-btn"
              onClick={openBasketTypesModal}
              style={{ color: '#1d4ed8', borderColor: '#bfdbfe', background: '#eff6ff' }}
            >
              ✏️ เพิ่ม แก้ไข และลบประเภทที่สามารถกำหนดได้เอง
            </button>
          )}
        </div>
      )}

      <div className="dash-wh-grid">
        {visibleWarehouses.map((w) => {
          const theme = resolveWarehouseTheme(w.colorHex);
          return (
            <div
              key={w.id}
              role="button"
              tabIndex={0}
              className="dash-wh-card"
              onClick={() => {
                setSelectedTypeId(basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID);
                setModalWhId(w.id);
                setWt('base');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setSelectedTypeId(basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID);
                  setModalWhId(w.id);
                  setWt('base');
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
                  <b>{w.total.toLocaleString('en-US')}</b>
                </div>
                <DashWarehouseCratesSvg variant={theme.crates} />
              </div>

              <div className="dash-wh-legend" style={{ marginBottom: 8 }}>
                {BUCKETS.map((b) => (
                  <span key={b} className="dash-wh-legend-item">
                    <DashLegendIconSvg kind={b} size={17} />
                    <span>
                      {cardBucketLabels[b]} <b>{w[b].toLocaleString('en-US')}</b>
                    </span>
                  </span>
                ))}
              </div>

              <div className="whset-card-foot">
                <span className="admin-card-pill">⚙️ ตั้งค่า / ดูประวัติ</span>
                <button
                  type="button"
                  className="whset-quick-adj-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setSelectedTypeId(basketTypes[0]?.id || DEFAULT_BASKET_TYPE_ID);
                    setModalWhId(w.id);
                    setWt('adj');
                  }}
                >
                  ✏️ แก้ไขตัวเลข
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Basket Types Management Modal */}
      {canManageBasketTypes && btModalOpen && (
        <Modal
          title="🧺 จัดการประเภทวัสดุ"
          color="linear-gradient(135deg, #1d4ed8, #1e3a8a)"
          maxWidth="720px"
          onClose={() => {
            if (busy) return;
            setBtModalOpen(false);
            setDelBtTarget(null);
            setDelBtReason('');
          }}
        >
          <div className="muted" style={{ marginBottom: 10 }}>
            เพิ่ม แก้ไขชื่อ/รหัส/สี หรือปิดใช้งานประเภทที่สามารถกำหนดได้เอง —
            สต๊อกและการเบิก-ส่ง-รับจะแยกตามแต่ละประเภทโดยอัตโนมัติ
          </div>

          <div className="card" style={{ boxShadow: 'none', background: '#f8fafc', marginBottom: 14, padding: 14 }}>
            <div style={{ fontWeight: 800, marginBottom: 8, color: '#0f172a' }}>＋ เพิ่มประเภทวัสดุใหม่</div>
            <div className="form" style={{ gridTemplateColumns: '2fr 1fr', gap: 10 }}>
              <div>
                <label>ชื่อประเภท</label>
                <input
                  value={btName}
                  onChange={(e) => setBtName(e.target.value)}
                  placeholder="เช่น ประเภทใหญ่ (น้ำเงิน) / ประเภทเล็ก"
                />
              </div>
              <div>
                <label>รหัสย่อ (ไม่บังคับ)</label>
                <input
                  value={btCode}
                  onChange={(e) => setBtCode(e.target.value.toUpperCase())}
                  placeholder="เช่น BIG / SML"
                />
              </div>
            </div>

            <details style={{ marginTop: 10 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13.5, fontWeight: 700, color: '#1e40af' }}>
                🏷️ กำหนดชื่อสถานะ 4 ช่องเฉพาะประเภทนี้ (ไม่บังคับ — เว้นว่างใช้ค่ากลาง)
              </summary>
              <div className="form" style={{ gridTemplateColumns: '1fr 1fr', gap: 8, marginTop: 8 }}>
                {BUCKETS.map((b) => (
                  <div key={b}>
                    <label style={{ fontSize: 12.5 }}>
                      {BUCKET_ICONS[b]} {globalBucketLabels[b]}
                    </label>
                    <input
                      value={btCustomLabels[b]}
                      maxLength={40}
                      onChange={(e) => setBtCustomLabels((prev) => ({ ...prev, [b]: e.target.value }))}
                      placeholder={`ค่ากลาง: ${globalBucketLabels[b]}`}
                    />
                  </div>
                ))}
              </div>
            </details>

            <div className="row sp" style={{ marginTop: 10, gap: 10, flexWrap: 'wrap' }}>
              <div className="row" style={{ gap: 6, alignItems: 'center' }}>
                <span className="muted" style={{ fontSize: 13 }}>
                  สีป้าย:
                </span>
                {BASKET_TYPE_PALETTE.map((col) => (
                  <button
                    key={col}
                    type="button"
                    aria-label={`เลือกสี ${col}`}
                    onClick={() => setBtColor(col)}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 99,
                      background: col,
                      border: btColor === col ? '3px solid #0f172a' : '2px solid #fff',
                      boxShadow: '0 1px 4px rgba(0,0,0,0.2)',
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                className="btn green sm"
                disabled={busy || !btName.trim()}
                onClick={() => void addBasketType()}
              >
                {busy ? 'กำลังบันทึก...' : '＋ เพิ่มประเภทวัสดุ'}
              </button>
            </div>
          </div>

          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>ประเภทวัสดุ</th>
                  <th>รหัส</th>
                  <th style={{ textAlign: 'center' }}>ยอดรวมในระบบ</th>
                  <th>สถานะ</th>
                  <th>จัดการ</th>
                </tr>
              </thead>
              <tbody>
                {btLoading ? (
                  <tr>
                    <td colSpan={5} className="muted" style={{ textAlign: 'center' }}>
                      กำลังโหลด...
                    </td>
                  </tr>
                ) : allBasketTypes.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="muted" style={{ textAlign: 'center' }}>
                      ไม่พบข้อมูลประเภท
                    </td>
                  </tr>
                ) : (
                  allBasketTypes.map((bt) => {
                    const isEditing = editBtId === bt.id;
                    return (
                      <tr key={bt.id} style={{ opacity: bt.isActive ? 1 : 0.65 }}>
                        <td>
                          {isEditing ? (
                            <div style={{ display: 'grid', gap: 6 }}>
                              <input
                                value={editBtName}
                                onChange={(e) => setEditBtName(e.target.value)}
                                style={{ width: '100%' }}
                              />
                              <div className="row" style={{ gap: 5 }}>
                                {BASKET_TYPE_PALETTE.map((col) => (
                                  <button
                                    key={col}
                                    type="button"
                                    onClick={() => setEditBtColor(col)}
                                    style={{
                                      width: 20,
                                      height: 20,
                                      borderRadius: 99,
                                      background: col,
                                      border: editBtColor === col ? '3px solid #0f172a' : '1px solid #fff',
                                      cursor: 'pointer',
                                      padding: 0,
                                    }}
                                  />
                                ))}
                              </div>
                            </div>
                          ) : (
                            <div>
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 700 }}>
                                <span
                                  style={{
                                    width: 11,
                                    height: 11,
                                    borderRadius: 99,
                                    background: bt.colorHex,
                                    display: 'inline-block',
                                  }}
                                />
                                <span>{bt.name}</span>
                              </span>
                              {hasCustomBucketLabels(bt) && (
                                <div style={{ fontSize: 11.5, color: '#2563eb', fontWeight: 700, marginTop: 2 }}>
                                  🏷️ ชื่อสถานะเฉพาะ:{' '}
                                  {BUCKETS.map(
                                    (b) => resolveTypeBucketLabels(bt, settings?.bucketLabels)[b],
                                  ).join(' / ')}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td>
                          {isEditing ? (
                            <input
                              value={editBtCode}
                              onChange={(e) => setEditBtCode(e.target.value.toUpperCase())}
                              style={{ width: 90 }}
                            />
                          ) : (
                            <code>{bt.code}</code>
                          )}
                        </td>
                        <td style={{ textAlign: 'center' }}>
                          <b>{(bt.totalInSystem ?? 0).toLocaleString('en-US')}</b>
                        </td>
                        <td>
                          <span
                            className="st"
                            style={{
                              background: bt.isActive ? '#dcfce7' : '#f1f5f9',
                              color: bt.isActive ? '#15803d' : '#64748b',
                            }}
                          >
                            {bt.isActive ? 'ใช้งาน' : 'ปิดใช้งาน'}
                          </span>
                        </td>
                        <td>
                          {isEditing ? (
                            <div className="row" style={{ gap: 6 }}>
                              <button
                                type="button"
                                className="hist-clear-btn"
                                style={{ background: '#16a34a', color: '#fff', borderColor: '#16a34a' }}
                                disabled={busy}
                                onClick={() => void saveEditBasketType(bt.id)}
                              >
                                ✓ บันทึก
                              </button>
                              <button
                                type="button"
                                className="hist-clear-btn"
                                disabled={busy}
                                onClick={() => setEditBtId(null)}
                              >
                                ยกเลิก
                              </button>
                            </div>
                          ) : (
                            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="hist-clear-btn"
                                style={{ color: '#1d4ed8', borderColor: '#bfdbfe', background: '#eff6ff' }}
                                disabled={busy}
                                onClick={() => openLabelsModal(bt.id)}
                              >
                                🏷️ ชื่อสถานะ
                              </button>
                              <button
                                type="button"
                                className="hist-clear-btn"
                                disabled={busy}
                                onClick={() => {
                                  setEditBtId(bt.id);
                                  setEditBtName(bt.name);
                                  setEditBtCode(bt.code);
                                  setEditBtColor(bt.colorHex);
                                }}
                              >
                                ✏️ แก้ไข
                              </button>
                              <button
                                type="button"
                                className="hist-clear-btn"
                                disabled={busy}
                                onClick={() => void toggleBasketTypeActive(bt)}
                              >
                                {bt.isActive ? 'ปิดใช้งาน' : 'เปิดใช้งาน'}
                              </button>
                              {(bt.totalInSystem ?? 0) === 0 && bt.id !== DEFAULT_BASKET_TYPE_ID && (
                                <button
                                  type="button"
                                  className="hist-clear-btn"
                                  style={{ color: '#b91c1c', borderColor: '#fecaca', background: '#fff5f5' }}
                                  disabled={busy}
                                  onClick={() => void deleteBasketType(bt)}
                                >
                                  ลบ
                                </button>
                              )}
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
          {delBtTarget && (
            <div
              className="card"
              style={{
                marginTop: 12,
                boxShadow: 'none',
                background: '#fff5f5',
                borderColor: '#fecaca',
                padding: 14,
              }}
            >
              <div style={{ fontWeight: 800, color: '#b91c1c', marginBottom: 6 }}>
                🗑️ ยืนยันลบประเภทวัสดุถาวร: {delBtTarget.name} ({delBtTarget.code})
              </div>
              <div className="muted" style={{ fontSize: 13, marginBottom: 10 }}>
                ต้องมียอดคงเหลือ 0 และไม่มีงานค้าง หากมีประวัติเดิมระบบจะลบประวัติของประเภทนี้ออกและบันทึกเหตุผลใน Audit Log
              </div>
              <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                <input
                  value={delBtReason}
                  onChange={(e) => setDelBtReason(e.target.value)}
                  placeholder="ระบุเหตุผลในการลบ (จำเป็น) เช่น สร้างประเภทซ้ำ / ยกเลิกรายการ"
                  style={{ flex: '1 1 260px' }}
                />
                <button
                  type="button"
                  className="btn red sm"
                  disabled={busy || !delBtReason.trim()}
                  onClick={() => void confirmAdminDeleteBasketType()}
                >
                  {busy ? 'กำลังลบ...' : '✓ ยืนยันลบถาวร'}
                </button>
                <button
                  type="button"
                  className="btn sec sm"
                  disabled={busy}
                  onClick={() => setDelBtTarget(null)}
                >
                  ยกเลิก
                </button>
              </div>
            </div>
          )}
        </Modal>
      )}

      {/* Inactive Warehouses Modal (Admin) */}
      {user.role === 'admin' && inactiveModalOpen && (
        <Modal
          title="📦 คลังสินค้าที่ปิดใช้งาน"
          color="linear-gradient(135deg, #475569, #334155)"
          maxWidth="620px"
          onClose={() => !busy && setInactiveModalOpen(false)}
        >
          <div className="muted" style={{ marginBottom: 12 }}>
            คลังที่ถูกปิดใช้งานจะถูกซ่อนจากทุกหน้าจอโดยเก็บประวัติการเคลื่อนไหวและงานขนส่งย้อนหลังไว้ครบ ·
            กด <b>เปิดใช้งานอีกครั้ง</b> เพื่อนำกลับมาใช้งานได้ทันที
          </div>
          {inactiveLoading ? (
            <div className="muted" style={{ textAlign: 'center', padding: 16 }}>
              กำลังโหลดข้อมูล...
            </div>
          ) : inactiveList.length === 0 ? (
            <div className="card muted" style={{ boxShadow: 'none', textAlign: 'center', background: '#f8fafc' }}>
              ยังไม่มีคลังที่ถูกปิดใช้งานในระบบ
            </div>
          ) : (
            <div className="grid" style={{ gap: 10 }}>
              {inactiveList.map((w) => (
                <div
                  key={w.id}
                  className="card row sp"
                  style={{ boxShadow: 'none', padding: '12px 14px', background: '#f8fafc', gap: 10 }}
                >
                  <div>
                    <div style={{ fontWeight: 800, fontSize: 16, color: '#0f172a' }}>{w.name}</div>
                    <div className="muted" style={{ fontSize: 12.5 }}>
                      รหัส: <code>{w.id}</code> · สถานะ: ปิดใช้งานอยู่
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn green sm"
                    disabled={busy}
                    onClick={() => void reactivateWh(w)}
                  >
                    ↩ เปิดใช้งานอีกครั้ง
                  </button>
                </div>
              ))}
            </div>
          )}
        </Modal>
      )}

      {/* Add Warehouse Modal */}
      {!isBranchManager && modalWhId === 'new' && (
        <Modal title="＋ เพิ่มคลังใหม่" color={newWhColor} onClose={() => !busy && setModalWhId(null)}>
          <div className="form" style={{ gridTemplateColumns: '1fr', gap: 10 }}>
            <div>
              <label>ชื่อคลัง</label>
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                placeholder="เช่น คลังเชียงใหม่"
              />
            </div>
            <div>
              <label>สีการ์ดคลังสินค้า</label>
              <div className="wh-color-row" style={{ marginTop: 4 }}>
                {WAREHOUSE_PALETTE.map((col) => (
                  <button
                    key={col}
                    type="button"
                    aria-label={`เลือกสีคลัง ${col}`}
                    className="wh-color-swatch"
                    onClick={() => setNewWhColor(col)}
                    style={{
                      background: col,
                      border:
                        newWhColor.toLowerCase() === col.toLowerCase()
                          ? '3px solid #0f172a'
                          : '2px solid #cbd5e1',
                    }}
                  />
                ))}
                <input
                  type="color"
                  aria-label="เลือกสีคลังกำหนดเอง"
                  value={newWhColor}
                  onChange={(e) => setNewWhColor(e.target.value)}
                  style={{ width: 40, height: 30, padding: 2, borderRadius: 8, cursor: 'pointer' }}
                />
              </div>
            </div>
            {basketTypes.length > 1 && (
              <div>
                <label>ประเภทตั้งต้น</label>
                <select value={newWhTypeId} onChange={(e) => setNewWhTypeId(e.target.value)}>
                  {basketTypes.map((bt) => (
                    <option key={bt.id} value={bt.id}>
                      {bt.name} ({bt.code})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label>ยอดตั้งต้น ({newWhTypeLabels.empty})</label>
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                aria-label="จำนวนยอดตั้งต้น"
                value={newQtyDraft}
                onKeyDown={blockNonDigitKey}
                onChange={(e) => {
                  const cleaned = sanitizeIntDraft(e.target.value, 0);
                  setNewQtyDraft(cleaned);
                  setNewQty(cleaned === '' ? 0 : Math.floor(Number(cleaned)));
                }}
                onBlur={() => {
                  if (newQtyDraft === '') {
                    setNewQtyDraft('0');
                    setNewQty(0);
                  }
                }}
              />
            </div>
          </div>
          <button
            type="button"
            className="btn green"
            style={{ marginTop: 16 }}
            disabled={busy}
            onClick={() => void addWarehouse()}
          >
            + เพิ่มคลัง
          </button>
        </Modal>
      )}

      {/* Warehouse Settings / Adjustment Modal */}
      {editWh && (
        <Modal
          title={
            <div className="row" style={{ flexWrap: 'nowrap', width: '100%' }}>
              <input
                value={renameVal}
                onChange={(e) => setRenameVal(e.target.value)}
                aria-label="ชื่อคลังสินค้า"
                style={{
                  fontSize: 20,
                  fontWeight: 800,
                  flex: 1,
                  minWidth: 0,
                  background: 'rgba(255,255,255,0.18)',
                  color: '#fff',
                  borderColor: 'rgba(255,255,255,0.5)',
                }}
              />
              <button
                type="button"
                className="btn sm"
                style={{ background: '#fff', color: editWhColor || editWh.colorHex }}
                disabled={busy}
                onClick={() => void saveWarehouseInfo()}
              >
                💾 บันทึกชื่อ/สี
              </button>
            </div>
          }
          color={editWhColor || editWh.colorHex}
          maxWidth="680px"
          onClose={() => !busy && setModalWhId(null)}
        >
          <div className="row sp" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
            <div className="muted">
              รวมทุกประเภทในคลัง <b>{editWh.total.toLocaleString('en-US')}</b>
            </div>
            <div className="wh-color-row">
              <span style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>🎨 สีคลัง:</span>
              {WAREHOUSE_PALETTE.map((col) => (
                <button
                  key={col}
                  type="button"
                  aria-label={`เปลี่ยนสีคลังเป็น ${col}`}
                  className="wh-color-swatch"
                  onClick={() => setEditWhColor(col)}
                  style={{
                    width: 24,
                    height: 24,
                    background: col,
                    border:
                      editWhColor.toLowerCase() === col.toLowerCase()
                        ? '3px solid #0f172a'
                        : '2px solid #cbd5e1',
                  }}
                />
              ))}
              <input
                type="color"
                aria-label="กำหนดสีคลังเอง"
                value={editWhColor}
                onChange={(e) => setEditWhColor(e.target.value)}
                style={{ width: 34, height: 26, padding: 1, borderRadius: 6, cursor: 'pointer' }}
              />
              {editWhColor.toLowerCase() !== editWh.colorHex.toLowerCase() && (
                <button
                  type="button"
                  className="btn sm"
                  disabled={busy}
                  onClick={() => void saveWarehouseInfo()}
                >
                  บันทึกสี
                </button>
              )}
            </div>
          </div>

          {basketTypes.length > 0 && (
            <div
              className="row"
              style={{
                gap: 6,
                flexWrap: 'wrap',
                marginBottom: 10,
                padding: '8px 10px',
                borderRadius: 12,
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
              }}
            >
              <span style={{ fontSize: 13.5, fontWeight: 700, color: '#334155', marginRight: 4 }}>
                🧺 ประเภทวัสดุ:
              </span>
              {basketTypes.map((bt) => {
                const row = editWh.byType?.find((r) => r.basketTypeId === bt.id);
                const on = selectedTypeId === bt.id;
                return (
                  <button
                    key={bt.id}
                    type="button"
                    className={`hist-tab-pill${on ? ' active' : ''}`}
                    style={
                      on
                        ? { background: bt.colorHex, borderColor: bt.colorHex, color: '#fff', padding: '5px 12px' }
                        : { padding: '5px 12px' }
                    }
                    onClick={() => setSelectedTypeId(bt.id)}
                  >
                    <span>{bt.name}</span>
                    <span style={{ opacity: 0.85, fontSize: 12 }}>({row?.total ?? 0})</span>
                  </button>
                );
              })}
              {canManageBasketTypes && activeBtObj && (
                <button
                  type="button"
                  className="hist-clear-btn"
                  style={{
                    marginLeft: 'auto',
                    color: '#1d4ed8',
                    borderColor: '#bfdbfe',
                    background: '#eff6ff',
                    fontSize: 12.5,
                    padding: '4px 10px',
                  }}
                  onClick={() => openLabelsModal(activeBtObj.id)}
                >
                  🏷️ แก้ชื่อสถานะ
                </button>
              )}
            </div>
          )}

          <div className="hist-tabs-group" style={{ marginBottom: 12 }}>
            {(
              [
                ['base', '📋 ตัวตั้งต้น'],
                ['move', '⇄ ย้ายสถานะ'],
                ['adj', '✏️ ปรับปรุงยอดวัสดุ'],
                ['hist', '🕘 ประวัติการปรับปรุง'],
              ] as const
            ).map(([k, l]) => (
              <button
                type="button"
                key={k}
                className={`hist-tab-pill${wt === k ? ' active' : ''}`}
                onClick={() => setWt(k)}
              >
                {l}
              </button>
            ))}
          </div>

          {wt === 'move' && (
            <div>
              <div className="ok" style={{ marginBottom: 12, textAlign: 'left', fontSize: 14.5 }}>
                ⇄ ย้ายระหว่างสถานะภายใน <b>{editWh.name}</b> ({activeTypeName}) — ยอดรวมคลัง{' '}
                <b>{curTypeTotal} หน่วย</b> จะคงเดิม 100%
              </div>

              <div className="form" style={{ gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div>
                  <label>จากสถานะ (ต้นทาง)</label>
                  <select
                    aria-label="สถานะต้นทางที่จะย้ายออก"
                    value={moveFrom}
                    onChange={(e) => {
                      const nextFrom = e.target.value as Bucket;
                      setMoveFrom(nextFrom);
                      if (nextFrom === moveTo) {
                        const fallbackTo = BUCKETS.find((b) => b !== nextFrom) || 'empty';
                        setMoveTo(fallbackTo);
                      }
                      const cap = Math.max(1, curTypeCounts[nextFrom]);
                      const nextQ = Math.min(moveQty, cap);
                      setMoveQty(nextQ);
                      setMoveQtyDraft(String(nextQ));
                    }}
                  >
                    {BUCKETS.map((b) => (
                      <option key={b} value={b}>
                        {BUCKET_ICONS[b]} {activeTypeLabels[b]} ({curTypeCounts[b]} หน่วย)
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label>ไปยังสถานะ (ปลายทาง)</label>
                  <select
                    aria-label="สถานะปลายทางที่จะย้ายเข้า"
                    value={moveTo}
                    onChange={(e) => setMoveTo(e.target.value as Bucket)}
                  >
                    {BUCKETS.filter((b) => b !== moveFrom).map((b) => (
                      <option key={b} value={b}>
                        {BUCKET_ICONS[b]} {activeTypeLabels[b]} ({curTypeCounts[b]} หน่วย)
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="card" style={{ boxShadow: 'none', background: '#f8fafc', marginTop: 12, padding: '12px 14px' }}>
                <div className="row sp" style={{ marginBottom: 8 }}>
                  <span style={{ fontWeight: 800 }}>
                    จำนวนที่ย้าย ({activeTypeLabels[moveFrom]} มี {curTypeCounts[moveFrom]} หน่วย)
                  </span>
                  <span className="muted">คงเดิม {curTypeTotal} หน่วย</span>
                </div>
                <div className="stepper" style={{ margin: '4px 0 8px' }}>
                  <button
                    type="button"
                    disabled={moveQty <= 1}
                    onClick={() => {
                      const next = Math.max(1, moveQty - 1);
                      setMoveQty(next);
                      setMoveQtyDraft(String(next));
                    }}
                    aria-label="ลดจำนวนย้ายสถานะ"
                  >
                    −
                  </button>
                  <div className="n">
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      aria-label="จำนวนที่ต้องการย้ายสถานะ"
                      className="stepper-input"
                      value={moveQtyDraft}
                      onKeyDown={blockNonDigitKey}
                      onChange={(e) => {
                        const cleaned = sanitizeIntDraft(e.target.value, 1);
                        setMoveQtyDraft(cleaned);
                        if (!cleaned) return;
                        const cap = Math.max(1, curTypeCounts[moveFrom]);
                        const clamped = Math.min(cap, Math.max(1, Math.floor(Number(cleaned))));
                        setMoveQty(clamped);
                        if (String(clamped) !== cleaned) setMoveQtyDraft(String(clamped));
                      }}
                      onBlur={() => {
                        if (!moveQtyDraft) {
                          setMoveQty(1);
                          setMoveQtyDraft('1');
                        }
                      }}
                    />
                    <small>ใบ</small>
                  </div>
                  <button
                    type="button"
                    disabled={curTypeCounts[moveFrom] <= 0 || moveQty >= curTypeCounts[moveFrom]}
                    onClick={() => {
                      const next = Math.min(Math.max(1, curTypeCounts[moveFrom]), moveQty + 1);
                      setMoveQty(next);
                      setMoveQtyDraft(String(next));
                    }}
                    aria-label="เพิ่มจำนวนย้ายสถานะ"
                  >
                    +
                  </button>
                </div>
                <input
                  value={moveNote}
                  onChange={(e) => setMoveNote(e.target.value)}
                  placeholder="หมายเหตุ (ถ้ามี) เช่น ผ่านการทำความสะอาดพร้อมใช้งาน / คัดแยกวัสดุชำรุด"
                  style={{ width: '100%' }}
                />
              </div>

              <button
                type="button"
                className="btn green"
                style={{ marginTop: 12 }}
                disabled={
                  busy ||
                  moveFrom === moveTo ||
                  curTypeCounts[moveFrom] <= 0 ||
                  moveQty < 1 ||
                  moveQty > curTypeCounts[moveFrom]
                }
                onClick={() => void executeMove()}
              >
                {busy
                  ? 'กำลังบันทึก...'
                  : curTypeCounts[moveFrom] <= 0
                    ? `ไม่มีในช่อง "${activeTypeLabels[moveFrom]}"`
                    : `⇄ ย้ายจำนวน ${moveQty} หน่วย (จากสถานะ${activeTypeLabels[moveFrom]}เป็นสถานะ${activeTypeLabels[moveTo]})`}
              </button>
            </div>
          )}

          {wt === 'base' && (
            <div>
              <div className="muted" style={{ marginBottom: 8 }}>
                ตัวตั้งต้น ({activeTypeName}) = ยอดในระบบตอนนี้ (ก่อนปรับปรุง)
              </div>
              <div className="grid g2">
                {BUCKETS.map((b) => (
                  <div
                    key={b}
                    style={{
                      background: BUCKET_BG[b],
                      borderLeft: `8px solid ${BUCKET_COLORS[b]}`,
                      borderRadius: 14,
                      padding: '12px 14px',
                    }}
                  >
                    <div style={{ fontWeight: 700, color: b === 'empty' ? '#0369a1' : BUCKET_COLORS[b] }}>
                      {BUCKET_ICONS[b]} {activeTypeLabels[b]}
                    </div>
                    <div style={{ fontSize: 34, fontWeight: 800, color: '#0f172a' }}>
                      {curTypeCounts[b]}
                    </div>
                  </div>
                ))}
              </div>
              <div className="card" style={{ boxShadow: 'none', margin: '12px 0 0', padding: '12px 14px' }}>
                รวมประเภท {activeTypeName} ในคลัง <b style={{ fontSize: 22 }}>{curTypeTotal}</b> หน่วย
                <div className="muted">
                  {reports[0]
                    ? `ปรับปรุงล่าสุด ${formatThaiTime(reports[0].createdAt)} โดย ${reports[0].actorName}`
                    : 'ยังไม่เคยปรับปรุงยอดวัสดุประเภทนี้'}
                </div>
              </div>
              <button type="button" className="btn" style={{ marginTop: 12 }} onClick={() => setWt('adj')}>
                ✏️ ไปปรับปรุงยอดวัสดุ ({activeTypeName})
              </button>
            </div>
          )}

          {wt === 'adj' && (
            <div>
              <div className="muted" style={{ marginBottom: 6 }}>
                ปรับยอด <b>{activeTypeName}</b> — กรอกยอดที่นับได้จริงของแต่ละช่อง และใส่หมายเหตุได้ (ไม่บังคับ)
                แล้วกด "บันทึกข้อมูล"
              </div>
              {BUCKETS.map((b) => {
                const before = curTypeCounts[b];
                const d = afterMap[b] - before;
                return (
                  <div
                    key={b}
                    style={{
                      margin: '10px 0',
                      background: BUCKET_BG[b],
                      borderLeft: `8px solid ${BUCKET_COLORS[b]}`,
                      borderRadius: 14,
                      padding: '10px 12px',
                    }}
                  >
                    <div
                      style={{
                        fontSize: 18,
                        fontWeight: 700,
                        color: b === 'empty' ? '#0369a1' : BUCKET_COLORS[b],
                      }}
                    >
                      {BUCKET_ICONS[b]} {activeTypeLabels[b]}
                    </div>
                    <div className="row" style={{ gap: 10, marginTop: 6, alignItems: 'center' }}>
                      <div style={{ textAlign: 'center', minWidth: 70 }}>
                        <div className="muted" style={{ fontSize: 12 }}>
                          ตัวตั้งต้น
                        </div>
                        <div style={{ fontSize: 26, fontWeight: 800, color: '#334155' }}>{before}</div>
                      </div>
                      <div style={{ fontSize: 22, color: '#64748b' }}>→</div>
                      <div style={{ textAlign: 'center' }}>
                        <div className="muted" style={{ fontSize: 12 }}>
                          ปรับปรุง (นับจริง)
                        </div>
                        <div className="stepper" style={{ margin: 0, gap: 5 }}>
                          <button
                            type="button"
                            style={{
                              width: 44,
                              height: 44,
                              fontSize: 26,
                              borderRadius: 12,
                              background: '#fff',
                              color: BUCKET_COLORS[b],
                              border: `2px solid ${BUCKET_COLORS[b]}`,
                            }}
                            onClick={() => {
                              const next = Math.max(0, afterMap[b] - 1);
                              setAfterMap((m) => ({ ...m, [b]: next }));
                              setAfterDraftMap((m) => ({ ...m, [b]: String(next) }));
                            }}
                          >
                            −
                          </button>
                          <input
                            type="text"
                            inputMode="numeric"
                            pattern="[0-9]*"
                            aria-label={`ยอดปรับปรุง ${activeTypeLabels[b]}`}
                            value={afterDraftMap[b]}
                            onKeyDown={blockNonDigitKey}
                            onChange={(e) => {
                              const cleaned = sanitizeIntDraft(e.target.value, 0);
                              setAfterDraftMap((m) => ({ ...m, [b]: cleaned }));
                              setAfterMap((m) => ({
                                ...m,
                                [b]: cleaned === '' ? 0 : Math.max(0, Math.floor(Number(cleaned))),
                              }));
                            }}
                            onBlur={() => {
                              if (afterDraftMap[b] === '') {
                                setAfterDraftMap((m) => ({ ...m, [b]: '0' }));
                                setAfterMap((m) => ({ ...m, [b]: 0 }));
                              }
                            }}
                            style={{ width: 76, padding: '8px 4px', fontSize: 22, fontWeight: 800, textAlign: 'center' }}
                          />
                          <button
                            type="button"
                            style={{
                              width: 44,
                              height: 44,
                              fontSize: 26,
                              borderRadius: 12,
                              background: '#fff',
                              color: BUCKET_COLORS[b],
                              border: `2px solid ${BUCKET_COLORS[b]}`,
                            }}
                            onClick={() => {
                              const next = afterMap[b] + 1;
                              setAfterMap((m) => ({ ...m, [b]: next }));
                              setAfterDraftMap((m) => ({ ...m, [b]: String(next) }));
                            }}
                          >
                            +
                          </button>
                        </div>
                      </div>
                      <div style={{ textAlign: 'center', minWidth: 76 }}>
                        <div className="muted" style={{ fontSize: 12 }}>
                          ส่วนต่าง
                        </div>
                        {d < 0 ? (
                          <span className="st" style={{ background: '#dc2626', color: '#fff' }}>
                            หาย {-d}
                          </span>
                        ) : d > 0 ? (
                          <span className="st" style={{ background: '#16a34a', color: '#fff' }}>
                            เพิ่ม +{d}
                          </span>
                        ) : (
                          <span className="muted">ไม่เปลี่ยน</span>
                        )}
                      </div>
                    </div>
                    <input
                      value={notesMap[b]}
                      onChange={(e) => setNotesMap((m) => ({ ...m, [b]: e.target.value }))}
                      placeholder={`หมายเหตุ (${totalChanged && d !== 0 ? 'จำเป็นเมื่อยอดรวมเปลี่ยน' : 'ไม่บังคับ'}): ${PLACEHOLDERS[b]}`}
                      style={{
                        width: '100%',
                        marginTop: 8,
                        background: '#fff',
                        borderColor: totalChanged && d !== 0 && !notesMap[b].trim() ? '#f59e0b' : undefined,
                      }}
                    />
                  </div>
                );
              })}

              {adjStale && (
                <div
                  className="warn"
                  style={{
                    marginTop: 10,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <span>
                    ⚠️ ยอดสต๊อกในคลังถูกอัปเดตระหว่างกำลังกรอก (ป้องกันการบันทึกทับยอดใหม่)
                    กรุณารีโหลดยอดล่าสุดก่อนบันทึก
                  </span>
                  <button
                    type="button"
                    className="btn sec sm"
                    disabled={busy}
                    onClick={() => setAdjReloadKey((k) => k + 1)}
                  >
                    ↻ โหลดยอดล่าสุด
                  </button>
                </div>
              )}

              {hasChanges && (
                <div
                  className="card"
                  style={{
                    boxShadow: 'none',
                    padding: '10px 14px',
                    margin: '10px 0 0',
                    background: '#fff7d6',
                    borderColor: '#f4d35e',
                  }}
                >
                  สรุป ({activeTypeName}): <b style={{ color: '#b91c1c' }}>หายรวม {lostSum}</b> ·{' '}
                  <b style={{ color: '#15803d' }}>เพิ่มรวม {addSum}</b>
                  {totalChanged && !hasNoteForChanged && (
                    <div style={{ marginTop: 6, color: '#991b1b', fontWeight: 700, fontSize: 13.5 }}>
                      ⚠️ ยอดรวมคลังเปลี่ยน ({curTypeTotal} เป็น {curTypeTotal - lostSum + addSum} หน่วย)
                      กรุณาระบุหมายเหตุ/เหตุผลในช่องที่ปรับอย่างน้อย 1 ช่องก่อนบันทึก
                      (หากต้องการเปลี่ยนเฉพาะสถานะโดยยอดรวมเท่าเดิม ให้ใช้แท็บ "⇄ ย้ายสถานะ")
                    </div>
                  )}
                </div>
              )}
              <button
                type="button"
                className="btn green"
                style={{ marginTop: 12 }}
                disabled={busy || adjStale || !hasChanges || (totalChanged && !hasNoteForChanged)}
                onClick={() => void saveAdj()}
              >
                {busy ? 'กำลังบันทึก...' : '💾 บันทึกข้อมูล'}
              </button>
              {!hasChanges && (
                <div className="muted" style={{ marginTop: 8 }}>
                  กด − / + หรือพิมพ์ยอดนับจริงในช่องที่ต้องการปรับ
                </div>
              )}
            </div>
          )}

          {wt === 'hist' && (
            <div>
              <div
                className="card"
                style={{
                  boxShadow: 'none',
                  padding: '10px 14px',
                  margin: '0 0 10px',
                  background: '#fff7d6',
                  borderColor: '#f4d35e',
                }}
              >
                ตลอดประวัติ ({activeTypeName}):{' '}
                <b style={{ color: '#b91c1c' }}>
                  หายรวม {reports.reduce((s, r) => s + r.totalLost, 0)} หน่วย
                </b>{' '}
                ·{' '}
                <b style={{ color: '#15803d' }}>
                  เพิ่มรวม {reports.reduce((s, r) => s + r.totalAdded, 0)} หน่วย
                </b>{' '}
                · {reports.length} รายงาน
              </div>
              <div className="muted" style={{ marginBottom: 6 }}>
                แตะ <b>วันที่</b> เพื่อเปิดรายงานการปรับปรุงฉบับเต็ม และส่งออกได้
              </div>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>วันที่ปรับปรุง</th>
                      <th>ผู้ปรับ</th>
                      <th>รวมก่อน</th>
                      <th>รวมหลัง</th>
                      <th>ผล</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reportsLoading ? (
                      <tr>
                        <td colSpan={5} className="muted">
                          กำลังโหลดประวัติการปรับปรุง...
                        </td>
                      </tr>
                    ) : reportsError ? (
                      <tr>
                        <td colSpan={5} style={{ color: '#b91c1c' }}>
                          โหลดประวัติไม่สำเร็จ{' '}
                          <button
                            type="button"
                            className="btn sec sm"
                            style={{ marginLeft: 8, padding: '2px 10px' }}
                            onClick={() => setAdjReloadKey((k) => k + 1)}
                          >
                            ↻ โหลดซ้ำ
                          </button>
                        </td>
                      </tr>
                    ) : reports.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="muted">
                          ยังไม่มีรายงานการปรับปรุงสำหรับประเภทนี้
                        </td>
                      </tr>
                    ) : (
                      reports.map((rep) => (
                        <tr key={rep.id}>
                          <td>
                            <button
                              type="button"
                              onClick={() => setViewReport(rep)}
                              style={{
                                background: 'none',
                                border: 0,
                                padding: 0,
                                fontWeight: 800,
                                color: 'var(--blue)',
                                cursor: 'pointer',
                                textDecoration: 'underline',
                              }}
                            >
                              {formatThaiTime(rep.createdAt)}
                            </button>
                          </td>
                          <td>{rep.actorName}</td>
                          <td>
                            <b>{rep.totalBefore}</b>
                          </td>
                          <td>
                            <b>{rep.totalAfter}</b>
                          </td>
                          <td>
                            {rep.totalLost > 0 && (
                              <span
                                className="st"
                                style={{ background: '#dc2626', color: '#fff', marginRight: 4 }}
                              >
                                หาย {rep.totalLost}
                              </span>
                            )}
                            {rep.totalAdded > 0 && (
                              <span className="st" style={{ background: '#16a34a', color: '#fff' }}>
                                เพิ่ม +{rep.totalAdded}
                              </span>
                            )}
                            {rep.totalLost === 0 && rep.totalAdded === 0 && (
                              <span className="muted">ไม่เปลี่ยน</span>
                            )}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {user.role === 'admin' && (
            <div
              style={{
                marginTop: 18,
                padding: '12px 14px',
                borderRadius: 12,
                border: '1.5px solid #fecaca',
                background: '#fff5f5',
              }}
            >
              <div style={{ fontWeight: 800, color: '#b91c1c', marginBottom: 4 }}>ปิดใช้งานคลังนี้</div>
              <div className="muted" style={{ fontSize: 13.5, marginBottom: 10 }}>
                ทำได้เมื่อยอดทุกประเภทเป็น 0, ไม่มีงานขนส่งค้าง และไม่มีผู้ใช้ผูกกับคลังนี้ — ประวัติทั้งหมดยังถูกเก็บไว้
              </div>
              <button
                type="button"
                className="btn red sm"
                disabled={busy}
                onClick={() => void deactivateWh()}
              >
                ปิดใช้งานคลัง
              </button>
            </div>
          )}
        </Modal>
      )}

      {/* Adjustment Report Modal */}
      {viewReport && (
        <Modal
          title="📄 รายงานการปรับปรุงยอดวัสดุ"
          color="#334155"
          maxWidth="720px"
          onClose={() => setViewReport(null)}
        >
          <div style={{ fontSize: 20, fontWeight: 800 }}>
            {viewReport.warehouseName} · {viewReport.basketTypeName || viewReport.basketTypeId}
          </div>
          <div className="muted" style={{ marginBottom: 10 }}>
            วันที่ปรับปรุง {formatThaiTime(viewReport.createdAt)} · โดย {viewReport.actorName}
          </div>
          <div className="scroll">
            <table>
              <thead>
                <tr>
                  <th>สถานะ</th>
                  <th>ก่อน</th>
                  <th>หลัง</th>
                  <th>ผล</th>
                  <th>หมายเหตุ</th>
                </tr>
              </thead>
              <tbody>
                {viewReport.rows.map((r) => {
                  const d = r.after - r.before;
                  const rowLabels = getReportLabels(viewReport);
                  return (
                    <tr
                      key={r.bucket}
                      style={{ background: bwReport ? '#ffffff' : BUCKET_BG[r.bucket] }}
                    >
                      <td
                        style={{
                          borderLeft: bwReport ? '3px solid #000000' : `6px solid ${BUCKET_COLORS[r.bucket]}`,
                        }}
                      >
                        <b>
                          {!bwReport && `${BUCKET_ICONS[r.bucket]} `}
                          {rowLabels[r.bucket]}
                        </b>
                      </td>
                      <td>
                        <b>{r.before}</b>
                      </td>
                      <td>
                        <b>{r.after}</b>
                      </td>
                      <td>
                        {d < 0 ? (
                          <span
                            className="st"
                            style={{
                              background: bwReport ? '#ffffff' : '#dc2626',
                              color: bwReport ? '#000000' : '#fff',
                              border: bwReport ? '1px solid #000000' : undefined,
                            }}
                          >
                            หาย {-d}
                          </span>
                        ) : d > 0 ? (
                          <span
                            className="st"
                            style={{
                              background: bwReport ? '#f3f4f6' : '#16a34a',
                              color: bwReport ? '#000000' : '#fff',
                              border: bwReport ? '1px solid #000000' : undefined,
                            }}
                          >
                            เพิ่ม +{d}
                          </span>
                        ) : (
                          <span className="muted">ไม่เปลี่ยน</span>
                        )}
                      </td>
                      <td>{r.note || '-'}</td>
                    </tr>
                  );
                })}
                <tr style={{ background: bwReport ? '#f3f4f6' : '#dcf7e5' }}>
                  <td>
                    <b>รวม</b>
                  </td>
                  <td>
                    <b>{viewReport.totalBefore}</b>
                  </td>
                  <td>
                    <b>{viewReport.totalAfter}</b>
                  </td>
                  <td>
                    {viewReport.totalAfter < viewReport.totalBefore ? (
                      <span
                        className="st"
                        style={{
                          background: bwReport ? '#ffffff' : '#dc2626',
                          color: bwReport ? '#000000' : '#fff',
                          border: bwReport ? '1px solid #000000' : undefined,
                        }}
                      >
                        หาย {viewReport.totalBefore - viewReport.totalAfter}
                      </span>
                    ) : viewReport.totalAfter > viewReport.totalBefore ? (
                      <span
                        className="st"
                        style={{
                          background: bwReport ? '#f3f4f6' : '#16a34a',
                          color: bwReport ? '#000000' : '#fff',
                          border: bwReport ? '1px solid #000000' : undefined,
                        }}
                      >
                        เพิ่ม +{viewReport.totalAfter - viewReport.totalBefore}
                      </span>
                    ) : (
                      <span className="muted">ไม่เปลี่ยน</span>
                    )}
                  </td>
                  <td>
                    หายรวม {viewReport.totalLost} · เพิ่มรวม {viewReport.totalAdded}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div className="export-theme-row" style={{ marginTop: 12 }}>
            <span className="export-filter-lbl">🖨️ รูปแบบเอกสาร</span>
            <div className="export-theme-seg" role="group" aria-label="เลือกรูปแบบสีหรือขาวดำทางการ">
              <button
                type="button"
                className={`export-theme-btn${!bwReport ? ' active' : ''}`}
                onClick={() => setBwReport(false)}
              >
                🎨 สีมาตรฐาน
              </button>
              <button
                type="button"
                className={`export-theme-btn bw${bwReport ? ' active' : ''}`}
                onClick={() => setBwReport(true)}
              >
                🖨️ ขาวดำ (เอกสารทางการ)
              </button>
            </div>
          </div>

          <div className="row" style={{ marginTop: 12, gap: 8 }}>
            <button
              type="button"
              className="dash-pill-btn primary"
              onClick={() => void exportAdjustmentJpeg(viewReport, bwReport, getReportLabels(viewReport))}
            >
              🖼️ รูปภาพ (JPEG)
            </button>
            <button
              type="button"
              className="dash-pill-btn primary"
              style={{ background: 'linear-gradient(135deg, #22c55e, #15803d)' }}
              onClick={() => exportAdjustmentXlsx(viewReport, bwReport, getReportLabels(viewReport))}
            >
              📊 Excel (.xlsx)
            </button>
            <button
              type="button"
              className="dash-pill-btn primary"
              style={{ background: 'linear-gradient(135deg, #ef4444, #b91c1c)' }}
              onClick={() => void handlePrintAdj(viewReport, bwReport)}
            >
              📄 PDF / พิมพ์เอกสาร
            </button>
          </div>
        </Modal>
      )}

      {/* Bucket Labels Modal (Global + Per-Type) */}
      {canManageBasketTypes && labelModalOpen && (
        <Modal
          title="🏷️ ตั้งชื่อสถานะ (4 ช่อง)"
          color={scopedTypeObj ? scopedTypeObj.colorHex : 'linear-gradient(135deg, #2563eb, #1e40af)'}
          maxWidth="580px"
          onClose={() => !busy && setLabelModalOpen(false)}
        >
          <div style={{ marginBottom: 12 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: '#334155', marginBottom: 6 }}>
              เลือกขอบเขตที่ต้องการตั้งชื่อสถานะ:
            </div>
            <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
              <button
                type="button"
                className={`hist-tab-pill${labelsScope === 'global' ? ' active' : ''}`}
                style={{ padding: '5px 12px' }}
                onClick={() => selectLabelsScope('global')}
              >
                🌐 ค่ากลางทั้งระบบ
              </button>
              {allKnownTypes.map((bt) => {
                const on = labelsScope === bt.id;
                const hasCustom = hasCustomBucketLabels(bt);
                return (
                  <button
                    key={bt.id}
                    type="button"
                    className={`hist-tab-pill${on ? ' active' : ''}`}
                    style={
                      on
                        ? { background: bt.colorHex, borderColor: bt.colorHex, color: '#fff', padding: '5px 12px' }
                        : { padding: '5px 12px' }
                    }
                    onClick={() => selectLabelsScope(bt.id)}
                  >
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        borderRadius: 99,
                        background: on ? '#fff' : bt.colorHex,
                        display: 'inline-block',
                      }}
                    />
                    <span>{bt.name}</span>
                    {hasCustom && <span style={{ fontSize: 11, opacity: 0.9 }}>★</span>}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="muted" style={{ marginBottom: 10 }}>
            {scopedTypeObj ? (
              <>
                ตั้งชื่อสถานะทั้ง 4 ช่องเฉพาะ <b>{scopedTypeObj.name}</b> — ช่องที่เว้นว่างจะใช้ค่ากลางโดยอัตโนมัติ
                (อัปเดตทุกหน้าจอและรายงานทันที)
              </>
            ) : (
              'ปรับแก้ไขชื่อสถานะค่ากลางทั้ง 4 ช่องสำหรับทุกประเภทที่ไม่ได้ตั้งชื่อแยกเฉพาะ ระบบจะอัปเดตทั้งแดชบอร์ด ตั้งค่า รายงาน และใบพิมพ์ทันที'
            )}
          </div>

          <div className="form" style={{ gridTemplateColumns: '1fr', gap: 10 }}>
            {BUCKETS.map((b) => (
              <div key={b}>
                <label>
                  {BUCKET_ICONS[b]} ช่อง {scopedTypeObj ? globalBucketLabels[b] : DEFAULT_BUCKET_LABELS[b]}
                </label>
                <input
                  value={labelDraft[b]}
                  maxLength={40}
                  onChange={(e) => setLabelDraft((prev) => ({ ...prev, [b]: e.target.value }))}
                  placeholder={scopedTypeObj ? `ค่ากลาง: ${globalBucketLabels[b]}` : DEFAULT_BUCKET_LABELS[b]}
                />
              </div>
            ))}
          </div>

          <div className="row sp" style={{ marginTop: 14, gap: 8 }}>
            <button
              type="button"
              className="btn sec sm"
              disabled={busy}
              onClick={() => void saveBucketLabels(scopedTypeObj ? null : DEFAULT_BUCKET_LABELS)}
            >
              {scopedTypeObj ? '↩ ใช้ค่ากลาง' : '↩ คืนค่าเริ่มต้น'}
            </button>
            <button
              type="button"
              className="btn green sm"
              disabled={busy}
              onClick={() => void saveBucketLabels(labelDraft)}
            >
              {busy ? 'กำลังบันทึก...' : '💾 บันทึกชื่อสถานะ'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
