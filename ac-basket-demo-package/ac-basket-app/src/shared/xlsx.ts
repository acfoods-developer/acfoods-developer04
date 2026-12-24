import { zipSync, strToU8 } from 'fflate';

export interface XlsxCell {
  value: string | number;
  formula?: string;
  style?: XlsxStyleId;
}

export type XlsxStyleId =
  | 'default'
  | 'headerBlue'
  | 'titleBlue'
  | 'subtitleBar'
  | 'dateOrange'
  | 'totalGreen'
  | 'totalGreenNum'
  | 'totalGreenQtyDec'
  | 'totalGreenCur'
  | 'totalGreenPct'
  | 'totalGreenDiff'
  | 'inUseOrange'
  | 'emptySky'
  | 'damagedYellow'
  | 'destroyGray'
  | 'transitViolet'
  | 'reviewAmber'
  | 'headerLight'
  | 'bold'
  | 'center'
  | 'numCenter'
  | 'qtyDecCenter'
  | 'numRight'
  | 'currencyRight'
  | 'unitCostRight'
  | 'diffCenter'
  | 'pctCenter'
  | 'signature'
  | 'signatureBold';

interface StyleDef {
  id: XlsxStyleId;
  hex: string | null;
  bold: boolean;
  align: 'left' | 'center' | 'right';
  fontId?: number;
  borderId?: number;
  numFmtId?: number;
}

const STYLE_FILLS: StyleDef[] = [
  { id: 'default', hex: null, bold: false, align: 'left', borderId: 1 },
  { id: 'headerBlue', hex: 'FF1D4ED8', bold: true, align: 'center', fontId: 2, borderId: 3 },
  { id: 'titleBlue', hex: 'FF1E3A8A', bold: true, align: 'center', fontId: 3, borderId: 3 },
  { id: 'subtitleBar', hex: 'FFEFF6FF', bold: true, align: 'center', fontId: 1, borderId: 1 },
  { id: 'dateOrange', hex: 'FFDBEAFE', bold: true, align: 'center', fontId: 1, borderId: 1 },
  { id: 'totalGreen', hex: 'FFDCFCE7', bold: true, align: 'left', fontId: 4, borderId: 2 },
  { id: 'totalGreenNum', hex: 'FFDCFCE7', bold: true, align: 'center', fontId: 4, borderId: 2, numFmtId: 3 },
  { id: 'totalGreenQtyDec', hex: 'FFDCFCE7', bold: true, align: 'center', fontId: 4, borderId: 2, numFmtId: 166 },
  { id: 'totalGreenCur', hex: 'FFDCFCE7', bold: true, align: 'right', fontId: 4, borderId: 2, numFmtId: 4 },
  { id: 'totalGreenPct', hex: 'FFDCFCE7', bold: true, align: 'center', fontId: 4, borderId: 2, numFmtId: 164 },
  { id: 'totalGreenDiff', hex: 'FFDCFCE7', bold: true, align: 'center', fontId: 4, borderId: 2, numFmtId: 165 },
  { id: 'inUseOrange', hex: 'FFEFF6FF', bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'emptySky', hex: 'FFE0F2FE', bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'damagedYellow', hex: 'FFFEE2E2', bold: true, align: 'center', fontId: 5, borderId: 1, numFmtId: 3 },
  { id: 'destroyGray', hex: 'FFF1F5F9', bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'transitViolet', hex: 'FFEDE9FE', bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'reviewAmber', hex: 'FFFEF3C7', bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'headerLight', hex: 'FFDBEAFE', bold: true, align: 'center', fontId: 1, borderId: 1 },
  { id: 'bold', hex: null, bold: true, align: 'left', fontId: 1, borderId: 1 },
  { id: 'center', hex: null, bold: false, align: 'center', borderId: 1 },
  { id: 'numCenter', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'qtyDecCenter', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 166 },
  { id: 'numRight', hex: null, bold: false, align: 'right', borderId: 1, numFmtId: 3 },
  { id: 'currencyRight', hex: null, bold: false, align: 'right', borderId: 1, numFmtId: 4 },
  { id: 'unitCostRight', hex: null, bold: false, align: 'right', borderId: 1, numFmtId: 167 },
  { id: 'diffCenter', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 165 },
  { id: 'pctCenter', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 164 },
  { id: 'signature', hex: null, bold: false, align: 'center', borderId: 0 },
  { id: 'signatureBold', hex: null, bold: true, align: 'center', fontId: 1, borderId: 0 },
];

