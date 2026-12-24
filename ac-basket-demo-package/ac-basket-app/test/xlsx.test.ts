import { describe, it, expect } from 'vitest';
import { unzipSync, strFromU8 } from 'fflate';
import { buildXlsxBytes, sanitizeFormulaText } from '../src/shared/xlsx';
import { buildConsumablesA4ReportHtml, buildConsumablesXlsxBytes } from '../src/client/lib/export';

describe('xlsx generator & formula sanitization', () => {
  it('prefixes dangerous spreadsheet formula prefixes', () => {
    expect(sanitizeFormulaText('=SUM(A1:A5)')).toBe("'=SUM(A1:A5)");
    expect(sanitizeFormulaText('+1+2')).toBe("'+1+2");
    expect(sanitizeFormulaText('-10')).toBe("'-10");
    expect(sanitizeFormulaText('@cmd')).toBe("'@cmd");
    expect(sanitizeFormulaText('ปกติ ไม่ติดสูตร')).toBe('ปกติ ไม่ติดสูตร');
  });

  it('builds a valid OOXML xlsx archive with Thai UTF-8 and colors', () => {
    const bytes = buildXlsxBytes([
      {
        name: 'สต๊อกตะกร้า',
        colWidths: [24, 16],
        merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }],
        rows: [
          [{ value: 'สต๊อกตะกร้า ทุกคลัง', style: 'titleBlue' }, { value: '', style: 'titleBlue' }],
          [{ value: 'ตะกร้าทั้งหมด', style: 'totalGreen' }, { value: 1060, formula: 'SUM(B3:B4)', style: 'totalGreenNum' }],
          [{ value: 'หมายเหตุ', style: 'bold' }, { value: '=CMD()' }],
        ],
      },
    ]);

    const files = unzipSync(bytes);
    expect(files['[Content_Types].xml']).toBeDefined();
    expect(files['xl/workbook.xml']).toBeDefined();
    expect(files['xl/styles.xml']).toBeDefined();
    expect(files['xl/worksheets/sheet1.xml']).toBeDefined();

    const sheetXml = strFromU8(files['xl/worksheets/sheet1.xml']);
    expect(sheetXml).toContain('สต๊อกตะกร้า ทุกคลัง');
    expect(sheetXml).toContain('<f>SUM(B3:B4)</f><v>1060</v>');
    expect(sheetXml).toContain('&apos;=CMD()');
    expect(sheetXml).toContain('mergeCell ref="A1:B1"');
    expect(sheetXml).toContain('paperSize="9"');
    expect(sheetXml).toContain('fitToWidth="1"');
    expect(sheetXml).toContain('fitToPage="1"');
  });

  it('builds formal black-and-white A4 OOXML when monochrome is enabled while keeping formulas', () => {
    const bytes = buildXlsxBytes(
      [
        {
          name: 'สต๊อกตะกร้า',
          colWidths: [24, 16],
          merges: [{ s: { r: 0, c: 0 }, e: { r: 0, c: 1 } }],
          rows: [
            [{ value: 'A&C Foods Supply', style: 'titleBlue' }, { value: '', style: 'titleBlue' }],
            [{ value: 'คลังสินค้า', style: 'headerBlue' }, { value: 'รวม (ใบ)', style: 'headerBlue' }],
            [{ value: 'คลังบางน้ำจืด', style: 'inUseOrange' }, { value: 500, style: 'numCenter' }],
            [{ value: 'รวมตะกร้าทั้งระบบ', style: 'totalGreen' }, { value: 500, formula: 'SUM(B3:B3)', style: 'totalGreenNum' }],
          ],
          pageSetup: { orientation: 'portrait', paperSize: 9, fitToWidth: 1, fitToHeight: 1 },
        },
      ],
      { monochrome: true },
    );

    const files = unzipSync(bytes);
    const stylesXml = strFromU8(files['xl/styles.xml']);
    const sheetXml = strFromU8(files['xl/worksheets/sheet1.xml']);

    expect(stylesXml).toContain('rgb="FF000000"');
    expect(stylesXml).toContain('rgb="FFE5E7EB"');
    expect(stylesXml).toContain('rgb="FFF3F4F6"');
    expect(stylesXml).not.toContain('FF1D4ED8');
    expect(stylesXml).not.toContain('FF1E3A8A');
    expect(stylesXml).not.toContain('FFDCFCE7');
    expect(sheetXml).toContain('blackAndWhite="1"');
    expect(sheetXml).toContain('<f>SUM(B3:B3)</f><v>500</v>');
  });

  it('builds consumables A4 history report HTML with multi-currency formatting and no photo images in table body', () => {
    const html = buildConsumablesA4ReportHtml(
      [
        {
          name: 'ประวัติการเบิกวัสดุสิ้นเปลือง',
          colWidths: [10, 14, 13, 12, 19, 8, 8, 11, 12, 16],
          currencyColumns: [7, 8],
          rows: [
            ['เลขใบเบิก', 'วัน-เวลา', 'คลัง', 'ผู้ที่เบิก', 'รายการวัสดุ', 'จำนวน', 'หน่วย', 'ราคา/หน่วย (บาท)', 'มูลค่ารวม (บาท)', 'สถานะ / หมายเหตุ'],
            ['CR-0001', '6 ธ.ค. 69 08:00', 'คลังบางน้ำจืด', 'วิชัย ขับรถ', 'เทปใส RBAC', 3, 'ม้วน', 120, 360, 'เบิกสำเร็จ'],
          ],
        },
      ],
      {
        actorName: 'แอดมิน',
        scope: 'ขอบเขต ทุกคลัง · ผู้เบิก วิชัย ขับรถ',
        period: 'ช่วงการใช้ทุกวันที่มีข้อมูล',
        docTitle: 'รายงานประวัติการเบิกและความเคลื่อนไหววัสดุสิ้นเปลือง',
        bw: true,
      },
    );

    expect(html).toContain('รายงานประวัติการเบิกและความเคลื่อนไหววัสดุสิ้นเปลือง');
    expect(html).toContain('ผู้เบิก วิชัย ขับรถ');
    expect(html).toContain('120.00');
    expect(html).toContain('360.00');
    expect(html).toContain('a4-bw');
    const tbodyMatch = html.match(/<tbody>([\s\S]*?)<\/tbody>/);
    expect(tbodyMatch?.[1]).not.toContain('<img');
  });

  it('builds consumables comprehensive HTML & XLSX with unit-cost precision, SUM/SUMIF formulas, signatures, and total row styling', () => {
    const sections = [
      {
        name: 'สรุปต้นทุน (ตามคลัง)',
        colWidths: [32, 16, 18, 16, 16],
        currencyColumns: [2],
        totalFormulas: { 1: { type: 'sum' as const }, 2: { type: 'sum' as const } },
        rows: [
          ['คลัง', 'จำนวนเบิก (หน่วยหลัก)', 'ต้นทุนเบิก (บาท)', 'ยอดรับเข้า', 'ยอดปรับ/หาย'],
          ['คลังบางน้ำจืด', 3, 180, 10, 0],
          ['รวมทั้งหมด', 3, 180, 10, 0],
        ],
      },
      {
        name: 'ประวัติการเบิกวัสดุ',
        colWidths: [9, 12, 10, 10, 9, 8, 15, 6, 6, 8, 9, 10, 14],
        unitCostColumns: [10],
        currencyColumns: [11],
        totalFormulas: {
          9: { type: 'sumif' as const, criteriaCol: 12, criteria: 'เบิกสำเร็จ*' },
          11: { type: 'sumif' as const, criteriaCol: 12, criteria: 'เบิกสำเร็จ*' },
        },
        rows: [
          ['เลขใบเบิก', 'วัน-เวลา', 'คลัง', 'ผู้ที่เบิก', 'รถขนส่ง', 'รหัสวัสดุ', 'รายการวัสดุ', 'จำนวน', 'หน่วย', 'เทียบหน่วยหลัก', 'ราคา/หน่วย (บาท)', 'มูลค่ารวม (บาท)', 'สถานะ / หมายเหตุ'],
          ['CR-0001', '6 ธ.ค. 69 08:00', 'คลังบางน้ำจืด', 'วิชัย ขับรถ', 'กท-1234', 'BAG01', 'ถุงชิ้นย่อย', 3, 'ชิ้น', 0.3, 3.3333, 10, 'เบิกสำเร็จ'],
          ['CR-0002', '6 ธ.ค. 69 09:00', 'คลังบางน้ำจืด', 'วิชัย ขับรถ', '—', 'BAG01', 'ถุงชิ้นย่อย', 1, 'แพ็ค', 1, 10, 10, 'ยกเลิก: คีย์ซ้ำ'],
          ['รวมทั้งหมด (เฉพาะเบิกสำเร็จ)', '1 ใบ (จาก 2 ใบ)', '', '', '', '', '', '', 'หน่วยหลักรวม:', 0.3, '', 10, ''],
        ],
      },
      {
        name: 'ความเคลื่อนไหวสต๊อก',
        colWidths: [12, 10, 10, 8, 15, 7, 7, 7, 6, 9, 10, 10, 14],
        unitCostColumns: [9],
        currencyColumns: [10],
        rows: [
          ['วัน-เวลา', 'ประเภท', 'คลัง', 'รหัสวัสดุ', 'วัสดุ', 'ก่อน', 'เปลี่ยนแปลง', 'หลัง', 'หน่วย', 'ราคา/หน่วย (บาท)', 'มูลค่า (บาท)', 'ผู้ทำรายการ', 'หมายเหตุ'],
        ],
      },
    ];

    const html = buildConsumablesA4ReportHtml(sections, {
      actorName: 'แอดมิน A&C',
      scope: 'ขอบเขต ทุกคลัง',
      period: 'ทุกวันที่มีข้อมูล',
      bw: true,
    });
    expect(html).toContain('3.3333');
    expect(html).toContain('<tr class="a4-total-row">');
    expect(html).toContain('ไม่พบข้อมูลตามตัวกรองที่เลือก');
    expect(html).toContain('font-size:11.5pt');

    const bytes = buildConsumablesXlsxBytes(sections, {
      actorName: 'แอดมิน A&C',
      scope: 'ขอบเขต ทุกคลัง',
      period: 'ทุกวันที่มีข้อมูล',
      bw: false,
    });
    const files = unzipSync(bytes);
    const s1 = strFromU8(files['xl/worksheets/sheet1.xml']);
    const s2 = strFromU8(files['xl/worksheets/sheet2.xml']);
    const s3 = strFromU8(files['xl/worksheets/sheet3.xml']);

    expect(s1).toContain('<f>SUM(B5:B5)</f><v>3</v>');
    expect(s1).toContain('ผู้จัดทำรายงาน');
    expect(s1).toContain('ผู้อนุมัติ (ผู้จัดการ)');
    expect(s1).toContain('orientation="portrait"');

    expect(s2).toContain('<f>SUMIF(M5:M6,&quot;เบิกสำเร็จ*&quot;,J5:J6)</f><v>0.3</v>');
    expect(s2).toContain('<f>SUMIF(M5:M6,&quot;เบิกสำเร็จ*&quot;,L5:L6)</f><v>10</v>');
    expect(s2).toContain('orientation="landscape"');

    expect(s3).toContain('ไม่พบข้อมูลตามตัวกรองที่เลือก');
    expect(s3).toContain('mergeCell ref="A5:M5"');
  });
});
