/**
 * Google Apps Script Bridge + Auto-Schema สำหรับระบบจัดการตะกร้า A&C
 * โครงการ Apps Script ID: 1cHNSE-dMZRcFq7_6-fjbBVqJFYf4312V4LSqhwkAwYLpdzPFtwmHT4tX
 *
 * วิธีอัปเดตและใช้งาน (ตั้ง SHARED_SECRET ให้ตรงกับค่า GDRIVE_BRIDGE_TOKEN บน Cloudflare):
 * 1) เปิด https://script.google.com/d/1cHNSE-dMZRcFq7_6-fjbBVqJFYf4312V4LSqhwkAwYLpdzPFtwmHT4tX/edit
 * 2) คัดลอกโค้ดทั้งหมดในไฟล์นี้ไปวางทับของเดิม และแทนค่า SHARED_SECRET ด้านล่างให้ตรงกับ GDRIVE_BRIDGE_TOKEN
 * 3) เลือกฟังก์ชัน setupDatabase ด้านบนแล้วกด Run (กด Allow สิทธิ์ Drive/Sheets หากถาม)
 * 4) กด Save -> Deploy -> Manage deployments -> รูปดินสอ (Edit) -> Version: New version -> Deploy
 */
const ROOT_FOLDER_ID = '1jupCRoBu6cE7KxS_XjBd5eVvPpjUCezq';
const SHEET_ID = '1b6yWwaBb1VI-lckVnueycMdpu-MXHuVHSPtXNT5Z01I';
const SHARED_SECRET = 'REPLACE_WITH_GDRIVE_BRIDGE_TOKEN';

const BASKET_SCHEMA = {
  'ภาพรวมสต๊อก': ['รายการ', 'ทั้งหมด', 'กำลังใช้งาน', 'ตะกร้าว่าง', 'ชำรุด', 'รอทำลาย', 'ระหว่างขนส่ง', 'รอตรวจสอบ', 'อัปเดตล่าสุด'],
  'คลังสินค้า': ['รหัสคลัง', 'ชื่อคลัง', 'กำลังใช้งาน', 'ตะกร้าว่าง', 'ชำรุด', 'รอทำลาย', 'รวม', 'สถานะ'],
  'งานขนส่ง': ['รหัสงาน', 'สถานะ', 'ต้นทาง', 'ปลายทาง', 'รถ', 'ขนส่ง', 'เบิก', 'ส่งมอบ', 'รับจริง', 'ผู้รับ', 'หมายเหตุผู้รับ', 'ผลตรวจ', 'เวลาเบิก', 'เวลาส่ง', 'เวลารับ'],
  'ความเคลื่อนไหว': ['รหัส', 'เวลา', 'ประเภท', 'ต้นทาง', 'ปลายทาง', 'จำนวน', 'รหัสงาน', 'ผู้ดำเนินการ', 'หมายเหตุ'],
  'ปรับปรุงสต๊อก': ['รหัสรายงาน', 'เวลา', 'คลัง', 'ผู้ปรับ', 'ช่องสถานะ', 'ก่อน', 'หลัง', 'ผลต่าง', 'หมายเหตุ'],
  'รูปหลักฐาน': ['รหัสรูป', 'รหัสงาน', 'รหัสเคลื่อนไหว', 'ประเภท', 'ที่เก็บ', 'Drive File ID', 'ลิงก์ดูรูป', 'เวลาถ่าย'],
  'ทะเบียนรถ': ['รหัสรถ', 'ชื่อเรียกรถ', 'ทะเบียน', 'สถานะ'],
  'สต๊อกรายวัน': ['วันที่', 'รหัสคลัง', 'ชื่อคลัง', 'ใช้งาน', 'ว่าง', 'ชำรุด', 'รอทำลาย', 'ระหว่างขนส่ง', 'รอตรวจสอบ', 'รวม'],
  'ประวัติแก้ไข': ['รหัส', 'เวลา', 'ผู้แก้ไข', 'บทบาท', 'การกระทำ', 'รายละเอียด'],
};