const MONO_STYLE_FILLS: StyleDef[] = [
  { id: 'default', hex: null, bold: false, align: 'left', borderId: 1 },
  { id: 'headerBlue', hex: 'FFE5E7EB', bold: true, align: 'center', fontId: 1, borderId: 3 },
  { id: 'titleBlue', hex: null, bold: true, align: 'center', fontId: 3, borderId: 3 },
  { id: 'subtitleBar', hex: 'FFF8FAFC', bold: true, align: 'center', fontId: 1, borderId: 1 },
  { id: 'dateOrange', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1 },
  { id: 'totalGreen', hex: 'FFF3F4F6', bold: true, align: 'left', fontId: 1, borderId: 2 },
  { id: 'totalGreenNum', hex: 'FFF3F4F6', bold: true, align: 'center', fontId: 1, borderId: 2, numFmtId: 3 },
  { id: 'totalGreenQtyDec', hex: 'FFF3F4F6', bold: true, align: 'center', fontId: 1, borderId: 2, numFmtId: 166 },
  { id: 'totalGreenCur', hex: 'FFF3F4F6', bold: true, align: 'right', fontId: 1, borderId: 2, numFmtId: 4 },
  { id: 'totalGreenPct', hex: 'FFF3F4F6', bold: true, align: 'center', fontId: 1, borderId: 2, numFmtId: 164 },
  { id: 'totalGreenDiff', hex: 'FFF3F4F6', bold: true, align: 'center', fontId: 1, borderId: 2, numFmtId: 165 },
  { id: 'inUseOrange', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'emptySky', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'damagedYellow', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'destroyGray', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'transitViolet', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'reviewAmber', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'headerLight', hex: 'FFE5E7EB', bold: true, align: 'center', fontId: 1, borderId: 1 },
  { id: 'bold', hex: null, bold: true, align: 'left', fontId: 1, borderId: 1 },
  { id: 'center', hex: null, bold: false, align: 'center', borderId: 1 },
  { id: 'numCenter', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 3 },
  { id: 'qtyDecCenter', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 166 },
  { id: 'numRight', hex: null, bold: false, align: 'right', borderId: 1, numFmtId: 3 },
  { id: 'currencyRight', hex: null, bold: false, align: 'right', borderId: 1, numFmtId: 4 },
  { id: 'unitCostRight', hex: null, bold: false, align: 'right', borderId: 1, numFmtId: 167 },
  { id: 'diffCenter', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 165 },
  { id: 'pctCenter', hex: null, bold: true, align: 'center', fontId: 1, borderId: 1, numFmtId: 164 },
  { id: 'signature', hex: null, bold: false, align: 'center', borderId: 0 },
  { id: 'signatureBold', hex: null, bold: true, align: 'center', fontId: 1, borderId: 0 },
];

export interface XlsxPageSetup {
  orientation?: 'portrait' | 'landscape';
  fitToWidth?: number;
  fitToHeight?: number;
  paperSize?: number; // 9 = A4
  printTitleRows?: number;
}

export interface XlsxSheetInput {
  name: string;
  colWidths?: number[];
  rowHeights?: Record<number, number>;
  rows: XlsxCell[][];
  merges?: { s: { r: number; c: number }; e: { r: number; c: number } }[];
  pageSetup?: XlsxPageSetup;
}

function escapeXml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sanitizeFormulaText(v: string): string {
  if (v === '-' || v === '--') return v;
  if (/^[\t\r\n ]*[=+\-@]/.test(v) || /^[\t\r\n]/.test(v)) {
    return "'" + v;
  }
  return v;
}