function jsonOut(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function getOrCreatePath(rootFolder, parts) {
  let cur = rootFolder;
  for (let i = 0; i < parts.length; i++) {
    const name = String(parts[i] || '').trim();
    if (!name) continue;
    const it = cur.getFoldersByName(name);
    cur = it.hasNext() ? it.next() : cur.createFolder(name);
  }
  return cur;
}

function styleHeaderRow(sheet, colCount) {
  if (colCount < 1) return;
  sheet.setFrozenRows(1);
  const headerRange = sheet.getRange(1, 1, 1, colCount);
  headerRange.setFontWeight('bold');
  headerRange.setBackground('#1e3a8a');
  headerRange.setFontColor('#ffffff');
}

function cleanupEmptyDefaultSheets(ss) {
  const names = ['ชีต1', 'Sheet1'];
  for (let i = 0; i < names.length; i++) {
    const def = ss.getSheetByName(names[i]);
    if (def && ss.getSheets().length > 1 && def.getLastRow() === 0) {
      try { ss.deleteSheet(def); } catch (e) {}
    }
  }
}

function ensureSheets(ss) {
  Object.keys(BASKET_SCHEMA).forEach(function (sheetName) {
    const needHeaders = BASKET_SCHEMA[sheetName];
    let sh = ss.getSheetByName(sheetName);
    if (!sh) {
      sh = ss.insertSheet(sheetName);
    }
    const lastCol = sh.getLastColumn();
    let currentHeaders = [];
    if (lastCol > 0) {
      currentHeaders = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
    }
    let needWrite = currentHeaders.length !== needHeaders.length;
    if (!needWrite) {
      for (let i = 0; i < needHeaders.length; i++) {
        if (currentHeaders[i] !== needHeaders[i]) { needWrite = true; break; }
      }
    }
    if (needWrite) {
      sh.getRange(1, 1, 1, needHeaders.length).setValues([needHeaders]);
      styleHeaderRow(sh, needHeaders.length);
    }
  });
  cleanupEmptyDefaultSheets(ss);
  return ss;
}

function syncTabsToSpreadsheet(sheetId, tabs) {
  const ss = SpreadsheetApp.openById(sheetId || SHEET_ID);
  ensureSheets(ss);

  for (let i = 0; i < tabs.length; i++) {
    const tab = tabs[i];
    let sheet = ss.getSheetByName(tab.name);
    if (!sheet) {
      sheet = ss.insertSheet(tab.name);
    } else {
      sheet.clearContents();
    }

    const rows = tab.rows || [];
    if (rows.length > 0) {
      const colCount = rows[0].length;
      sheet.getRange(1, 1, rows.length, colCount).setValues(rows);
      styleHeaderRow(sheet, colCount);
    }
  }

  cleanupEmptyDefaultSheets(ss);
  return {
    id: ss.getId(),
    name: ss.getName(),
    webViewLink: ss.getUrl(),
    tabsSynced: tabs.length,
  };
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (body.token !== SHARED_SECRET) {
      return jsonOut({ ok: false, error: 'unauthorized' });
    }

    const action = body.action || 'upload';

    if (action === 'initDb') {
      const ss = ensureSheets(SpreadsheetApp.openById(body.sheetId || SHEET_ID));
      return jsonOut({
        ok: true,
        spreadsheetId: ss.getId(),
        spreadsheetUrl: ss.getUrl(),
        sheets: Object.keys(BASKET_SCHEMA),
      });
    }

    if (action === 'syncSheets') {
      const res = syncTabsToSpreadsheet(body.sheetId, body.tabs || []);
      return jsonOut({ ok: true, ...res });
    }

    // ค่าเริ่มต้น: upload ไฟล์/รูปภาพเข้า Google Drive Folder แยกตามเดือน
    const root = DriveApp.getFolderById(body.folderId || ROOT_FOLDER_ID);
    const target = getOrCreatePath(root, body.subfolders || []);
    const bytes = Utilities.base64Decode(body.base64);
    const blob = Utilities.newBlob(bytes, body.mimeType || 'application/octet-stream', body.fileName);
    const file = target.createFile(blob);
    return jsonOut({
      ok: true,
      id: file.getId(),
      name: file.getName(),
      webViewLink: file.getUrl(),
    });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    if (p.token !== SHARED_SECRET) {
      return jsonOut({ ok: false, error: 'unauthorized' });
    }

    if (p.action === 'get' && p.fileId) {
      const file = DriveApp.getFileById(p.fileId);
      const blob = file.getBlob();
      return jsonOut({
        ok: true,
        mimeType: blob.getContentType(),
        base64: Utilities.base64Encode(blob.getBytes()),
      });
    }

    if (p.action === 'initDb') {
      const ss = ensureSheets(SpreadsheetApp.openById(p.sheetId || SHEET_ID));
      return jsonOut({
        ok: true,
        spreadsheetId: ss.getId(),
        spreadsheetUrl: ss.getUrl(),
        sheets: Object.keys(BASKET_SCHEMA),
      });
    }

    if (p.action === 'read' && p.sheet) {
      if (!BASKET_SCHEMA[p.sheet]) return jsonOut({ ok: false, error: 'unknown_sheet' });
      const ss = SpreadsheetApp.openById(p.sheetId || SHEET_ID);
      const sh = ss.getSheetByName(p.sheet);
      if (!sh) return jsonOut({ ok: true, sheet: p.sheet, headers: [], rows: [] });
      const lastRow = sh.getLastRow();
      const lastCol = sh.getLastColumn();
      const limit = Math.min(Number(p.limit || 100), 1000);
      let values = [];
      if (lastRow > 1 && lastCol > 0) {
        const start = Math.max(2, lastRow - limit + 1);
        values = sh.getRange(start, 1, lastRow - start + 1, lastCol).getValues();
      }
      const headers = lastCol > 0 ? sh.getRange(1, 1, 1, lastCol).getValues()[0].map(String) : [];
      const rows = values.map(function (r) {
        const o = {};
        headers.forEach(function (h, i) { o[h] = r[i]; });
        return o;
      });
      return jsonOut({ ok: true, sheet: p.sheet, headers: headers, rows: rows });
    }

    return jsonOut({
      ok: true,
      status: 'bridge-ready',
      folderId: ROOT_FOLDER_ID,
      sheetId: SHEET_ID,
      sheets: Object.keys(BASKET_SCHEMA),
    });
  } catch (err) {
    return jsonOut({ ok: false, error: String(err) });
  }
}

/**
 * กด Run ครั้งเดียวจาก Apps Script Editor เพื่อสร้างแท็บทั้ง 9 แท็บใน Google Sheet ทันที
 */
function setupDatabase() {
  const ss = ensureSheets(SpreadsheetApp.openById(SHEET_ID));
  Logger.log('Sheet ready: %s (%s)', ss.getName(), ss.getUrl());
  Logger.log('Tabs: %s', Object.keys(BASKET_SCHEMA).join(', '));
}