function colRef(index0: number): string {
  let n = index0 + 1;
  let s = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function styleIndex(id?: XlsxStyleId): number {
  const idx = STYLE_FILLS.findIndex((s) => s.id === (id ?? 'default'));
  return idx >= 0 ? idx : 0;
}

function buildStylesXml(monochrome = false): string {
  const palette = monochrome ? MONO_STYLE_FILLS : STYLE_FILLS;
  const uniqueColors = Array.from(new Set(palette.map((s) => s.hex).filter((x): x is string => Boolean(x))));
  const fillsXml = [
    '<fill><patternFill patternType="none"/></fill>',
    '<fill><patternFill patternType="gray125"/></fill>',
    ...uniqueColors.map((hex) => `<fill><patternFill patternType="solid"><fgColor rgb="${hex}"/></patternFill></fill>`),
  ].join('');

  const cellXfsXml = palette
    .map((st) => {
      const fontId = st.fontId !== undefined ? st.fontId : st.bold ? 1 : 0;
      const fillId = st.hex ? 2 + uniqueColors.indexOf(st.hex) : 0;
      const borderId = st.borderId ?? 1;
      const numFmtId = st.numFmtId ?? 0;
      return `<xf numFmtId="${numFmtId}" fontId="${fontId}" fillId="${fillId}" borderId="${borderId}" xfId="0" applyNumberFormat="${numFmtId > 0 ? 1 : 0}" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment horizontal="${st.align}" vertical="center" wrapText="1"/></xf>`;
    })
    .join('');

  const borderThinColor = monochrome ? 'FF000000' : 'FF94A3B8';
  const borderTotalColor = monochrome ? 'FF000000' : 'FF15803D';
  const borderHeadColor = monochrome ? 'FF000000' : 'FF1E3A8A';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <numFmts count="4">
    <numFmt numFmtId="164" formatCode="0.0%"/>
    <numFmt numFmtId="165" formatCode="+#,##0;-#,##0;0"/>
    <numFmt numFmtId="166" formatCode="#,##0.####"/>
    <numFmt numFmtId="167" formatCode="#,##0.00##"/>
  </numFmts>
  <fonts count="6">
    <font><sz val="16"/><color rgb="${monochrome ? 'FF000000' : 'FF0F172A'}"/><name val="TH Sarabun New"/></font>
    <font><b/><sz val="16"/><color rgb="${monochrome ? 'FF000000' : 'FF0F172A'}"/><name val="TH Sarabun New"/></font>
    <font><b/><sz val="16"/><color rgb="${monochrome ? 'FF000000' : 'FFFFFFFF'}"/><name val="TH Sarabun New"/></font>
    <font><b/><sz val="20"/><color rgb="${monochrome ? 'FF000000' : 'FFFFFFFF'}"/><name val="TH Sarabun New"/></font>
    <font><b/><sz val="16"/><color rgb="${monochrome ? 'FF000000' : 'FF14532D'}"/><name val="TH Sarabun New"/></font>
    <font><b/><sz val="16"/><color rgb="${monochrome ? 'FF000000' : 'FFB91C1C'}"/><name val="TH Sarabun New"/></font>
  </fonts>
  <fills count="${2 + uniqueColors.length}">${fillsXml}</fills>
  <borders count="4">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border>
      <left style="thin"><color rgb="${borderThinColor}"/></left>
      <right style="thin"><color rgb="${borderThinColor}"/></right>
      <top style="thin"><color rgb="${borderThinColor}"/></top>
      <bottom style="thin"><color rgb="${borderThinColor}"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="${borderTotalColor}"/></left>
      <right style="thin"><color rgb="${borderTotalColor}"/></right>
      <top style="medium"><color rgb="${borderTotalColor}"/></top>
      <bottom style="double"><color rgb="${borderTotalColor}"/></bottom>
      <diagonal/>
    </border>
    <border>
      <left style="thin"><color rgb="${borderHeadColor}"/></left>
      <right style="thin"><color rgb="${borderHeadColor}"/></right>
      <top style="medium"><color rgb="${borderHeadColor}"/></top>
      <bottom style="medium"><color rgb="${borderHeadColor}"/></bottom>
      <diagonal/>
    </border>
  </borders>
  <cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
  <cellXfs count="${palette.length}">${cellXfsXml}</cellXfs>
  <cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;
}

function buildSheetXml(sheet: XlsxSheetInput, monochrome = false): string {
  const ps = sheet.pageSetup ?? {};
  const orientation = ps.orientation ?? 'portrait';
  const paperSize = ps.paperSize ?? 9;
  const fitToWidth = ps.fitToWidth ?? 1;
  const fitToHeight = ps.fitToHeight ?? 0;

  const colsXml = sheet.colWidths?.length
    ? `<cols>${sheet.colWidths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>`
    : '';

  const rowsXml = sheet.rows
    .map((row, rIdx) => {
      const cellsXml = row
        .map((cell, cIdx) => {
          const ref = `${colRef(cIdx)}${rIdx + 1}`;
          const sId = styleIndex(cell.style);
          if (cell.formula) {
            const cachedVal =
              typeof cell.value === 'number' && Number.isFinite(cell.value) ? `<v>${cell.value}</v>` : '';
            const cleanFormula = cell.formula.replace(/^=+/, '');
            return `<c r="${ref}" s="${sId}"><f>${escapeXml(cleanFormula)}</f>${cachedVal}</c>`;
          }
          if (typeof cell.value === 'number' && Number.isFinite(cell.value)) {
            return `<c r="${ref}" s="${sId}"><v>${cell.value}</v></c>`;
          }
          const clean = sanitizeFormulaText(String(cell.value ?? ''));
          return `<c r="${ref}" t="inlineStr" s="${sId}"><is><t>${escapeXml(clean)}</t></is></c>`;
        })
        .join('');
      const ht = sheet.rowHeights?.[rIdx];
      return `<row r="${rIdx + 1}"${ht === undefined ? '' : ` ht="${ht}" customHeight="1"`}>${cellsXml}</row>`;
    })
    .join('');

  const mergesXml = sheet.merges?.length
    ? `<mergeCells count="${sheet.merges.length}">${sheet.merges
        .map((m) => `<mergeCell ref="${colRef(m.s.c)}${m.s.r + 1}:${colRef(m.e.c)}${m.e.r + 1}"/>`)
        .join('')}</mergeCells>`
    : '';

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>
  <sheetFormatPr defaultRowHeight="22"/>
  ${colsXml}
  <sheetData>${rowsXml}</sheetData>
  ${mergesXml}
  <printOptions gridLines="0"/>
  <pageMargins left="1.1811" right="0.7874" top="0.9843" bottom="0.7874" header="0.3937" footer="0.3937"/>
  <pageSetup paperSize="${paperSize}" orientation="${orientation}" fitToWidth="${fitToWidth}" fitToHeight="${fitToHeight}"${monochrome ? ' blackAndWhite="1"' : ''}/>
  <headerFooter>
    <oddFooter>&amp;L&amp;"TH Sarabun New,Regular"&amp;12ระบบเบิกตะกร้าและวัสดุ A&amp;&amp;C Foods Supply&amp;R&amp;"TH Sarabun New,Regular"&amp;12หน้า &amp;P / &amp;N</oddFooter>
  </headerFooter>
</worksheet>`;
}

export function buildXlsxBytes(sheets: XlsxSheetInput[], opts?: { monochrome?: boolean }): Uint8Array {
  const monochrome = Boolean(opts?.monochrome);
  const safeSheets = sheets.map((s, i) => ({
    ...s,
    name: s.name.replace(/[\\/*?:[\]]/g, '').slice(0, 31) || `Sheet${i + 1}`,
  }));

  const printTitles = safeSheets
    .map(({ name, pageSetup }, index) => {
      const rows = pageSetup?.printTitleRows ?? 0;
      if (!Number.isInteger(rows) || rows <= 0) return '';
      const quotedName = name.replace(/'/g, "''");
      return `<definedName name="_xlnm.Print_Titles" localSheetId="${index}">${escapeXml(`'${quotedName}'!$1:$${rows}`)}</definedName>`;
    })
    .join('');

  const files: Record<string, Uint8Array> = {};

  files['[Content_Types].xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
  ${safeSheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}
</Types>`);

  files['_rels/.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`);

  files['xl/workbook.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    ${safeSheets.map((s, i) => `<sheet name="${escapeXml(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}
  </sheets>
  ${printTitles ? `<definedNames>${printTitles}</definedNames>` : ''}
</workbook>`);

  files['xl/_rels/workbook.xml.rels'] = strToU8(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${safeSheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}
  <Relationship Id="rId${safeSheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`);

  files['xl/styles.xml'] = strToU8(buildStylesXml(monochrome));
  safeSheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(buildSheetXml(s, monochrome));
  });

  return zipSync(files, { level: 6 });
}
