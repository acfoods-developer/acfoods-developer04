import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { getPlatformProxy } from 'wrangler';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from '../src/worker/index';
import type { AppEnv } from '../src/worker/lib/types';
import { pruneDatabaseHygiene, recordDailySnapshots, runBackup } from '../src/worker/lib/backup';

let proxy: Awaited<ReturnType<typeof getPlatformProxy<AppEnv>>>;
let app: ReturnType<typeof createApp>;

function execCtx(): ExecutionContext {
  return {
    waitUntil: () => {},
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext;
}

async function req(
  pathname: string,
  opts: { method?: string; body?: unknown; cookie?: string; formData?: FormData } = {},
): Promise<{ status: number; json: any; setCookie: string | null; res: Response }> {
  const headers = new Headers();
  if (opts.cookie) headers.set('Cookie', opts.cookie);
  let body: BodyInit | undefined;
  if (opts.formData) {
    body = opts.formData;
  } else if (opts.body !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(opts.body);
  }
  const request = new Request(`http://localhost${pathname}`, {
    method: opts.method || 'GET',
    headers,
    body,
  });
  const res = await app.fetch(request, proxy.env, execCtx());
  const setCookie = res.headers.get('set-cookie');
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = text;
  }
  return { status: res.status, json, setCookie, res };
}

function cookiePair(setCookie: string | null): string {
  expect(setCookie).toBeTruthy();
  return setCookie!.split(';')[0];
}

async function loginAs(username: string, password: string): Promise<string> {
  const r = await req('/api/auth/login', { method: 'POST', body: { username, password } });
  expect(r.status).toBe(200);
  return cookiePair(r.setCookie);
}

async function uploadDummyPhoto(cookie: string, kind: 'pick' | 'deliver' | 'receive' | 'damage'): Promise<string> {
  const fd = new FormData();
  fd.append('kind', kind);
  // Minimal valid JPEG header bytes
  const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  fd.append('file', new Blob([bytes], { type: 'image/jpeg' }), 'test.jpg');
  const r = await req('/api/uploads', { method: 'POST', cookie, formData: fd });
  expect(r.status).toBe(201);
  return r.json.id as string;
}

describe('A&C Basket API integration & conservation invariant', () => {
  beforeAll(async () => {
    proxy = await getPlatformProxy<AppEnv>({
      configPath: './wrangler.jsonc',
      persist: false,
    });
    // Isolate unit/integration tests from any local .dev.vars Google Drive credentials
    delete (proxy.env as any).GDRIVE_BRIDGE_URL;
    delete (proxy.env as any).GDRIVE_BRIDGE_TOKEN;
    delete (proxy.env as any).GDRIVE_CLIENT_ID;
    delete (proxy.env as any).GDRIVE_CLIENT_SECRET;
    delete (proxy.env as any).GDRIVE_REFRESH_TOKEN;
    // Polyfill caches.default for node test runtime if not defined
    if (typeof globalThis.caches === 'undefined') {
      (globalThis as any).caches = {
        default: {
          match: async () => undefined,
          put: async () => {},
        },
      };
    }

    const migrationFiles = fs
      .readdirSync(path.resolve('migrations'))
      .filter((f) => f.endsWith('.sql'))
      .sort();

    const runSqlFile = async (sql: string) => {
      const statements = sql
        .split(/;\s*\r?\n/)
        .map((s) =>
          s
            .split('\n')
            .filter((line) => !line.trim().startsWith('--'))
            .join('\n')
            .trim(),
        )
        .filter((s) => s.length > 0 && !s.toUpperCase().startsWith('PRAGMA'));
      for (const stmt of statements) {
        await proxy.env.DB.prepare(stmt).run();
      }
    };

    for (const file of migrationFiles) {
      await runSqlFile(fs.readFileSync(path.resolve('migrations', file), 'utf8'));
    }
    app = createApp();
  });

  afterAll(async () => {
    await proxy?.dispose();
  });

  it('enforces authentication and role-based access control matching handoff spec', async () => {
    const unauth = await req('/api/warehouses');
    expect(unauth.status).toBe(401);

    // 1. Driver permissions (Handoff Section 2 & Section 5):
    // - No dashboard, no warehouse summary, no movements history, no stock reports, no users
    // - GET /api/warehouses only exposes inUse (empty/damaged/destroy/incoming/outgoing are masked to 0)
    // - GET /api/transfers only exposes driver's own active jobs (transit/mgr/unacknowledged lost)
    const driverCookie = await loginAs('wichai', '3333');
    expect((await req('/api/dashboard/summary', { cookie: driverCookie })).status).toBe(403);
    expect((await req('/api/warehouses/BNJ/summary', { cookie: driverCookie })).status).toBe(403);
    expect((await req('/api/movements', { cookie: driverCookie })).status).toBe(403);
    expect((await req('/api/users', { cookie: driverCookie })).status).toBe(403);
    expect((await req('/api/reports/stock?format=xlsx', { cookie: driverCookie })).status).toBe(403);
    expect((await req('/api/reports/stock?format=json', { cookie: driverCookie })).status).toBe(403);

    const driverWhRes = await req('/api/warehouses', { cookie: driverCookie });
    expect(driverWhRes.status).toBe(200);
    for (const w of driverWhRes.json.warehouses) {
      expect(w.inUse).toBeGreaterThan(0);
      expect(w.empty).toBe(0);
      expect(w.damaged).toBe(0);
      expect(w.destroy).toBe(0);
      expect(w.incomingQty).toBe(0);
      expect(w.outgoingQty).toBe(0);
    }

    const driverTrRes = await req('/api/transfers', { cookie: driverCookie });
    expect(driverTrRes.status).toBe(200);
    for (const t of driverTrRes.json.transfers) {
      expect(t.status === 'transit' || t.status === 'mgr' || (t.notifyDriver && !t.driverAck)).toBe(true);
    }

    // 2. Staff permissions (Handoff Section 1, 2, 4, 8):
    // - No dashboard summary (/api/dashboard/summary -> 403), no vehicles (/api/vehicles -> 403), no users (/api/users -> 403)
    // - Views only currently selected warehouse (somchai starts at BNJ); other warehouses' stock is masked until switched
    // - Cannot query KRT summary, KRT transfers, KRT movements, or KRT stock report while viewing BNJ
    // - Export only allows JSON data for JPEG rendering of active warehouse (xlsx/pdf -> 403, warehouse=all -> scoped to BNJ only)
    const staffCookie = await loginAs('somchai', '1111');
    expect((await req('/api/dashboard/summary', { cookie: staffCookie })).status).toBe(403);
    expect((await req('/api/vehicles', { cookie: staffCookie })).status).toBe(403);
    expect((await req('/api/users', { cookie: staffCookie })).status).toBe(403);
    expect((await req('/api/reports/stock?format=xlsx', { cookie: staffCookie })).status).toBe(403);
    expect((await req('/api/reports/stock?format=pdf', { cookie: staffCookie })).status).toBe(403);

    const staffWhRes = await req('/api/warehouses', { cookie: staffCookie });
    expect(staffWhRes.status).toBe(200);
    const bnjForStaff = staffWhRes.json.warehouses.find((w: any) => w.id === 'BNJ');
    const krtForStaff = staffWhRes.json.warehouses.find((w: any) => w.id === 'KRT');
    expect(bnjForStaff.total).toBeGreaterThan(0);
    expect(krtForStaff.total).toBeGreaterThan(0);

    expect((await req('/api/warehouses/BNJ/summary', { cookie: staffCookie })).status).toBe(200);
    expect((await req('/api/warehouses/KRT/summary', { cookie: staffCookie })).status).toBe(403);
    expect((await req('/api/transfers?warehouseId=KRT', { cookie: staffCookie })).status).toBe(403);
    expect((await req('/api/movements?warehouseId=KRT', { cookie: staffCookie })).status).toBe(403);
    expect((await req('/api/reports/stock?format=json&warehouse=KRT', { cookie: staffCookie })).status).toBe(403);

    // Staff CANNOT adjust warehouse stock numbers (Handoff Section 2 Row 8: ปรับปรุงตะกร้า = manager & admin only)
    expect(
      (
        await req('/api/warehouses/BNJ/adjustments', {
          method: 'POST',
          cookie: staffCookie,
          body: {
            rows: [
              { bucket: 'inUse', after: 100, note: '' },
              { bucket: 'empty', after: 100, note: '' },
              { bucket: 'damaged', after: 0, note: '' },
              { bucket: 'destroy', after: 0, note: '' },
            ],
          },
        })
      ).status,
    ).toBe(403);

    const staffStockAll = await req('/api/reports/stock?format=json&warehouse=all', { cookie: staffCookie });
    expect(staffStockAll.status).toBe(200);
    expect(staffStockAll.json.cards.length).toBe(1);
    expect(staffStockAll.json.cards[0].name).toBe('คลังบางน้ำจืด');

    // When staff switches dropdown to KRT, KRT becomes viewable and BNJ is blocked until switched back
    expect(
      (await req('/api/auth/me/warehouse', { method: 'PATCH', cookie: staffCookie, body: { warehouseId: 'KRT' } }))
        .status,
    ).toBe(200);
    expect((await req('/api/warehouses/KRT/summary', { cookie: staffCookie })).status).toBe(200);
    expect((await req('/api/warehouses/BNJ/summary', { cookie: staffCookie })).status).toBe(403);

    // Switch somchai back to BNJ for subsequent tests
    await req('/api/auth/me/warehouse', { method: 'PATCH', cookie: staffCookie, body: { warehouseId: 'BNJ' } });

    // User cannot self-change Username or display Name on PATCH /api/auth/me/profile (Admin only)
    const ownProfileRes = await req('/api/auth/me/profile', {
      method: 'PATCH',
      cookie: staffCookie,
      body: { name: 'สมชาย ใจดี', username: 'somchai' },
    });
    expect(ownProfileRes.status).toBe(200);
    expect(
      (
        await req('/api/auth/me/profile', {
          method: 'PATCH',
          cookie: staffCookie,
          body: { name: 'สมชาย ใจดี', username: 'somchai_new' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('/api/auth/me/profile', {
          method: 'PATCH',
          cookie: staffCookie,
          body: { name: 'แอบเปลี่ยนชื่อ', username: 'somchai' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('/api/users/u2', {
          method: 'PATCH',
          cookie: staffCookie,
          body: { name: 'แฮก', username: 'somying' },
        })
      ).status,
    ).toBe(403);
  });

  it('maintains zero-sum basket conservation across transfer, concurrent receive race, and resolution', async () => {
    const driverCookie = await loginAs('wichai', '3333');
    const staffKrtCookie = await loginAs('somying', '2222');
    const managerCookie = await loginAs('manee', '4444');

    const initDash = await req('/api/dashboard/summary', { cookie: managerCookie });
    expect(initDash.status).toBe(200);
    const initialTotal = initDash.json.totals.total;
    expect(initialTotal).toBe(1030);

    // 1. Driver picks 30 baskets from BNJ
    const pickPhotoId = await uploadDummyPhoto(driverCookie, 'pick');
    const pickRes = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: {
        fromWarehouseId: 'BNJ',
        vehicleId: 'v1',
        qty: 30,
        photoIds: [pickPhotoId],
        idempotencyKey: 'idem-pick-1',
      },
    });
    expect(pickRes.status).toBe(201);
    const trId = pickRes.json.transfer.id;
    expect(pickRes.json.transfer.status).toBe('transit');

    // Duplicate idempotencyKey must NOT subtract twice
    const dupPick = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: {
        fromWarehouseId: 'BNJ',
        vehicleId: 'v1',
        qty: 30,
        photoIds: [pickPhotoId],
        idempotencyKey: 'idem-pick-1',
      },
    });
    expect(dupPick.status).toBe(200);
    expect(dupPick.json.deduplicated).toBe(true);

    const afterPickDash = await req('/api/dashboard/summary', { cookie: managerCookie });
    expect(afterPickDash.json.totals.total).toBe(initialTotal);
    expect(afterPickDash.json.totals.transit).toBe(30);

    // 2. Driver delivers 28 baskets to KRT
    const delivPhotoId = await uploadDummyPhoto(driverCookie, 'deliver');
    const delivRes = await req(`/api/transfers/${trId}/deliver`, {
      method: 'POST',
      cookie: driverCookie,
      body: {
        toWarehouseId: 'KRT',
        qty: 28,
        photoIds: [delivPhotoId],
        idempotencyKey: 'idem-deliv-1',
      },
    });
    expect(delivRes.status).toBe(200);
    expect(delivRes.json.transfer.status).toBe('mgr');

    // 3. Concurrent receive race: somying (KRT staff) and manee (manager) click receive at the exact same time
    const recvPhotoId = await uploadDummyPhoto(staffKrtCookie, 'receive');
    const [r1, r2] = await Promise.all([
      req(`/api/transfers/${trId}/receive`, {
        method: 'POST',
        cookie: staffKrtCookie,
        body: { qty: 28, note: 'ขาด 2 ใบ', photoIds: [recvPhotoId], idempotencyKey: 'race-staff' },
      }),
      req(`/api/transfers/${trId}/receive`, {
        method: 'POST',
        cookie: managerCookie,
        body: { qty: 28, note: 'ผู้จัดการกดรับ', photoIds: [], idempotencyKey: 'race-mgr' },
      }),
    ]);

    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([200, 409]);
    if (r1.status === 200) {
      expect(r1.json.transfer.receivePhotos).toHaveLength(1);
      expect(r1.json.transfer.receivePhotos[0].id).toBe(recvPhotoId);
    }

    const afterRecvDash = await req('/api/dashboard/summary', { cookie: managerCookie });
    expect(afterRecvDash.json.totals.total).toBe(initialTotal);
    expect(afterRecvDash.json.totals.transit).toBe(0);
    expect(afterRecvDash.json.totals.review).toBe(2);

    // 4. Driver acknowledges lost alert
    const ackRes = await req(`/api/transfers/${trId}/ack-lost`, { method: 'POST', cookie: driverCookie });
    expect(ackRes.status).toBe(200);

    // 5. Manager resolves diff as 'damaged' (moves 2 into KRT damaged; total stays 1030)
    const resolveRes = await req(`/api/transfers/${trId}/resolve`, {
      method: 'POST',
      cookie: managerCookie,
      body: { result: 'damaged', note: 'แตก 2 ใบ' },
    });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.json.transfer.status).toBe('resolved');

    const afterResolveDash = await req('/api/dashboard/summary', { cookie: managerCookie });
    expect(afterResolveDash.json.totals.total).toBe(initialTotal);
    expect(afterResolveDash.json.totals.review).toBe(0);
  });

  it('supports staff damage, bucket move, manager adjustment report, xlsx export, and daily snapshot', async () => {
    const staffCookie = await loginAs('somchai', '1111');
    const managerCookie = await loginAs('manee', '4444');
    const adminCookie = await loginAs('admin', '5555');

    // Damage report at BNJ + idempotency deduplication
    const dmgPhoto = await uploadDummyPhoto(staffCookie, 'damage');
    const dmgRes = await req('/api/damages', {
      method: 'POST',
      cookie: staffCookie,
      body: { warehouseId: 'BNJ', qty: 2, photoIds: [dmgPhoto], note: 'หัก', idempotencyKey: 'idem-dmg-1' },
    });
    expect(dmgRes.status).toBe(201);

    const dupDmg = await req('/api/damages', {
      method: 'POST',
      cookie: staffCookie,
      body: { warehouseId: 'BNJ', qty: 2, photoIds: [dmgPhoto], note: 'หัก', idempotencyKey: 'idem-dmg-1' },
    });
    expect(dupDmg.status).toBe(200);
    expect(dupDmg.json.deduplicated).toBe(true);
    expect(dupDmg.json.movementId).toBe(dmgRes.json.movementId);

    // Staff CANNOT adjust warehouse buckets via /bucket-move (Handoff spec restricts clean/adjust to manager/admin)
    expect(
      (
        await req('/api/warehouses/BNJ/bucket-move', {
          method: 'POST',
          cookie: staffCookie,
          body: { fromBucket: 'inUse', toBucket: 'empty', qty: 5, note: 'ล้างเสร็จ', idempotencyKey: 'staff-clean-blocked' },
        })
      ).status,
    ).toBe(403);

    // Manager can move inUse -> empty at BNJ + idempotency deduplication
    const moveRes = await req('/api/warehouses/BNJ/bucket-move', {
      method: 'POST',
      cookie: managerCookie,
      body: { fromBucket: 'inUse', toBucket: 'empty', qty: 5, note: 'ล้างเสร็จ', idempotencyKey: 'idem-clean-1' },
    });
    expect(moveRes.status).toBe(200);
    const dupMove = await req('/api/warehouses/BNJ/bucket-move', {
      method: 'POST',
      cookie: managerCookie,
      body: { fromBucket: 'inUse', toBucket: 'empty', qty: 5, note: 'ล้างเสร็จ', idempotencyKey: 'idem-clean-1' },
    });
    expect(dupMove.status).toBe(200);
    expect(dupMove.json.deduplicated).toBe(true);
    expect(dupMove.json.warehouse.empty).toBe(moveRes.json.warehouse.empty);

    // Stock report tab filtering matches out / lost movement tabs
    const outOnly = await req('/api/reports/stock?format=json&warehouse=all&tab=out', { cookie: managerCookie });
    expect(outOnly.status).toBe(200);
    expect(outOnly.json.movements.length).toBeGreaterThan(0);
    expect(outOnly.json.movements.every((m: any) => m.type === 'เบิกออก')).toBe(true);

    const lostOnly = await req('/api/reports/stock?format=json&warehouse=all&tab=lost', { cookie: managerCookie });
    expect(lostOnly.status).toBe(200);
    expect(lostOnly.json.movements.length).toBeGreaterThan(0);
    expect(lostOnly.json.movements.every((m: any) => m.type === 'วัสดุหาย' || m.type === 'แจ้งขนส่ง')).toBe(true);

    // Adjustment report at BNJ
    const bnjBefore = (await req('/api/warehouses/BNJ/summary', { cookie: managerCookie })).json.warehouse;
    const adjRes = await req('/api/warehouses/BNJ/adjustments', {
      method: 'POST',
      cookie: managerCookie,
      body: {
        rows: [
          { bucket: 'inUse', after: bnjBefore.inUse - 1, note: 'หาย 1' },
          { bucket: 'empty', after: bnjBefore.empty, note: '' },
          { bucket: 'damaged', after: bnjBefore.damaged + 1, note: 'ชำรุดเพิ่ม 1' },
          { bucket: 'destroy', after: bnjBefore.destroy, note: '' },
        ],
        idempotencyKey: 'adj-test-1',
      },
    });
    expect(adjRes.status).toBe(201);

    const adjHist = await req('/api/warehouses/BNJ/adjustment-reports', { cookie: managerCookie });
    expect(adjHist.status).toBe(200);
    expect(adjHist.json.reports.length).toBe(1);
    expect(adjHist.json.reports[0].rows.length).toBe(4);

    // Real XLSX download (color & formal black-and-white)
    const xlsxRes = await req('/api/reports/stock?format=xlsx&warehouse=all', { cookie: managerCookie });
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.res.headers.get('content-type')).toContain(
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );

    const xlsxBwRes = await app.fetch(
      new Request('http://localhost/api/reports/stock?format=xlsx&warehouse=all&bw=1', {
        headers: { Cookie: managerCookie },
      }),
      proxy.env,
      execCtx(),
    );
    expect(xlsxBwRes.status).toBe(200);
    expect(xlsxBwRes.headers.get('content-disposition')).toContain('-BW-');
    const bwBytes = new Uint8Array(await xlsxBwRes.arrayBuffer());
    const { unzipSync, strFromU8 } = await import('fflate');
    const bwZip = unzipSync(bwBytes);
    expect(strFromU8(bwZip['xl/styles.xml'])).toContain('rgb="FF000000"');
    expect(strFromU8(bwZip['xl/styles.xml'])).not.toContain('FF1D4ED8');
    expect(strFromU8(bwZip['xl/worksheets/sheet1.xml'])).toContain('blackAndWhite="1"');

    // Daily snapshot + Admin audit log
    const snapDate = await recordDailySnapshots(proxy.env.DB);
    const snapRes = await req('/api/reports/daily-snapshots?warehouse=ALL', { cookie: adminCookie });
    expect(snapRes.status).toBe(200);
    expect(snapRes.json.snapshots[0].snapshotDate).toBe(snapDate);
    expect(snapRes.json.snapshots[0].total).toBeGreaterThan(0);
    expect(typeof snapRes.json.snapshots[0].inUse).toBe('number');

    const auditRes = await req('/api/audit', { cookie: adminCookie });
    expect(auditRes.status).toBe(200);
    expect(auditRes.json.logs.length).toBeGreaterThan(0);
  });

  it('syncs DB JSON, daily CSV, pending photos, and all 11 Google Sheet tabs via GAS bridge', async () => {
    const calls: { url: string; body: any }[] = [];
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://script.google.com/macros/s/mock-bridge/exec') {
        const parsed = JSON.parse(String(init?.body || '{}'));
        calls.push({ url, body: parsed });
        return new Response(
          JSON.stringify({
            ok: true,
            id: parsed.action === 'syncSheets' ? '1b6yWwaBb1VI-lckVnueycMdpu-MXHuVHSPtXNT5Z01I' : 'drive-file-123',
            name: parsed.fileName || 'ฐานตารางข้อมูลนระบบตะกร้าสินค้า',
            webViewLink: 'https://drive.google.com/file/d/drive-file-123/view',
            tabsSynced: parsed.tabs?.length || 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      await proxy.env.DB.prepare(
        `INSERT OR IGNORE INTO photos (id, kind, storage_provider, file_key, mime_type, size_bytes, data_base64, taken_by_id, taken_at)
         VALUES ('PH-PENDING-BK', 'pick', 'd1_pending', 'pending/PH-PENDING-BK.jpg', 'image/jpeg', 12, '/9j/4AAQSkZJ/9k=', 'u3', ?)`,
      )
        .bind(Date.now())
        .run();
      const bridgeEnv: AppEnv = {
        ...proxy.env,
        GDRIVE_BRIDGE_URL: 'https://script.google.com/macros/s/mock-bridge/exec',
        GDRIVE_BRIDGE_TOKEN: 'test-bridge-secret',
      };
      const result = await runBackup(proxy.env.DB, bridgeEnv, 'manual');
      expect(result.status).toBe('success');
      expect(result.photosSynced).toBeGreaterThan(0);
      expect(result.files.map((f) => f.kind)).toEqual(['db_json', 'daily_csv', 'google_sheet']);

      const sheetCall = calls.find((c) => c.body.action === 'syncSheets');
      expect(sheetCall).toBeDefined();
      expect(sheetCall!.body.sheetId).toBe('1b6yWwaBb1VI-lckVnueycMdpu-MXHuVHSPtXNT5Z01I');
      expect(sheetCall!.body.tabs.map((t: any) => t.name)).toEqual([
        'ภาพรวมสต๊อก',
        'คลังสินค้า',
        'งานขนส่ง',
        'ความเคลื่อนไหว',
        'ปรับปรุงสต๊อก',
        'รูปหลักฐาน',
        'ทะเบียนรถ',
        'สต๊อกรายวัน',
        'ประวัติแก้ไข',
        'วัสดุสิ้นเปลือง',
        'ประวัติเบิกวัสดุสิ้นเปลือง',
      ]);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('supports user self-service PIN change, admin user re-activation, and vehicle editing', async () => {
    const adminCookie = await loginAs('admin', '5555');

    const bridgeCheck = await req('/api/backups/test', { cookie: adminCookie });
    expect(bridgeCheck.status).toBe(200);
    expect(bridgeCheck.json.mode).toBe('fallback_d1');

    // Create a user, deactivate them, then re-activate them
    const createU = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ทดสอบ จริง', username: 'realtest', password: '1234', role: 'staff', warehouseId: 'BNJ' },
    });
    expect(createU.status).toBe(201);
    const uid = createU.json.id as string;

    // Wrong current password fails
    const uCookie = await loginAs('realtest', '1234');
    const badPw = await req('/api/auth/change-password', {
      method: 'POST',
      cookie: uCookie,
      body: { currentPassword: '9999', newPassword: '5678' },
    });
    expect(badPw.status).toBe(400);

    // Self-service password change succeeds
    const okPw = await req('/api/auth/change-password', {
      method: 'POST',
      cookie: uCookie,
      body: { currentPassword: '1234', newPassword: '5678' },
    });
    expect(okPw.status).toBe(200);
    expect((await req('/api/auth/login', { method: 'POST', body: { username: 'realtest', password: '1234' } })).status).toBe(401);
    await loginAs('realtest', '5678');

    // Disable & re-enable user
    expect((await req(`/api/users/${uid}`, { method: 'DELETE', cookie: adminCookie })).status).toBe(200);
    expect((await req('/api/auth/login', { method: 'POST', body: { username: 'realtest', password: '5678' } })).status).toBe(401);

    expect(
      (
        await req(`/api/users/${uid}`, {
          method: 'PATCH',
          cookie: adminCookie,
          body: { name: 'ทดสอบ จริง', username: 'realtest', isActive: true },
        })
      ).status,
    ).toBe(200);
    await loginAs('realtest', '5678');

    // Edit existing vehicle
    const editVeh = await req('/api/vehicles/v1', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { label: 'รถ 1 · 70-1234 (อัปเดต)', plateNo: '70-1234' },
    });
    expect(editVeh.status).toBe(200);

    // Brute-force login rate limit (8 consecutive failures -> 429)
    for (let i = 0; i < 8; i++) {
      const fail = await req('/api/auth/login', {
        method: 'POST',
        body: { username: 'bruteforce_user', password: 'wrong' },
      });
      expect(fail.status).toBe(401);
    }
    const locked = await req('/api/auth/login', {
      method: 'POST',
      body: { username: 'bruteforce_user', password: 'wrong' },
    });
    expect(locked.status).toBe(429);
  });

  it('handles >120 transfers & movements without hitting D1 100-variable limit and enforces Server-Timing headers', async () => {
    const managerCookie = await loginAs('manee', '4444');
    const now = Date.now();

    // Seed 130 historical received transfers + 130 movements + photos directly to simulate months of traffic (>100 SQLite bind variables)
    const batchStmts: D1PreparedStatement[] = [];
    for (let i = 1; i <= 130; i++) {
      const tid = `T-SCALE-${String(i).padStart(4, '0')}`;
      const mid = `MV-SCALE-${String(i).padStart(4, '0')}`;
      const pid = `PH-SCALE-${String(i).padStart(4, '0')}`;
      batchStmts.push(
        proxy.env.DB.prepare(
          `INSERT INTO transfers
           (id, from_warehouse_id, to_warehouse_id, vehicle_id, vehicle_label, driver_id, driver_name, bucket, status, pick_qty, deliv_qty, recv_qty, recv_by_id, recv_by_name, created_at, delivered_at, received_at)
           VALUES (?, 'BNJ', 'KRT', 'v1', 'รถ 1 · 70-1234', 'u3', 'วิชัย ขับดี', 'inUse', 'received', 10, 10, 10, 'u2', 'สมหญิง รักงาน', ?, ?, ?)`,
        ).bind(tid, now - i * 1000, now - i * 900, now - i * 800),
      );
      batchStmts.push(
        proxy.env.DB.prepare(
          `INSERT INTO movements
           (id, at, type, from_warehouse_id, to_warehouse_id, qty, transfer_id, actor_id, actor_name, note)
           VALUES (?, ?, 'รับเข้า', 'BNJ', 'KRT', 10, ?, 'u2', 'สมหญิง รักงาน', 'รับครบ')`,
        ).bind(mid, now - i * 800, tid),
      );
      batchStmts.push(
        proxy.env.DB.prepare(
          `INSERT INTO photos
           (id, transfer_id, movement_id, kind, storage_provider, file_key, mime_type, size_bytes, taken_by_id, taken_at)
           VALUES (?, ?, ?, 'receive', 'gdrive', ?, 'image/jpeg', 1200, 'u2', ?)`,
        ).bind(pid, tid, mid, `photos/2026-11/${pid}.jpg`, now - i * 800),
      );
    }
    await proxy.env.DB.batch(batchStmts);

    const [trListRes, mvListRes, stockRepRes] = await Promise.all([
      req('/api/transfers', { cookie: managerCookie }),
      req('/api/movements?limit=300', { cookie: managerCookie }),
      req('/api/reports/stock?format=json&warehouse=all', { cookie: managerCookie }),
    ]);

    expect(trListRes.status).toBe(200);
    expect(trListRes.json.transfers.length).toBeGreaterThanOrEqual(130);
    expect(trListRes.res.headers.get('server-timing')).toContain('worker;dur=');
    expect(trListRes.res.headers.get('cache-control')).toBe('no-store');

    expect(mvListRes.status).toBe(200);
    expect(mvListRes.json.movements.length).toBeGreaterThanOrEqual(130);

    expect(stockRepRes.status).toBe(200);
    expect(stockRepRes.json.movements.length).toBeGreaterThanOrEqual(130);
  });

  it('configures alert webhooks safely and dispatches instant test notification', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const staffCookie = await loginAs('somchai', '1111');

    // Non-https or non-admin must be rejected
    expect(
      (
        await req('/api/settings', {
          method: 'PATCH',
          cookie: adminCookie,
          body: { alertWebhookUrl: 'http://insecure.example.com/hook' },
        })
      ).status,
    ).toBe(400);
    expect((await req('/api/alerts/test', { method: 'POST', cookie: staffCookie })).status).toBe(403);

    const saveRes = await req('/api/settings', {
      method: 'PATCH',
      cookie: adminCookie,
      body: {
        alertWebhookUrl: 'https://hooks.example.com/ac-basket-secret-path',
      },
    });
    expect(saveRes.status).toBe(200);
    expect(saveRes.json.settings.alertWebhookConfigured).toBe(true);
    expect(saveRes.json.settings.alertWebhookPreview).toContain('https://hooks.example.com');

    // Regular users only see boolean flags via /api/auth/me (never the secret URL)
    const meStaff = await req('/api/auth/me', { cookie: staffCookie });
    expect(meStaff.status).toBe(200);
    expect(meStaff.json.settings.alertWebhookConfigured).toBe(true);
    expect(meStaff.json.settings.alertWebhookPreview).toBeUndefined();

    // Test alert fires webhook POST
    const origFetch = globalThis.fetch;
    const hooked: any[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://hooks.example.com/ac-basket-secret-path') {
        hooked.push(JSON.parse(String(init?.body || '{}')));
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }
      return origFetch(input, init);
    }) as typeof fetch;

    try {
      const testRes = await req('/api/alerts/test', { method: 'POST', cookie: adminCookie });
      expect(testRes.status).toBe(200);
      expect(testRes.json.channels).toContain('webhook');
      expect(hooked).toHaveLength(1);
      expect(hooked[0].event).toBe('test');
    } finally {
      globalThis.fetch = origFetch;
      // Clear webhook URL so later tests stay hermetic
      await req('/api/settings', {
        method: 'PATCH',
        cookie: adminCookie,
        body: { alertWebhookUrl: '' },
      });
    }
  });

  it('scopes branch managers strictly to their assigned warehouse and active in-transit transfers across the whole system', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const hqManagerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');
    const staffBnjCookie = await loginAs('somchai', '1111');
    const staffKrtCookie = await loginAs('somying', '2222');

    // Create Krabi warehouse and assign a Krabi branch manager
    const createWhRes = await req('/api/warehouses', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'คลังกระบี่', initialEmpty: 40 },
    });
    expect(createWhRes.status).toBe(201);
    const krabiId = createWhRes.json.warehouse.id as string;

    const createMgrRes = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        name: 'ผู้จัดการกระบี่',
        username: 'krabi_mgr',
        password: '7777',
        role: 'manager',
        warehouseId: krabiId,
      },
    });
    expect(createMgrRes.status).toBe(201);
    const krabiCookie = await loginAs('krabi_mgr', '7777');

    // 1. Warehouses & Dashboard scoped to Krabi only (no BNJ/KRT stock leakage)
    const whListRes = await req('/api/warehouses', { cookie: krabiCookie });
    expect(whListRes.status).toBe(200);
    expect(whListRes.json.warehouses).toHaveLength(1);
    expect(whListRes.json.warehouses[0].id).toBe(krabiId);

    const dashRes = await req('/api/dashboard/summary', { cookie: krabiCookie });
    expect(dashRes.status).toBe(200);
    expect(dashRes.json.warehouses).toHaveLength(1);
    expect(dashRes.json.warehouses[0].id).toBe(krabiId);
    expect(dashRes.json.totals.empty).toBe(40);
    expect(dashRes.json.totals.inUse).toBe(0);

    // HQ manager still sees all warehouses (>= 3)
    const hqDashRes = await req('/api/dashboard/summary', { cookie: hqManagerCookie });
    expect(hqDashRes.status).toBe(200);
    expect(hqDashRes.json.warehouses.length).toBeGreaterThanOrEqual(3);

    // 2. Other-warehouse reads/writes & global creations must return 403
    expect((await req('/api/warehouses/BNJ/summary', { cookie: krabiCookie })).status).toBe(403);
    expect(
      (
        await req('/api/warehouses', {
          method: 'POST',
          cookie: krabiCookie,
          body: { name: 'คลังเถื่อน', initialEmpty: 10 },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('/api/warehouses/BNJ', {
          method: 'PATCH',
          cookie: krabiCookie,
          body: { name: 'แก้คลังอื่น' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('/api/warehouses/BNJ/bucket-move', {
          method: 'POST',
          cookie: krabiCookie,
          body: { fromBucket: 'empty', toBucket: 'inUse', qty: 1 },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req('/api/warehouses/BNJ/adjustments', {
          method: 'POST',
          cookie: krabiCookie,
          body: {
            rows: [
              { bucket: 'inUse', after: 1, note: '' },
              { bucket: 'empty', after: 1, note: '' },
              { bucket: 'damaged', after: 0, note: '' },
              { bucket: 'destroy', after: 0, note: '' },
            ],
          },
        })
      ).status,
    ).toBe(403);
    expect((await req('/api/warehouses/BNJ/adjustment-reports', { cookie: krabiCookie })).status).toBe(403);
    expect((await req('/api/movements?warehouseId=BNJ', { cookie: krabiCookie })).status).toBe(403);
    expect((await req('/api/reports/stock?format=json&warehouse=KRT', { cookie: krabiCookie })).status).toBe(403);
    expect((await req('/api/reports/daily-snapshots?warehouse=BNJ', { cookie: krabiCookie })).status).toBe(403);
    expect((await req('/api/reports/daily-snapshots?warehouse=ALL', { cookie: krabiCookie })).status).toBe(403);
    expect((await req('/api/transfers?warehouseId=BNJ', { cookie: krabiCookie })).status).toBe(403);
    expect(
      (
        await req('/api/vehicles', {
          method: 'POST',
          cookie: krabiCookie,
          body: { label: 'รถเถื่อน', plateNo: '99-9999' },
        })
      ).status,
    ).toBe(403);
    expect((await req('/api/users', { cookie: krabiCookie })).status).toBe(403);
    expect((await req('/api/audit', { cookie: krabiCookie })).status).toBe(403);
    expect((await req('/api/settings', { cookie: krabiCookie })).status).toBe(403);
    expect((await req('/api/backups', { cookie: krabiCookie })).status).toBe(403);

    // 3. Branch manager CAN manage/adjust their own warehouse and query own daily snapshots/stock reports
    expect((await req(`/api/warehouses/${krabiId}/summary`, { cookie: krabiCookie })).status).toBe(200);
    expect(
      (
        await req(`/api/warehouses/${krabiId}/bucket-move`, {
          method: 'POST',
          cookie: krabiCookie,
          body: { fromBucket: 'empty', toBucket: 'inUse', qty: 10, note: 'เปิดใช้งานกระบี่' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(`/api/warehouses/${krabiId}/adjustments`, {
          method: 'POST',
          cookie: krabiCookie,
          body: {
            rows: [
              { bucket: 'inUse', after: 12, note: 'เพิ่ม 2' },
              { bucket: 'empty', after: 30, note: '' },
              { bucket: 'damaged', after: 0, note: '' },
              { bucket: 'destroy', after: 0, note: '' },
            ],
          },
        })
      ).status,
    ).toBe(201);
    expect((await req(`/api/warehouses/${krabiId}/adjustment-reports`, { cookie: krabiCookie })).status).toBe(200);
    expect((await req(`/api/reports/daily-snapshots?warehouse=${krabiId}`, { cookie: krabiCookie })).status).toBe(200);

    // Even when requesting warehouse=all, movements & stock reports force Krabi scope (zero BNJ/KRT leakage)
    const krabiMoves = await req('/api/movements', { cookie: krabiCookie });
    expect(krabiMoves.status).toBe(200);
    expect(
      krabiMoves.json.movements.every(
        (m: any) => m.fromWarehouseId === krabiId || m.toWarehouseId === krabiId,
      ),
    ).toBe(true);

    const krabiReportJson = await req('/api/reports/stock?format=json&warehouse=all', { cookie: krabiCookie });
    expect(krabiReportJson.status).toBe(200);
    expect(krabiReportJson.json.cards).toHaveLength(1);
    expect(krabiReportJson.json.cards[0].name).toBe('คลังกระบี่');

    const krabiXlsxRes = await app.fetch(
      new Request('http://localhost/api/reports/stock?format=xlsx&warehouse=all', {
        headers: { Cookie: krabiCookie },
      }),
      proxy.env,
      execCtx(),
    );
    expect(krabiXlsxRes.status).toBe(200);
    const { unzipSync, strFromU8 } = await import('fflate');
    const xlsxZip = unzipSync(new Uint8Array(await krabiXlsxRes.arrayBuffer()));
    const sheet1Xml = strFromU8(xlsxZip['xl/worksheets/sheet1.xml']);
    const sheet2Xml = strFromU8(xlsxZip['xl/worksheets/sheet2.xml']);
    expect(sheet1Xml).toContain('คลังกระบี่');
    expect(sheet1Xml).not.toContain('คลังบางน้ำจืด');
    expect(sheet1Xml).not.toContain('คลังโคราช');
    expect(sheet2Xml).not.toContain('คลังบางน้ำจืด');
    expect(sheet2Xml).not.toContain('คลังโคราช');

    // 4. Transfer & Photo RBAC:
    // Damage photo at BNJ must be hidden from KRT staff, driver, and Krabi manager
    const bnjDmgPhoto = await uploadDummyPhoto(staffBnjCookie, 'damage');
    const bnjDmg = await req('/api/damages', {
      method: 'POST',
      cookie: staffBnjCookie,
      body: { warehouseId: 'BNJ', qty: 1, photoIds: [bnjDmgPhoto], note: 'เทสสิทธิ์รูป' },
    });
    expect(bnjDmg.status).toBe(201);
    expect((await req(`/api/photos/${bnjDmgPhoto}`, { cookie: staffBnjCookie })).status).toBe(200);
    expect((await req(`/api/photos/${bnjDmgPhoto}`, { cookie: staffKrtCookie })).status).toBe(403);
    expect((await req(`/api/photos/${bnjDmgPhoto}`, { cookie: driverCookie })).status).toBe(403);
    expect((await req(`/api/photos/${bnjDmgPhoto}`, { cookie: krabiCookie })).status).toBe(403);
    expect((await req(`/api/photos/${bnjDmgPhoto}`, { cookie: hqManagerCookie })).status).toBe(200);

    // Driver picks 15 baskets at BNJ (status='transit'): visible in Krabi's in-transit + photo allowed
    const pickBnjPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const bnjPick = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', vehicleId: 'v1', qty: 15, photoIds: [pickBnjPhoto] },
    });
    expect(bnjPick.status).toBe(201);
    const bnjToKrtId = bnjPick.json.transfer.id as string;

    const krabiTrTransit = await req('/api/transfers', { cookie: krabiCookie });
    expect(krabiTrTransit.json.transfers.some((t: any) => t.id === bnjToKrtId && t.status === 'transit')).toBe(true);
    expect((await req(`/api/photos/${pickBnjPhoto}`, { cookie: krabiCookie })).status).toBe(200);
    const dashWhileTransit = await req('/api/dashboard/summary', { cookie: krabiCookie });
    expect(dashWhileTransit.json.totals.transit).toBeGreaterThanOrEqual(15);

    // Once driver delivers that shipment to KRT (not Krabi), Krabi can NO LONGER see it, receive it, resolve it, or view its photos
    const delivKrtPhoto = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${bnjToKrtId}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: 'KRT', qty: 14, photoIds: [delivKrtPhoto] },
        })
      ).status,
    ).toBe(200);

    const krabiTrAfterKrtDeliv = await req('/api/transfers', { cookie: krabiCookie });
    expect(krabiTrAfterKrtDeliv.json.transfers.some((t: any) => t.id === bnjToKrtId)).toBe(false);
    expect((await req(`/api/photos/${pickBnjPhoto}`, { cookie: krabiCookie })).status).toBe(403);
    expect((await req(`/api/photos/${delivKrtPhoto}`, { cookie: krabiCookie })).status).toBe(403);
    expect(
      (
        await req(`/api/transfers/${bnjToKrtId}/receive`, {
          method: 'POST',
          cookie: krabiCookie,
          body: { qty: 14, note: 'ลองรับข้ามสาขา', photoIds: [] },
        })
      ).status,
    ).toBe(403);

    // KRT receives short (status='diff') -> Krabi cannot resolve KRT's diff
    const krtRecvPhoto = await uploadDummyPhoto(staffKrtCookie, 'receive');
    expect(
      (
        await req(`/api/transfers/${bnjToKrtId}/receive`, {
          method: 'POST',
          cookie: staffKrtCookie,
          body: { qty: 14, note: 'ขาด 1 ใบ', photoIds: [krtRecvPhoto] },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(`/api/transfers/${bnjToKrtId}/resolve`, {
          method: 'POST',
          cookie: krabiCookie,
          body: { result: 'lost', note: 'ลองปิดข้ามสาขา' },
        })
      ).status,
    ).toBe(403);

    // Driver picks 12 baskets from BNJ and delivers 10 to Krabi -> Krabi CAN receive & resolve its own transfer
    const pickToKrabiPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const pickToKrabi = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', vehicleId: 'v1', qty: 12, photoIds: [pickToKrabiPhoto] },
    });
    expect(pickToKrabi.status).toBe(201);
    const toKrabiId = pickToKrabi.json.transfer.id as string;

    const delivToKrabiPhoto = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${toKrabiId}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: krabiId, qty: 10, photoIds: [delivToKrabiPhoto] },
        })
      ).status,
    ).toBe(200);

    const krabiBeforeRecvDash = await req('/api/dashboard/summary', { cookie: krabiCookie });
    expect(krabiBeforeRecvDash.json.totals.pendingReceiveCount).toBe(1);

    const krabiRecvPhoto = await uploadDummyPhoto(krabiCookie, 'receive');
    const krabiRecvRes = await req(`/api/transfers/${toKrabiId}/receive`, {
      method: 'POST',
      cookie: krabiCookie,
      body: { qty: 10, note: 'ขาดระหว่างทาง 2 ใบ', photoIds: [krabiRecvPhoto] },
    });
    expect(krabiRecvRes.status).toBe(200);
    expect(krabiRecvRes.json.transfer.status).toBe('diff');

    const krabiResolveRes = await req(`/api/transfers/${toKrabiId}/resolve`, {
      method: 'POST',
      cookie: krabiCookie,
      body: { result: 'found', note: 'พบครบที่ท่าเรือกระบี่' },
    });
    expect(krabiResolveRes.status).toBe(200);
    expect(krabiResolveRes.json.transfer.status).toBe('resolved');

    const krabiFinalDash = await req('/api/dashboard/summary', { cookie: krabiCookie });
    expect(krabiFinalDash.json.totals.pendingReceiveCount).toBe(0);
    expect(krabiFinalDash.json.totals.diffCount).toBe(0);
    expect(krabiFinalDash.json.warehouses[0].inUse).toBe(24);

    // 5. Reassigning a branch manager's warehouse revokes old session & switches scope immediately on re-login
    const krabiMgrId = createMgrRes.json.id as string;
    const reassignRes = await req(`/api/users/${krabiMgrId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { name: 'ผู้จัดการย้ายคลัง', username: 'krabi_mgr', warehouseId: 'BNJ' },
    });
    expect(reassignRes.status).toBe(200);
    expect((await req('/api/dashboard/summary', { cookie: krabiCookie })).status).toBe(401);

    const movedCookie = await loginAs('krabi_mgr', '7777');
    const movedDash = await req('/api/dashboard/summary', { cookie: movedCookie });
    expect(movedDash.status).toBe(200);
    expect(movedDash.json.warehouses).toHaveLength(1);
    expect(movedDash.json.warehouses[0].id).toBe('BNJ');
    expect((await req(`/api/warehouses/${krabiId}/summary`, { cookie: movedCookie })).status).toBe(403);
  });

  it('allows only Admin to cancel/reject transit or pending transfers with audit, stock restoration, and zero-sum preservation', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const hqManagerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');
    const staffBnjCookie = await loginAs('somchai', '1111');

    const beforeDash = await req('/api/dashboard/summary', { cookie: adminCookie });
    const initialTotal = beforeDash.json.totals.total as number;
    const bnjBefore = beforeDash.json.warehouses.find((w: any) => w.id === 'BNJ');

    // Case A: Cancel while in 'transit' (e.g. driver keyed wrong qty)
    const p1 = await uploadDummyPhoto(driverCookie, 'pick');
    const trA = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', vehicleId: 'v1', qty: 25, photoIds: [p1] },
    });
    expect(trA.status).toBe(201);
    const idA = trA.json.transfer.id as string;

    // Non-admin roles MUST get 403; empty reason MUST get 400
    expect(
      (await req(`/api/transfers/${idA}/cancel`, { method: 'POST', cookie: hqManagerCookie, body: { reason: 'ลอง' } })).status,
    ).toBe(403);
    expect(
      (await req(`/api/transfers/${idA}/cancel`, { method: 'POST', cookie: driverCookie, body: { reason: 'ลอง' } })).status,
    ).toBe(403);
    expect(
      (await req(`/api/transfers/${idA}/cancel`, { method: 'POST', cookie: staffBnjCookie, body: { reason: 'ลอง' } })).status,
    ).toBe(403);
    expect(
      (await req(`/api/transfers/${idA}/cancel`, { method: 'POST', cookie: adminCookie, body: { reason: '   ' } })).status,
    ).toBe(400);

    // Admin cancels with idempotencyKey -> returns 25 baskets to BNJ.inUse + keeps photo & ledger + preserves zero-sum
    const cancelRes = await req(`/api/transfers/${idA}/cancel`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'พนักงานคีย์จำนวนเบิกผิด', idempotencyKey: 'cancel-idem-a' },
    });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.json.transfer.status).toBe('cancelled');
    expect(cancelRes.json.transfer.cancelReason).toBe('พนักงานคีย์จำนวนเบิกผิด');
    expect(cancelRes.json.transfer.pickPhotos).toHaveLength(1);

    // Idempotent replay does NOT double-credit inUse
    const cancelDup = await req(`/api/transfers/${idA}/cancel`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'ซ้ำ', idempotencyKey: 'cancel-idem-a' },
    });
    expect(cancelDup.status).toBe(200);
    expect(cancelDup.json.deduplicated).toBe(true);

    // Repeating without idempotencyKey on already-cancelled job returns 409; driver cannot deliver it either
    expect(
      (await req(`/api/transfers/${idA}/cancel`, { method: 'POST', cookie: adminCookie, body: { reason: 'ซ้ำ2' } })).status,
    ).toBe(409);
    const delivCancelledPhoto = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${idA}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: 'KRT', qty: 25, photoIds: [delivCancelledPhoto] },
        })
      ).status,
    ).toBe(409);

    const afterDashA = await req('/api/dashboard/summary', { cookie: adminCookie });
    const bnjAfterA = afterDashA.json.warehouses.find((w: any) => w.id === 'BNJ');
    expect(bnjAfterA.inUse).toBe(bnjBefore.inUse);
    expect(afterDashA.json.totals.total).toBe(initialTotal);

    // Case B: Cancel while in 'mgr' (before warehouse staff/manager clicks receive)
    const p2 = await uploadDummyPhoto(driverCookie, 'pick');
    const trB = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', vehicleId: 'v1', qty: 15, photoIds: [p2] },
    });
    const idB = trB.json.transfer.id as string;
    const p2d = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${idB}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: 'KRT', qty: 15, photoIds: [p2d] },
        })
      ).status,
    ).toBe(200);

    const cancelB = await req(`/api/transfers/${idB}/cancel`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'ตีกลับคลังต้นทาง' },
    });
    expect(cancelB.status).toBe(200);
    expect(cancelB.json.transfer.status).toBe('cancelled');
    expect(
      (
        await req(`/api/transfers/${idB}/receive`, {
          method: 'POST',
          cookie: hqManagerCookie,
          body: { qty: 15, note: '', photoIds: [] },
        })
      ).status,
    ).toBe(409);

    const afterDashB = await req('/api/dashboard/summary', { cookie: adminCookie });
    expect(afterDashB.json.totals.total).toBe(initialTotal);
    const mvRes = await req('/api/movements?warehouseId=BNJ', { cookie: adminCookie });
    expect(mvRes.json.movements.some((m: any) => m.type === 'ยกเลิกงาน' && m.transferId === idA)).toBe(true);
    const auditRes = await req('/api/audit', { cookie: adminCookie });
    expect(auditRes.json.logs.some((l: any) => l.action === 'ยกเลิก/ตีกลับงาน' && l.detail.includes(idA))).toBe(true);
  });

  it('supports multiple basket types with HQ/Admin RBAC, safety guards, per-type sync, transfers, reports, and zero-sum conservation', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const hqManagerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');
    const staffBnjCookie = await loginAs('somchai', '1111');
    const staffKrtCookie = await loginAs('somying', '2222');

    // Create a branch manager scoped to BNJ to verify 403 on basket-type writes
    const bmUser = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ผจก.สาขาบางน้ำจืด', username: 'bm_bnj_bt', password: '8888', role: 'manager', warehouseId: 'BNJ' },
    });
    expect(bmUser.status).toBe(201);
    const branchMgrCookie = await loginAs('bm_bnj_bt', '8888');

    // 1. RBAC: Branch Manager, Staff, Driver CANNOT create/edit/delete basket types (403)
    for (const c of [branchMgrCookie, staffBnjCookie, driverCookie]) {
      expect(
        (await req('/api/basket-types', { method: 'POST', cookie: c, body: { name: 'ห้ามสร้าง', code: 'NOPE' } })).status,
      ).toBe(403);
      expect(
        (await req('/api/basket-types/STD', { method: 'PATCH', cookie: c, body: { name: 'แก้ไม่ได้' } })).status,
      ).toBe(403);
      expect((await req('/api/basket-types/STD', { method: 'DELETE', cookie: c })).status).toBe(403);
    }

    // Cannot deactivate the last active basket type ('STD') -> 409
    expect(
      (await req('/api/basket-types/STD', { method: 'PATCH', cookie: hqManagerCookie, body: { isActive: false } })).status,
    ).toBe(409);

    // 2. HQ Manager CAN create a new basket type; Admin CAN edit it & create another temporary type to test delete
    const createLarge = await req('/api/basket-types', {
      method: 'POST',
      cookie: hqManagerCookie,
      body: { name: 'ตะกร้าใหญ่ สีเขียว', code: 'LARGE-GRN', colorHex: '#059669' },
    });
    expect(createLarge.status).toBe(201);
    const largeId = createLarge.json.basketType.id as string;
    expect(createLarge.json.basketType.code).toBe('LARGE-GRN');

    const editLarge = await req(`/api/basket-types/${largeId}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { name: 'ตะกร้าใหญ่ เขียวสด', colorHex: '#10b981' },
    });
    expect(editLarge.status).toBe(200);
    expect(editLarge.json.basketType.name).toBe('ตะกร้าใหญ่ เขียวสด');

    // Create an unused type -> deactivate -> reactivate -> delete cleanly
    const createTmp = await req('/api/basket-types', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ตะกร้าชั่วคราว', code: 'TMP-01' },
    });
    expect(createTmp.status).toBe(201);
    const tmpId = createTmp.json.basketType.id as string;
    expect(
      (await req(`/api/basket-types/${tmpId}`, { method: 'PATCH', cookie: hqManagerCookie, body: { isActive: false } })).status,
    ).toBe(200);
    expect(
      (await req(`/api/basket-types/${tmpId}`, { method: 'PATCH', cookie: hqManagerCookie, body: { isActive: true } })).status,
    ).toBe(200);
    expect((await req(`/api/basket-types/${tmpId}`, { method: 'DELETE', cookie: hqManagerCookie })).status).toBe(200);

    // 3. Baseline snapshot for STD and global totals
    const beforeAll = await req('/api/dashboard/summary', { cookie: adminCookie });
    const beforeStd = await req('/api/dashboard/summary?basketTypeId=STD', { cookie: adminCookie });
    const stdTotalBefore = beforeStd.json.totals.total as number;
    const allTotalBefore = beforeAll.json.totals.total as number;

    // 4. Add initial stock of `largeId` to BNJ via Adjustment (50 inUse, 30 empty)
    const adjLarge = await req('/api/warehouses/BNJ/adjustments', {
      method: 'POST',
      cookie: hqManagerCookie,
      body: {
        basketTypeId: largeId,
        idempotencyKey: 'adj-large-init-1',
        rows: [
          { bucket: 'inUse', after: 50, note: 'รับเข้าใหม่' },
          { bucket: 'empty', after: 30, note: 'สำรองคลัง' },
          { bucket: 'damaged', after: 0, note: '' },
          { bucket: 'destroy', after: 0, note: '' },
        ],
      },
    });
    expect(adjLarge.status).toBe(201);

    // Safety guard: cannot deactivate OR delete `largeId` while it has stock > 0
    expect(
      (await req(`/api/basket-types/${largeId}`, { method: 'PATCH', cookie: adminCookie, body: { isActive: false } })).status,
    ).toBe(409);
    expect((await req(`/api/basket-types/${largeId}`, { method: 'DELETE', cookie: adminCookie })).status).toBe(409);

    // 5. Full lifecycle on `largeId`:
    // - Staff CANNOT move inUse -> empty on /bucket-move (403); HQ Manager moves 10 inUse -> empty at BNJ (now 40 inUse, 40 empty)
    const staffCleanBlocked = await req('/api/warehouses/BNJ/bucket-move', {
      method: 'POST',
      cookie: staffBnjCookie,
      body: { fromBucket: 'inUse', toBucket: 'empty', qty: 10, basketTypeId: largeId, note: 'ล้างใหญ่' },
    });
    expect(staffCleanBlocked.status).toBe(403);

    const cleanRes = await req('/api/warehouses/BNJ/bucket-move', {
      method: 'POST',
      cookie: hqManagerCookie,
      body: { fromBucket: 'inUse', toBucket: 'empty', qty: 10, basketTypeId: largeId, note: 'ล้างใหญ่' },
    });
    expect(cleanRes.status).toBe(200);

    // - Staff reports 5 damaged from empty at BNJ (now 40 inUse, 35 empty, 5 damaged)
    const dmgPhoto = await uploadDummyPhoto(staffBnjCookie, 'damage');
    const dmgRes = await req('/api/damages', {
      method: 'POST',
      cookie: staffBnjCookie,
      body: { warehouseId: 'BNJ', basketTypeId: largeId, qty: 5, photoIds: [dmgPhoto], note: 'แตกขอบ' },
    });
    expect(dmgRes.status).toBe(201);

    // - Driver picks 20 of `largeId` from BNJ (BNJ large inUse -> 20, transit -> 20)
    const pickPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const trPick = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', vehicleId: 'v1', basketTypeId: largeId, qty: 20, photoIds: [pickPhoto] },
    });
    expect(trPick.status).toBe(201);
    expect(trPick.json.transfer.basketTypeId).toBe(largeId);
    const largeTrId = trPick.json.transfer.id as string;

    // - Driver delivers 20 to KRT
    const delivPhoto = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${largeTrId}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: 'KRT', qty: 20, photoIds: [delivPhoto] },
        })
      ).status,
    ).toBe(200);

    // - KRT staff receives 18 (short 2 -> status 'diff', KRT large inUse = 18, review = 2)
    const recvPhoto = await uploadDummyPhoto(staffKrtCookie, 'receive');
    const recvRes = await req(`/api/transfers/${largeTrId}/receive`, {
      method: 'POST',
      cookie: staffKrtCookie,
      body: { qty: 18, note: 'ขาด 2 ใบ', photoIds: [recvPhoto] },
    });
    expect(recvRes.status).toBe(200);
    expect(recvRes.json.transfer.status).toBe('diff');

    // - HQ manager resolves 2 missing as 'found' -> KRT large inUse = 20, review = 0
    const resvRes = await req(`/api/transfers/${largeTrId}/resolve`, {
      method: 'POST',
      cookie: hqManagerCookie,
      body: { result: 'found', note: 'เจอครบหลังรถ' },
    });
    expect(resvRes.status).toBe(200);

    // - Driver picks 6 more of `largeId` from BNJ, then Admin cancels -> returns 6 to BNJ `largeId` inUse!
    const pickCancelPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const trCancel = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', vehicleId: 'v1', basketTypeId: largeId, qty: 6, photoIds: [pickCancelPhoto] },
    });
    expect(trCancel.status).toBe(201);
    const cancelLargeRes = await req(`/api/transfers/${trCancel.json.transfer.id}/cancel`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'คีย์ชนิดตะกร้าผิด' },
    });
    expect(cancelLargeRes.status).toBe(200);

    // 6. Verify Conservation Invariants (Per-Type, STD untouched, and Global Dual-Sync!)
    const afterLarge = await req(`/api/dashboard/summary?basketTypeId=${largeId}`, { cookie: adminCookie });
    const afterStd = await req('/api/dashboard/summary?basketTypeId=STD', { cookie: adminCookie });
    const afterAll = await req('/api/dashboard/summary', { cookie: adminCookie });

    expect(afterLarge.json.totals.total).toBe(80);
    const bnjLarge = afterLarge.json.warehouses.find((w: any) => w.id === 'BNJ');
    const krtLarge = afterLarge.json.warehouses.find((w: any) => w.id === 'KRT');
    expect(bnjLarge.inUse).toBe(20);
    expect(bnjLarge.empty).toBe(35);
    expect(bnjLarge.damaged).toBe(5);
    expect(krtLarge.inUse).toBe(20);

    // STD must be completely unaffected
    expect(afterStd.json.totals.total).toBe(stdTotalBefore);
    // Global total must equal beforeAll + 80 added
    expect(afterAll.json.totals.total).toBe(allTotalBefore + 80);

    // Dual-sync invariant directly in SQLite: warehouses === SUM(warehouse_basket_stocks)
    const drift = await proxy.env.DB.prepare(
      `SELECT w.id
       FROM warehouses w
       LEFT JOIN (
         SELECT warehouse_id,
                SUM(in_use) AS s_in_use,
                SUM(empty) AS s_empty,
                SUM(damaged) AS s_damaged,
                SUM(destroy) AS s_destroy
         FROM warehouse_basket_stocks
         GROUP BY warehouse_id
       ) s ON s.warehouse_id = w.id
       WHERE w.in_use != COALESCE(s.s_in_use, 0)
          OR w.empty != COALESCE(s.s_empty, 0)
          OR w.damaged != COALESCE(s.s_damaged, 0)
          OR w.destroy != COALESCE(s.s_destroy, 0)`,
    ).all();
    expect(drift.results).toHaveLength(0);

    // 7. Verify per-type Stock Report JSON & XLSX include the basket type label
    const repJson = await req(`/api/reports/stock?format=json&warehouse=all&basketTypeId=${largeId}`, {
      cookie: adminCookie,
    });
    expect(repJson.status).toBe(200);
    expect(repJson.json.cards[0].rows.find((r: any) => r.key === 'total').value).toBe(80);

    const xlsxRes = await app.fetch(
      new Request(`http://localhost/api/reports/stock?format=xlsx&warehouse=all&basketTypeId=${largeId}`, {
        headers: { Cookie: adminCookie },
      }),
      proxy.env,
      execCtx(),
    );
    expect(xlsxRes.status).toBe(200);
    const { unzipSync, strFromU8 } = await import('fflate');
    const zip = unzipSync(new Uint8Array(await xlsxRes.arrayBuffer()));
    const s1 = strFromU8(zip['xl/worksheets/sheet1.xml']);
    const s2 = strFromU8(zip['xl/worksheets/sheet2.xml']);
    expect(s1).toContain('ตะกร้าใหญ่ เขียวสด');
    expect(s2).toContain('ประเภทวัสดุ');
    expect(s2).toContain('ตะกร้าใหญ่ เขียวสด');
  });

  it('lets only Admin deactivate (soft delete) a warehouse after stock, pending transfers and users are cleared', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const managerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');

    const createRes = await req('/api/warehouses', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'คลังทดสอบปิด', initialEmpty: 10 },
    });
    expect(createRes.status).toBe(201);
    const whId = createRes.json.warehouse.id as string;

    // RBAC: HQ manager / driver cannot deactivate
    expect((await req(`/api/warehouses/${whId}`, { method: 'DELETE', cookie: managerCookie })).status).toBe(403);
    expect((await req(`/api/warehouses/${whId}`, { method: 'DELETE', cookie: driverCookie })).status).toBe(403);

    const toInUse = await req(`/api/warehouses/${whId}/adjustments`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        rows: [
          { bucket: 'inUse', after: 10, note: '' },
          { bucket: 'empty', after: 0, note: '' },
          { bucket: 'damaged', after: 0, note: '' },
          { bucket: 'destroy', after: 0, note: '' },
        ],
        idempotencyKey: 'adj-deact-0',
      },
    });
    expect(toInUse.status).toBe(201);

    // 1. Pending transfer blocks (pick 4 -> transit)
    const photoId = await uploadDummyPhoto(driverCookie, 'pick');
    const pick = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: whId, vehicleId: 'v1', qty: 4, photoIds: [photoId], idempotencyKey: 'idem-deact-1' },
    });
    expect(pick.status).toBe(201);
    const blockedTransit = await req(`/api/warehouses/${whId}`, { method: 'DELETE', cookie: adminCookie });
    expect(blockedTransit.status).toBe(409);
    expect(blockedTransit.json.error).toContain('งานขนส่ง');

    const cancel = await req(`/api/transfers/${pick.json.transfer.id}/cancel`, {
      method: 'POST',
      cookie: adminCookie,
      body: { reason: 'ทดสอบปิดคลัง' },
    });
    expect(cancel.status).toBe(200);

    // 2. Remaining stock blocks
    const blockedStock = await req(`/api/warehouses/${whId}`, { method: 'DELETE', cookie: adminCookie });
    expect(blockedStock.status).toBe(409);
    expect(blockedStock.json.error).toContain('คงเหลือ 10');

    const adj = await req(`/api/warehouses/${whId}/adjustments`, {
      method: 'POST',
      cookie: adminCookie,
      body: {
        rows: [
          { bucket: 'inUse', after: 0, note: 'ย้ายออกก่อนปิดคลัง' },
          { bucket: 'empty', after: 0, note: '' },
          { bucket: 'damaged', after: 0, note: '' },
          { bucket: 'destroy', after: 0, note: '' },
        ],
        idempotencyKey: 'adj-deact-1',
      },
    });
    expect(adj.status).toBe(201);

    // 3. Assigned active user blocks
    const userRes = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'พนักงานคลังปิด', username: 'deact_staff', password: '8888', role: 'staff', warehouseId: whId },
    });
    expect(userRes.status).toBe(201);
    const blockedUser = await req(`/api/warehouses/${whId}`, { method: 'DELETE', cookie: adminCookie });
    expect(blockedUser.status).toBe(409);
    expect(blockedUser.json.error).toContain('พนักงานคลังปิด');

    const moveUser = await req(`/api/users/${userRes.json.id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { name: 'พนักงานคลังปิด', username: 'deact_staff', role: 'staff', warehouseId: 'BNJ' },
    });
    expect(moveUser.status).toBe(200);

    // Create a dormant (inactive) user assigned to whId BEFORE deactivating whId, to verify re-activation guard!
    const dormantUser = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'พนักงานรอพักงาน', username: 'dormant_staff', password: '8888', role: 'staff', warehouseId: whId },
    });
    expect(dormantUser.status).toBe(201);
    expect((await req(`/api/users/${dormantUser.json.id}`, { method: 'DELETE', cookie: adminCookie })).status).toBe(200);

    // Success
    const ok = await req(`/api/warehouses/${whId}`, { method: 'DELETE', cookie: adminCookie });
    expect(ok.status).toBe(200);
    expect(ok.json.ok).toBe(true);

    const list = await req('/api/warehouses', { cookie: adminCookie });
    expect(list.json.warehouses.some((w: { id: string }) => w.id === whId)).toBe(false);
    expect((await req(`/api/warehouses/${whId}`, { method: 'DELETE', cookie: adminCookie })).status).toBe(404);

    // GET /api/warehouses?all=1 exposes inactive warehouses to Admin ONLY
    const mgrAllList = await req('/api/warehouses?all=1', { cookie: managerCookie });
    expect(mgrAllList.json.warehouses.some((w: { id: string }) => w.id === whId)).toBe(false);
    const adminAllList = await req('/api/warehouses?all=1', { cookie: adminCookie });
    const inactiveEntry = adminAllList.json.warehouses.find((w: { id: string }) => w.id === whId);
    expect(inactiveEntry).toBeDefined();
    expect(inactiveEntry.isActive).toBe(false);

    // Cannot assign users OR re-activate an existing dormant user bound to the deactivated warehouse!
    const assignAgain = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'x', username: 'deact_staff2', password: '8888', role: 'staff', warehouseId: whId },
    });
    expect(assignAgain.status).toBe(400);
    const reactivateDormantBlocked = await req(`/api/users/${dormantUser.json.id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { name: 'พนักงานรอพักงาน', username: 'dormant_staff', isActive: true },
    });
    expect(reactivateDormantBlocked.status).toBe(400);

    const row = await proxy.env.DB.prepare('SELECT is_active FROM warehouses WHERE id = ?').bind(whId).first<{ is_active: number }>();
    expect(row?.is_active).toBe(0);
    const auditDeact = await proxy.env.DB.prepare('SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ?').bind('ปิดใช้งานคลัง').first<{ cnt: number }>();
    expect(Number(auditDeact?.cnt)).toBe(1);

    // Reactivate warehouse (Admin only): non-admin -> 403, admin -> 200 & reappears in list
    expect((await req(`/api/warehouses/${whId}/reactivate`, { method: 'POST', cookie: managerCookie })).status).toBe(403);
    expect((await req(`/api/warehouses/${whId}/reactivate`, { method: 'POST', cookie: driverCookie })).status).toBe(403);
    const reactivateRes = await req(`/api/warehouses/${whId}/reactivate`, { method: 'POST', cookie: adminCookie });
    expect(reactivateRes.status).toBe(200);
    expect(reactivateRes.json.ok).toBe(true);
    expect(reactivateRes.json.warehouse.isActive).toBe(true);
    expect((await req(`/api/warehouses/${whId}/reactivate`, { method: 'POST', cookie: adminCookie })).status).toBe(409);

    const listAfterReactivate = await req('/api/warehouses', { cookie: adminCookie });
    expect(listAfterReactivate.json.warehouses.some((w: { id: string; isActive: boolean }) => w.id === whId && w.isActive)).toBe(true);
    const auditReact = await proxy.env.DB.prepare('SELECT COUNT(*) AS cnt FROM audit_logs WHERE action = ?').bind('เปิดใช้งานคลัง').first<{ cnt: number }>();
    expect(Number(auditReact?.cnt)).toBe(1);

    // Dormant user bound to reactivated warehouse can now be re-activated safely
    const reactivateDormantOk = await req(`/api/users/${dormantUser.json.id}`, {
      method: 'PATCH',
      cookie: adminCookie,
      body: { name: 'พนักงานรอพักงาน', username: 'dormant_staff', isActive: true },
    });
    expect(reactivateDormantOk.status).toBe(200);
  });

  it('supports same-warehouse round-trip delivery, warehouse color editing, custom bucket labels, per-type reports, and safe vehicle deletion', async () => {
    const driverCookie = await loginAs('wichai', '3333');
    const staffCookie = await loginAs('somchai', '1111');
    const hqManagerCookie = await loginAs('manee', '4444');
    const krabiCookie = await loginAs('krabi_mgr', '7777');
    const adminCookie = await loginAs('admin', '5555');

    // 1. Same-warehouse delivery destination (BNJ -> BNJ)
    const beforeDash = await req('/api/dashboard/summary', { cookie: hqManagerCookie });
    const bnjBefore = beforeDash.json.warehouses.find((w: any) => w.id === 'BNJ');
    const pickPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const pickRes = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: {
        fromWarehouseId: 'BNJ',
        vehicleId: 'v1',
        qty: 5,
        photoIds: [pickPhoto],
        idempotencyKey: 'same-wh-pick-1',
      },
    });
    expect(pickRes.status).toBe(201);
    const trId = pickRes.json.transfer.id;

    const delivPhoto = await uploadDummyPhoto(driverCookie, 'deliver');
    const delivRes = await req(`/api/transfers/${trId}/deliver`, {
      method: 'POST',
      cookie: driverCookie,
      body: {
        toWarehouseId: 'BNJ',
        qty: 5,
        photoIds: [delivPhoto],
        idempotencyKey: 'same-wh-deliv-1',
      },
    });
    expect(delivRes.status).toBe(200);
    expect(delivRes.json.transfer.fromWarehouseId).toBe('BNJ');
    expect(delivRes.json.transfer.toWarehouseId).toBe('BNJ');
    expect(delivRes.json.transfer.status).toBe('mgr');

    // Verify totals do not double-count transit when from === to
    const midDash = await req('/api/dashboard/summary', { cookie: hqManagerCookie });
    expect(midDash.json.totals.total).toBe(beforeDash.json.totals.total);

    const recvPhoto = await uploadDummyPhoto(staffCookie, 'receive');
    const recvRes = await req(`/api/transfers/${trId}/receive`, {
      method: 'POST',
      cookie: staffCookie,
      body: { qty: 5, note: 'รับคืนเข้าคลังเดิม', photoIds: [recvPhoto], idempotencyKey: 'same-wh-recv-1' },
    });
    expect(recvRes.status).toBe(200);
    const afterDash = await req('/api/dashboard/summary', { cookie: hqManagerCookie });
    const bnjAfter = afterDash.json.warehouses.find((w: any) => w.id === 'BNJ');
    expect(bnjAfter.inUse).toBe(bnjBefore.inUse);

    // 2. Create warehouse with custom color + edit warehouse color
    const createColorWh = await req('/api/warehouses', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'คลังทดสอบสี', initialEmpty: 0, colorHex: '#db2777' },
    });
    expect(createColorWh.status).toBe(201);
    const colorWhId = createColorWh.json.warehouse.id;
    expect(createColorWh.json.warehouse.colorHex).toBe('#db2777');

    const patchColor = await req(`/api/warehouses/${colorWhId}`, {
      method: 'PATCH',
      cookie: hqManagerCookie,
      body: { name: 'คลังทดสอบสีใหม่', colorHex: '#10b981' },
    });
    expect(patchColor.status).toBe(200);
    expect(patchColor.json.colorHex).toBe('#10b981');
    expect(patchColor.json.name).toBe('คลังทดสอบสีใหม่');

    // Branch manager cannot edit HQ bucket labels, but HQ manager & admin can
    const branchLabelRes = await req('/api/warehouses/settings/bucket-labels', {
      method: 'PATCH',
      cookie: krabiCookie,
      body: { inUse: 'ใช้งาน X', empty: 'ว่าง X', damaged: 'เสีย X', destroy: 'ทิ้ง X' },
    });
    expect(branchLabelRes.status).toBe(403);

    const hqLabelRes = await req('/api/warehouses/settings/bucket-labels', {
      method: 'PATCH',
      cookie: hqManagerCookie,
      body: { inUse: 'ใช้งานจริง', empty: 'ว่างพร้อมใช้', damaged: 'แตก/ชำรุด', destroy: 'คัดทิ้ง' },
    });
    expect(hqLabelRes.status).toBe(200);
    expect(hqLabelRes.json.settings.bucketLabels.empty).toBe('ว่างพร้อมใช้');

    // Reports expose dynamic labels and per-type breakdown when multiple types exist
    const stockRep = await req('/api/reports/stock?format=json&warehouse=BNJ', { cookie: hqManagerCookie });
    expect(stockRep.status).toBe(200);
    expect(stockRep.json.cards[0].rows.some((r: any) => r.label === 'ว่างพร้อมใช้')).toBe(true);
    expect(Array.isArray(stockRep.json.cards[0].perType)).toBe(true);
    expect(stockRep.json.cards[0].perType.length).toBeGreaterThan(1);

    const xlsxRes = await req('/api/reports/stock?format=xlsx&warehouse=all', { cookie: hqManagerCookie });
    expect(xlsxRes.status).toBe(200);

    // Restore default bucket labels cleanly
    await req('/api/warehouses/settings/bucket-labels', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { inUse: 'กำลังใช้งาน', empty: 'ว่าง', damaged: 'ชำรุด', destroy: 'รอทำลาย' },
    });

    // 3. Vehicle deletion: blocked when referenced in transfers (v1), allowed on unused vehicle
    const delUsedVeh = await req('/api/vehicles/v1', { method: 'DELETE', cookie: adminCookie });
    expect(delUsedVeh.status).toBe(409);

    const createVeh = await req('/api/vehicles', {
      method: 'POST',
      cookie: hqManagerCookie,
      body: { label: 'รถชั่วคราว', plateNo: '99-9999' },
    });
    expect(createVeh.status).toBe(201);
    const delUnusedVeh = await req(`/api/vehicles/${createVeh.json.id}`, {
      method: 'DELETE',
      cookie: hqManagerCookie,
    });
    expect(delUnusedVeh.status).toBe(200);
  });

  it('keeps older open transfers visible even when closed history exceeds 300 rows and uses dynamic bucket labels', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const hqManagerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');
    const baseNow = Date.now() + 60_000;

    // Seed 1 older 'diff' transfer and 1 older 'transit' transfer before 305 newer 'received' rows
    const seedStmts: D1PreparedStatement[] = [
      proxy.env.DB.prepare(
        `INSERT INTO transfers
         (id, from_warehouse_id, to_warehouse_id, vehicle_id, vehicle_label, driver_id, driver_name, basket_type_id, bucket, status, pick_qty, deliv_qty, recv_qty, recv_by_id, recv_by_name, created_at, delivered_at, received_at)
         VALUES ('T-OLD-DIFF', 'BNJ', 'KRT', 'v1', 'รถ 1 · 70-1234', 'u3', 'วิชัย ขับดี', 'STD', 'inUse', 'diff', 10, 10, 8, 'u2', 'สมหญิง รักงาน', ?, ?, ?)`,
      ).bind(baseNow - 500_000, baseNow - 499_500, baseNow - 499_000),
      proxy.env.DB.prepare(
        `INSERT INTO transfers
         (id, from_warehouse_id, to_warehouse_id, vehicle_id, vehicle_label, driver_id, driver_name, basket_type_id, bucket, status, pick_qty, created_at)
         VALUES ('T-OLD-TRANSIT', 'BNJ', 'KRT', 'v1', 'รถ 1 · 70-1234', 'u3', 'วิชัย ขับดี', 'STD', 'inUse', 'transit', 5, ?)`,
      ).bind(baseNow - 498_000),
    ];

    for (let i = 1; i <= 305; i++) {
      const tid = `T-HIST305-${String(i).padStart(4, '0')}`;
      const ts = baseNow - 400_000 + i * 100;
      seedStmts.push(
        proxy.env.DB.prepare(
          `INSERT INTO transfers
           (id, from_warehouse_id, to_warehouse_id, vehicle_id, vehicle_label, driver_id, driver_name, basket_type_id, bucket, status, pick_qty, deliv_qty, recv_qty, recv_by_id, recv_by_name, created_at, delivered_at, received_at)
           VALUES (?, 'BNJ', 'KRT', 'v1', 'รถ 1 · 70-1234', 'u3', 'วิชัย ขับดี', 'STD', 'inUse', 'received', 4, 4, 4, 'u2', 'สมหญิง รักงาน', ?, ?, ?)`,
        ).bind(tid, ts, ts + 10, ts + 20),
      );
    }
    await proxy.env.DB.batch(seedStmts);

    const listRes = await req('/api/transfers', { cookie: hqManagerCookie });
    expect(listRes.status).toBe(200);
    const ids = new Set<string>(listRes.json.transfers.map((t: any) => t.id));
    expect(ids.has('T-OLD-DIFF')).toBe(true);
    expect(ids.has('T-OLD-TRANSIT')).toBe(true);

    // Closed rows are all returned from the start alongside open jobs (no 300 cap)
    const closedCount = listRes.json.transfers.filter(
      (t: any) => !['transit', 'mgr', 'diff'].includes(t.status),
    ).length;
    expect(closedCount).toBeGreaterThan(300);

    // Dynamic bucket labels apply to pickup 409 error and diff resolution movements
    await req('/api/warehouses/settings/bucket-labels', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { inUse: 'ใช้งานหน้างาน', empty: 'ตะกร้าว่าง', damaged: 'ชำรุดพิเศษ', destroy: 'รอทำลาย' },
    });

    const tooManyPick = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: {
        fromWarehouseId: 'BNJ',
        vehicleId: 'v1',
        basketTypeId: 'STD',
        qty: 50000,
        photoIds: ['PH-TEST-OVERFLOW'],
      },
    });
    expect(tooManyPick.status).toBe(409);
    expect(tooManyPick.json.error).toContain('ใช้งานหน้างาน');

    const resolveOldDiff = await req('/api/transfers/T-OLD-DIFF/resolve', {
      method: 'POST',
      cookie: hqManagerCookie,
      body: { result: 'damaged', note: 'เทสลาเบล' },
    });
    expect(resolveOldDiff.status).toBe(200);
    expect(resolveOldDiff.json.transfer.status).toBe('resolved');

    const mvRes = await req('/api/movements?limit=10', { cookie: hqManagerCookie });
    const resolveMv = mvRes.json.movements.find((m: any) => m.transferId === 'T-OLD-DIFF');
    expect(resolveMv?.note).toContain('ชำรุดพิเศษ');

    // Clean up custom labels so subsequent assertions or defaults stay clean
    await req('/api/warehouses/settings/bucket-labels', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { inUse: 'กำลังใช้งาน', empty: 'ว่าง', damaged: 'ชำรุด', destroy: 'รอทำลาย' },
    });
  });

  it('exposes lastBackupFailed and stalePendingPhotosCount (>24h) in system settings for admin alerts', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const now = Date.now();

    await proxy.env.DB.batch([
      proxy.env.DB.prepare(
        `INSERT INTO backup_runs (id, started_at, finished_at, trigger_type, status, gdrive_folder_id, error_message)
         VALUES ('BK-FAIL-TEST', ?, ?, 'cron', 'failed', 'f1', 'Drive bridge timeout')`,
      ).bind(now + 10, now + 20),
      proxy.env.DB.prepare(
        `INSERT INTO photos (id, kind, storage_provider, file_key, mime_type, size_bytes, taken_by_id, taken_at)
         VALUES ('PH-STALE-25H', 'pick', 'd1_pending', 'pending/PH-STALE-25H.jpg', 'image/jpeg', 512, 'u5', ?)`,
      ).bind(now - 25 * 60 * 60 * 1000),
    ]);

    // Invalidate 2s settings cache via bucket-labels PATCH and verify /api/auth/me exposes alert fields
    await req('/api/warehouses/settings/bucket-labels', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { inUse: 'กำลังใช้งาน', empty: 'ว่าง', damaged: 'ชำรุด', destroy: 'รอทำลาย' },
    });

    const meRes = await req('/api/auth/me', { cookie: adminCookie });
    expect(meRes.status).toBe(200);
    expect(meRes.json.settings.lastBackupFailed?.runId).toBe('BK-FAIL-TEST');
    expect(meRes.json.settings.lastBackupFailed?.error).toContain('Drive bridge timeout');
    expect(meRes.json.settings.stalePendingPhotosCount).toBeGreaterThanOrEqual(1);

    // Clear failed backup state with a newer success run
    await proxy.env.DB.prepare(
      `INSERT INTO backup_runs (id, started_at, finished_at, trigger_type, status, gdrive_folder_id)
       VALUES ('BK-OK-AFTER', ?, ?, 'manual', 'success', 'f1')`,
    )
      .bind(now + 50, now + 100)
      .run();

    await req('/api/warehouses/settings/bucket-labels', {
      method: 'PATCH',
      cookie: adminCookie,
      body: { inUse: 'กำลังใช้งาน', empty: 'ว่าง', damaged: 'ชำรุด', destroy: 'รอทำลาย' },
    });

    const meAfter = await req('/api/auth/me', { cookie: adminCookie });
    expect(meAfter.json.settings.lastBackupFailed).toBeNull();
  });

  it('enforces role-based permissions, warehouse scoping, and price masking on consumables across all roles', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const hqManagerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');
    const staffBnjCookie = await loginAs('somchai', '1111');

    // Reset somchai to BNJ just in case
    await req('/api/auth/me/warehouse', { method: 'PATCH', cookie: staffBnjCookie, body: { warehouseId: 'BNJ' } });

    // Create a fresh consumable item with price & add stock to BNJ and KRT
    const createConsRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'เทปใส RBAC', code: 'TAPE-RBAC', unit: 'ม้วน', unitPrice: 120, minStock: 10 },
    });
    expect(createConsRes.status).toBe(201);
    const conId = createConsRes.json.consumable.id as string;

    expect(
      (
        await req(`/api/consumables/${conId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'in', qty: 50, note: 'รับเข้า BNJ' },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req(`/api/consumables/${conId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'KRT', action: 'in', qty: 30, note: 'รับเข้า KRT' },
        })
      ).status,
    ).toBe(201);

    // Create a branch manager assigned to KRT for isolated assertions
    const createKrtMgr = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ผู้จัดการโคราชเทส', username: 'krt_mgr_rb', password: '8888', role: 'manager', warehouseId: 'KRT' },
    });
    expect(createKrtMgr.status).toBe(201);
    const krtMgrCookie = await loginAs('krt_mgr_rb', '8888');

    // 1. Staff (BNJ): prices masked, /warehouse-stocks scoped to BNJ, requisitions blocked on KRT, manager endpoints blocked
    const staffCons = await req('/api/consumables', { cookie: staffBnjCookie });
    expect(staffCons.status).toBe(200);
    const staffItem = staffCons.json.consumables.find((x: any) => x.id === conId);
    expect(staffItem).toBeTruthy();
    expect(staffItem.unitPrice).toBe(0);
    expect(staffItem.avgCostPerPiece).toBe(0);

    const staffWhStocks = await req('/api/consumables/warehouse-stocks', { cookie: staffBnjCookie });
    expect(staffWhStocks.status).toBe(200);
    expect(staffWhStocks.json.warehouses.every((w: any) => w.id === 'BNJ')).toBe(true);
    expect(staffWhStocks.json.stocks.every((s: any) => s.warehouseId === 'BNJ')).toBe(true);

    expect(
      (
        await req('/api/consumables/requisitions', {
          method: 'POST',
          cookie: staffBnjCookie,
          body: { warehouseId: 'KRT', items: [{ consumableId: conId, qty: 1 }] },
        })
      ).status,
    ).toBe(403);

    const staffReqRes = await req('/api/consumables/requisitions', {
      method: 'POST',
      cookie: staffBnjCookie,
      body: { warehouseId: 'BNJ', items: [{ consumableId: conId, qty: 2 }] },
    });
    expect(staffReqRes.status).toBe(201);
    expect(staffReqRes.json.requisition.totalAmount).toBe(0);
    expect(staffReqRes.json.requisition.items[0].lineTotal).toBe(0);

    expect((await req('/api/consumables/stock-logs', { cookie: staffBnjCookie })).status).toBe(403);
    expect((await req('/api/consumables/warehouse-usage', { cookie: staffBnjCookie })).status).toBe(403);
    expect((await req('/api/consumables/report', { cookie: staffBnjCookie })).status).toBe(403);

    // 2. Driver: prices masked, can withdraw from KRT, sees only own requisitions, manager endpoints blocked
    const driverCons = await req('/api/consumables', { cookie: driverCookie });
    expect(driverCons.status).toBe(200);
    expect(driverCons.json.consumables.find((x: any) => x.id === conId).unitPrice).toBe(0);

    const driverReqRes = await req('/api/consumables/requisitions', {
      method: 'POST',
      cookie: driverCookie,
      body: { warehouseId: 'KRT', items: [{ consumableId: conId, qty: 3 }] },
    });
    expect(driverReqRes.status).toBe(201);
    expect(driverReqRes.json.requisition.totalAmount).toBe(0);

    const driverReqsList = await req('/api/consumables/requisitions', { cookie: driverCookie });
    expect(driverReqsList.status).toBe(200);
    expect(driverReqsList.json.requisitions.some((r: any) => r.id === staffReqRes.json.requisition.id)).toBe(false);
    expect(driverReqsList.json.requisitions.every((r: any) => r.totalAmount === 0)).toBe(true);
    expect((await req('/api/consumables/stock-logs', { cookie: driverCookie })).status).toBe(403);

    // 3. Branch manager (KRT): sees real prices & only KRT stock, blocked from BNJ queries/writes/allocations
    const krtStocks = await req('/api/consumables/warehouse-stocks', { cookie: krtMgrCookie });
    expect(krtStocks.status).toBe(200);
    expect(krtStocks.json.warehouses).toHaveLength(1);
    expect(krtStocks.json.warehouses[0].id).toBe('KRT');

    // Branch manager GET /api/consumables must scope stockQty strictly to their assigned branch (27 at KRT, NOT 75 global!)
    const krtConList = await req('/api/consumables?all=1&includeStats=1', { cookie: krtMgrCookie });
    expect(krtConList.status).toBe(200);
    const krtConItem = krtConList.json.consumables.find((c: any) => c.id === conId);
    expect(krtConItem.stockQty).toBe(27);
    expect(krtConItem.totalUsedQty).toBe(3);

    const krtReqs = await req('/api/consumables/requisitions', { cookie: krtMgrCookie });
    expect(krtReqs.status).toBe(200);
    expect(krtReqs.json.requisitions.every((r: any) => r.warehouseId === 'KRT')).toBe(true);
    expect(krtReqs.json.requisitions.find((r: any) => r.id === driverReqRes.json.requisition.id).totalAmount).toBe(360);
    // Branch summary totalStockValue should reflect ONLY KRT's allocated stock value ((30 - 3) * 120 = 3240), not BNJ's 50!
    expect(krtReqs.json.summary.totalStockValue).toBe(3240);
    expect(krtReqs.json.summary.lowStockCount).toBe(0);

    // Zero-stock items with minStock > 0 must NOT count toward lowStockCount; only 0 < qty <= minStock counts
    const zeroItemRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ฟิล์มยืด 0 สต๊อก', code: 'WRAP-ZERO', unit: 'ม้วน', unitPrice: 90, minStock: 5 },
    });
    expect(zeroItemRes.status).toBe(201);
    const zeroConId = zeroItemRes.json.consumable.id as string;

    const hqSummaryWithZero = await req('/api/consumables/requisitions', { cookie: hqManagerCookie });
    expect(hqSummaryWithZero.status).toBe(200);
    expect(hqSummaryWithZero.json.summary.lowStockCount).toBe(0);

    expect(
      (
        await req(`/api/consumables/${zeroConId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'KRT', action: 'in', qty: 3, note: 'รับเข้าต่ำกว่า min' },
        })
      ).status,
    ).toBe(201);
    const krtAfterLow = await req('/api/consumables/requisitions', { cookie: krtMgrCookie });
    expect(krtAfterLow.json.summary.lowStockCount).toBe(1);
    const hqAfterLow = await req('/api/consumables/requisitions', { cookie: hqManagerCookie });
    expect(hqAfterLow.json.summary.lowStockCount).toBe(1);

    expect((await req('/api/consumables/requisitions?warehouseId=BNJ', { cookie: krtMgrCookie })).status).toBe(403);
    expect((await req('/api/consumables/stock-logs?warehouseId=BNJ', { cookie: krtMgrCookie })).status).toBe(403);
    expect((await req('/api/consumables/warehouse-usage?warehouseId=BNJ', { cookie: krtMgrCookie })).status).toBe(403);
    expect((await req('/api/consumables/report?warehouseId=BNJ', { cookie: krtMgrCookie })).status).toBe(403);

    // 3b. Usage report grouping (warehouse / actor / item / month) & actor filtering + branch scoping
    const somchaiMe = await req('/api/auth/me', { cookie: staffBnjCookie });
    const wichaiMe = await req('/api/auth/me', { cookie: driverCookie });
    const somchaiId = somchaiMe.json.user.id as string;
    const wichaiId = wichaiMe.json.user.id as string;

    const usageByActor = await req(`/api/consumables/warehouse-usage?groupBy=actor&consumableId=${conId}`, { cookie: hqManagerCookie });
    expect(usageByActor.status).toBe(200);
    const somchaiRow = usageByActor.json.rows.find((r: any) => r.groupKey === somchaiId);
    const wichaiRow = usageByActor.json.rows.find((r: any) => r.groupKey === wichaiId);
    expect(somchaiRow?.used).toBe(2);
    expect(somchaiRow?.amount).toBe(240);
    expect(wichaiRow?.used).toBe(3);
    expect(wichaiRow?.amount).toBe(360);
    expect(usageByActor.json.actors.some((a: any) => a.id === somchaiId)).toBe(true);
    expect(usageByActor.json.actors.some((a: any) => a.id === wichaiId)).toBe(true);

    const usageByItemFilteredActor = await req(
      `/api/consumables/warehouse-usage?groupBy=item&actorId=${wichaiId}&consumableId=${conId}`,
      { cookie: hqManagerCookie },
    );
    expect(usageByItemFilteredActor.status).toBe(200);
    expect(usageByItemFilteredActor.json.rows).toHaveLength(1);
    expect(usageByItemFilteredActor.json.rows[0].groupKey).toBe(conId);
    expect(usageByItemFilteredActor.json.rows[0].used).toBe(3);
    expect(usageByItemFilteredActor.json.rows[0].amount).toBe(360);
    // Scoped actors list remains populated even while filtered to a single actor
    expect(usageByItemFilteredActor.json.actors.some((a: any) => a.id === somchaiId)).toBe(true);

    const krtUsageByActor = await req('/api/consumables/warehouse-usage?groupBy=actor', { cookie: krtMgrCookie });
    expect(krtUsageByActor.status).toBe(200);
    expect(krtUsageByActor.json.rows.some((r: any) => r.groupKey === wichaiId)).toBe(true);
    expect(krtUsageByActor.json.rows.some((r: any) => r.groupKey === somchaiId)).toBe(false);
    expect(krtUsageByActor.json.actors.some((a: any) => a.id === somchaiId)).toBe(false);

    const actorXlsxRes = await req(`/api/consumables/report?actorId=${wichaiId}`, { cookie: hqManagerCookie });
    expect(actorXlsxRes.status).toBe(200);
    expect(actorXlsxRes.res.headers.get('content-type')).toContain('spreadsheetml.sheet');
    expect(
      (
        await req('/api/consumables/requisitions', {
          method: 'POST',
          cookie: krtMgrCookie,
          body: { warehouseId: 'BNJ', items: [{ consumableId: conId, qty: 1 }] },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req(`/api/consumables/${conId}/warehouse-stock`, {
          method: 'POST',
          cookie: krtMgrCookie,
          body: { warehouseId: 'BNJ', action: 'in', qty: 5, note: 'ข้ามสาขา' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req(`/api/consumables/${conId}/warehouse-stock`, {
          method: 'POST',
          cookie: krtMgrCookie,
          body: { warehouseId: 'KRT', action: 'allocate', qty: 5, note: 'จัดสรรส่วนกลาง' },
        })
      ).status,
    ).toBe(403);

    // 4. Assigned transit transfer (srcWh -> KRT) is visible to HQ manager & KRT manager, hidden from unrelated branch manager
    const srcWhRes = await req('/api/warehouses', { method: 'POST', cookie: adminCookie, body: { name: 'คลังต้นทางเทส', initialEmpty: 20 } });
    expect(srcWhRes.status).toBe(201);
    const srcWhId = srcWhRes.json.warehouse.id as string;
    expect(
      (
        await req(`/api/warehouses/${srcWhId}/bucket-move`, {
          method: 'POST',
          cookie: adminCookie,
          body: { fromBucket: 'empty', toBucket: 'inUse', qty: 10, note: 'เตรียมเบิกเทส' },
        })
      ).status,
    ).toBe(200);

    const srcToKrtPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const assignedTransit = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: srcWhId, toWarehouseId: 'KRT', vehicleId: 'v1', qty: 4, photoIds: [srcToKrtPhoto] },
    });
    expect(assignedTransit.status).toBe(201);
    const assignedTrId = assignedTransit.json.transfer.id as string;

    const hqTr = await req('/api/transfers', { cookie: hqManagerCookie });
    expect(hqTr.json.transfers.some((t: any) => t.id === assignedTrId)).toBe(true);
    const krtTr = await req('/api/transfers', { cookie: krtMgrCookie });
    expect(krtTr.json.transfers.some((t: any) => t.id === assignedTrId)).toBe(true);

    const newWhRes = await req('/api/warehouses', { method: 'POST', cookie: adminCookie, body: { name: 'คลังเชียงใหม่เทส', initialEmpty: 10 } });
    expect(newWhRes.status).toBe(201);
    const cnxId = newWhRes.json.warehouse.id as string;
    const cnxMgrCreate = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ผู้จัดการเชียงใหม่', username: 'cnx_mgr_rb', password: '8888', role: 'manager', warehouseId: cnxId },
    });
    expect(cnxMgrCreate.status).toBe(201);
    const cnxMgrCookie = await loginAs('cnx_mgr_rb', '8888');

    const cnxTr = await req('/api/transfers', { cookie: cnxMgrCookie });
    expect(cnxTr.json.transfers.some((t: any) => t.id === assignedTrId)).toBe(false);
    expect((await req(`/api/photos/${srcToKrtPhoto}`, { cookie: cnxMgrCookie })).status).toBe(403);
  });

  it('loads all history, transfers, adjustments, audit logs, and consumable logs from start without 100/250/300 caps', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const hqManagerCookie = await loginAs('manee', '4444');
    const now = Date.now();

    const trStmts: D1PreparedStatement[] = [];
    const mvStmts: D1PreparedStatement[] = [];
    const adjStmts: D1PreparedStatement[] = [];
    const auStmts: D1PreparedStatement[] = [];
    const cslStmts: D1PreparedStatement[] = [];

    const conSetup = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ฟิล์มเทสไม่จำกัด', unit: 'ม้วน', unitPrice: 50, stockQty: 500 },
    });
    expect(conSetup.status).toBe(201);
    const conId = conSetup.json.consumable.id as string;

    for (let i = 1; i <= 315; i++) {
      const ts = now - (400 - i) * 1000;
      trStmts.push(
        proxy.env.DB.prepare(
          `INSERT INTO transfers
           (id, from_warehouse_id, to_warehouse_id, vehicle_id, vehicle_label, driver_id, driver_name, basket_type_id, bucket, status, pick_qty, deliv_qty, recv_qty, recv_by_id, recv_by_name, created_at, delivered_at, received_at)
           VALUES (?, 'BNJ', 'KRT', 'v1', 'รถ 1 · 70-1234', 'u3', 'วิชัย ขับดี', 'STD', 'inUse', 'received', 1, 1, 1, 'u2', 'สมหญิง รักงาน', ?, ?, ?)`,
        ).bind(`T-UNLIM-${String(i).padStart(4, '0')}`, ts, ts + 10, ts + 20),
      );
      mvStmts.push(
        proxy.env.DB.prepare(
          `INSERT INTO movements (id, at, type, from_warehouse_id, to_warehouse_id, qty, basket_type_id, actor_id, actor_name, note)
           VALUES (?, ?, 'รับเข้า', 'BNJ', 'KRT', 1, 'STD', 'u2', 'สมหญิง รักงาน', ?)`,
        ).bind(`MV-UNLIM-${i}`, ts + 20, `ประวัติที่ ${i}`),
      );
      auStmts.push(
        proxy.env.DB.prepare(
          `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
           VALUES (?, ?, 'u4', 'ผู้ดูแลระบบ', 'admin', 'ทดสอบประวัติยาว', ?)`,
        ).bind(`AU-UNLIM-${i}`, ts + 30, `รายการออดิท ${i}`),
      );
      cslStmts.push(
        proxy.env.DB.prepare(
          `INSERT INTO consumable_stock_logs
           (id, consumable_id, consumable_name, kind, qty_before, qty_delta, qty_after, unit_price, actor_id, actor_name, warehouse_id, warehouse_action, note, created_at)
           VALUES (?, ?, 'ฟิล์มเทสไม่จำกัด', 'in', 0, 1, 1, 50, 'u4', 'ผู้ดูแลระบบ', 'BNJ', 'in', ?, ?)`,
        ).bind(`CSL-UNLIM-${i}`, conId, `สต็อกย้อนหลัง ${i}`, ts + 40),
      );
      if (i <= 115) {
        adjStmts.push(
          proxy.env.DB.prepare(
            `INSERT INTO adjustment_reports
             (id, warehouse_id, basket_type_id, actor_id, actor_name, total_before, total_after, total_lost, total_added, created_at)
             VALUES (?, 'BNJ', 'STD', 'u4', 'ผู้ดูแลระบบ', 100, 100, 0, 0, ?)`,
          ).bind(`ADJ-UNLIM-${i}`, ts + 50),
        );
      }
    }

    for (const group of [trStmts, mvStmts, auStmts, cslStmts, adjStmts]) {
      for (let i = 0; i < group.length; i += 80) {
        await proxy.env.DB.batch(group.slice(i, i + 80));
      }
    }

    const [trAll, mvAll, adjAll, auAll, cslAll] = await Promise.all([
      req('/api/transfers?status=all', { cookie: hqManagerCookie }),
      req('/api/movements', { cookie: hqManagerCookie }),
      req('/api/warehouses/BNJ/adjustment-reports', { cookie: hqManagerCookie }),
      req('/api/audit', { cookie: adminCookie }),
      req(`/api/consumables/stock-logs?consumableId=${conId}&all=1`, { cookie: hqManagerCookie }),
    ]);

    expect(trAll.status).toBe(200);
    expect(trAll.json.transfers.length).toBeGreaterThanOrEqual(315);
    expect(mvAll.status).toBe(200);
    expect(mvAll.json.movements.length).toBeGreaterThanOrEqual(315);
    expect(adjAll.status).toBe(200);
    expect(adjAll.json.reports.length).toBeGreaterThanOrEqual(115);
    expect(auAll.status).toBe(200);
    expect(auAll.json.logs.length).toBeGreaterThanOrEqual(315);
    expect(cslAll.status).toBe(200);
    expect(cslAll.json.logs.length).toBe(316);
    expect(cslAll.json.hasMore).toBe(false);
  });

  it('enforces admin-only delete across transfers, basket types, consumables, requisitions, and stock logs with stock restoration and immutable audit log', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const hqManagerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');
    const staffBnjCookie = await loginAs('somchai', '1111');
    const staffKrtCookie = await loginAs('somying', '2222');

    // 1. Transfer delete: create custom basket type & do transit -> deliver -> receive(damaged split)
    const btRes = await req('/api/basket-types', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ตะกร้าลบเทส', code: 'DELT' },
    });
    expect(btRes.status).toBe(201);
    const btId = btRes.json.basketType.id as string;

    const addBnjStock = await req('/api/warehouses/BNJ/adjustments', {
      method: 'POST',
      cookie: adminCookie,
      body: {
        basketTypeId: btId,
        idempotencyKey: `adj-del-${Date.now()}`,
        rows: [
          { bucket: 'inUse', after: 20, note: 'ตั้งยอดเริ่มต้น' },
          { bucket: 'empty', after: 0, note: '' },
          { bucket: 'damaged', after: 0, note: '' },
          { bucket: 'destroy', after: 0, note: '' },
        ],
      },
    });
    expect(addBnjStock.status).toBe(201);

    const pPick1 = await uploadDummyPhoto(driverCookie, 'pick');
    const tr1 = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', toWarehouseId: 'KRT', vehicleId: 'v1', basketTypeId: btId, qty: 10, photoIds: [pPick1] },
    });
    expect(tr1.status).toBe(201);
    const tr1Id = tr1.json.transfer.id as string;

    const pDeliv1 = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${tr1Id}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: 'KRT', qty: 10, photoIds: [pDeliv1] },
        })
      ).status,
    ).toBe(200);

    const pRecv1 = await uploadDummyPhoto(staffKrtCookie, 'receive');
    expect(
      (
        await req(`/api/transfers/${tr1Id}/receive`, {
          method: 'POST',
          cookie: staffKrtCookie,
          body: { qty: 8, damagedQty: 2, note: 'ชำรุด 2 หาย 2', photoIds: [pRecv1] },
        })
      ).status,
    ).toBe(200);

    // Non-admin blocked + missing reason blocked
    expect((await req(`/api/transfers/${tr1Id}`, { method: 'DELETE', cookie: hqManagerCookie, body: { reason: 'ลองลบ' } })).status).toBe(403);
    expect((await req(`/api/transfers/${tr1Id}`, { method: 'DELETE', cookie: staffBnjCookie, body: { reason: 'ลองลบ' } })).status).toBe(403);
    expect((await req(`/api/transfers/${tr1Id}`, { method: 'DELETE', cookie: adminCookie, body: {} })).status).toBe(400);

    // Cannot delete basket type while stock or open work exists
    expect((await req(`/api/basket-types/${btId}`, { method: 'DELETE', cookie: adminCookie, body: { reason: 'ลองลบ' } })).status).toBe(409);

    // Move KRT received stocks temporarily down so negative guard triggers!
    expect(
      (
        await req('/api/warehouses/KRT/bucket-move', {
          method: 'POST',
          cookie: adminCookie,
          body: { fromBucket: 'inUse', toBucket: 'empty', qty: 6, basketTypeId: btId, note: 'ย้ายออกไปใช้งาน' },
        })
      ).status,
    ).toBe(200);
    // KRT inUse is now 0 (< 6 needed by tr1 reversal) -> must reject with 409!
    expect((await req(`/api/transfers/${tr1Id}`, { method: 'DELETE', cookie: adminCookie, body: { reason: 'ลบทั้งที่ปลายทางใช้แล้ว' } })).status).toBe(409);

    // Move KRT empty back to inUse so KRT matches [inUse: 6, damaged: 2] again
    expect(
      (
        await req('/api/warehouses/KRT/bucket-move', {
          method: 'POST',
          cookie: adminCookie,
          body: { fromBucket: 'empty', toBucket: 'inUse', qty: 6, basketTypeId: btId, note: 'คืนกลับ' },
        })
      ).status,
    ).toBe(200);

    // Now Admin deletes tr1 cleanly! Restores BNJ +10 inUse (from 10 -> 20), deducts KRT -6 inUse, -2 damaged (to 0)
    const delTr1 = await req(`/api/transfers/${tr1Id}`, {
      method: 'DELETE',
      cookie: adminCookie,
      body: { reason: 'คีย์งานขนส่งผิดคลัง' },
    });
    expect(delTr1.status).toBe(200);
    expect((await req('/api/transfers?status=all', { cookie: adminCookie })).json.transfers.some((t: any) => t.id === tr1Id)).toBe(false);

    const bootAfterDel = await req(`/api/dashboard/summary?basketTypeId=${btId}`, { cookie: adminCookie });
    const bnjTypeStock = bootAfterDel.json.warehouses.find((w: any) => w.id === 'BNJ');
    const krtTypeStock = bootAfterDel.json.warehouses.find((w: any) => w.id === 'KRT');
    expect(bnjTypeStock.inUse).toBe(20);
    expect(krtTypeStock.inUse).toBe(0);
    expect(krtTypeStock.damaged).toBe(0);
    const fullDash = await req('/api/dashboard/summary', { cookie: adminCookie });
    const bnjOverviewEntry = fullDash.json.warehouses
      .find((w: any) => w.id === 'BNJ')
      .byType?.find((t: any) => t.basketTypeId === btId);
    expect(bnjOverviewEntry?.inUse).toBe(20);

    // Zero BNJ stock of btId, HQ Manager cannot force-delete type with history (409), Admin CAN with reason (200)
    expect(
      (
        await req('/api/warehouses/BNJ/adjustments', {
          method: 'POST',
          cookie: adminCookie,
          body: {
            basketTypeId: btId,
            idempotencyKey: `adj-zero-${Date.now()}`,
            rows: [
              { bucket: 'inUse', after: 0, note: 'ล้างยอดเทสเป็น 0' },
              { bucket: 'empty', after: 0, note: '' },
              { bucket: 'damaged', after: 0, note: '' },
              { bucket: 'destroy', after: 0, note: '' },
            ],
          },
        })
      ).status,
    ).toBe(201);

    expect((await req(`/api/basket-types/${btId}`, { method: 'DELETE', cookie: hqManagerCookie })).status).toBe(409);
    expect((await req(`/api/basket-types/${btId}`, { method: 'DELETE', cookie: adminCookie, body: {} })).status).toBe(400);
    expect(
      (
        await req(`/api/basket-types/${btId}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ยกเลิกประเภทวัสดุเทสหลังยอดเป็น 0' },
        })
      ).status,
    ).toBe(200);

    // 2. Consumables delete: stock-logs, requisitions (completed & cancelled), and catalog item
    const cRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'เทปลบเทส', unit: 'ม้วน', unitPrice: 25, stockQty: 10 },
    });
    expect(cRes.status).toBe(201);
    const conId = cRes.json.consumable.id as string;

    // Receive 5 into BNJ (global: 10 -> 15, BNJ: 0 -> 5) and allocate 4 from unallocated into BNJ (global stays 15, BNJ -> 9)
    expect(
      (
        await req(`/api/consumables/${conId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'in', qty: 5, note: 'รับเข้า BNJ เทส' },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req(`/api/consumables/${conId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'allocate', qty: 4, note: 'จัดสรรเข้า BNJ เทส' },
        })
      ).status,
    ).toBe(201);

    // Create completed requisition of 3 at BNJ (BNJ: 9 -> 6, global: 15 -> 12) + cancelled req of 2
    const pReq1 = await uploadDummyPhoto(driverCookie, 'pick');
    const req1Res = await req('/api/consumables/requisitions', {
      method: 'POST',
      cookie: driverCookie,
      body: { warehouseId: 'BNJ', items: [{ consumableId: conId, qty: 3 }], photoIds: [pReq1], note: 'เบิกจริงผิดจำนวน' },
    });
    expect(req1Res.status).toBe(201);
    const req1Id = req1Res.json.requisition.id as string;

    const pReq2 = await uploadDummyPhoto(driverCookie, 'pick');
    const req2Res = await req('/api/consumables/requisitions', {
      method: 'POST',
      cookie: driverCookie,
      body: { warehouseId: 'BNJ', items: [{ consumableId: conId, qty: 2 }], photoIds: [pReq2], note: 'เบิกแล้วจะยกเลิก' },
    });
    expect(req2Res.status).toBe(201);
    const req2Id = req2Res.json.requisition.id as string;
    expect(
      (
        await req(`/api/consumables/requisitions/${req2Id}/cancel`, {
          method: 'POST',
          cookie: hqManagerCookie,
          body: { reason: 'ยกเลิกก่อนลบ' },
        })
      ).status,
    ).toBe(200);

    // Delete completed req1 -> restores BNJ 6 -> 9, global 12 -> 15
    expect(
      (
        await req(`/api/consumables/requisitions/${req1Id}`, {
          method: 'DELETE',
          cookie: hqManagerCookie,
          body: { reason: 'ผู้จัดการไม่มีสิทธิ์' },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await req(`/api/consumables/requisitions/${req1Id}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ลบใบเบิกผิดจำนวน' },
        })
      ).status,
    ).toBe(200);

    // Delete cancelled req2 -> zero double-restore! (BNJ remains 9, global remains 15)
    expect(
      (
        await req(`/api/consumables/requisitions/${req2Id}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ลบใบเบิกที่ยกเลิกแล้ว' },
        })
      ).status,
    ).toBe(200);

    const afterReqDelStock = (await req('/api/consumables/warehouse-stocks', { cookie: adminCookie })).json.stocks.find(
      (s: any) => s.consumableId === conId && s.warehouseId === 'BNJ',
    )?.qty;
    expect(afterReqDelStock).toBe(9);
    const afterReqDelGlobal = (await req('/api/consumables?all=1', { cookie: adminCookie })).json.consumables.find(
      (c: any) => c.id === conId,
    )?.stockQty;
    expect(afterReqDelGlobal).toBe(15);

    // Delete stock-logs (allocate -> BNJ 9 -> 5, global stays 15; in -> BNJ 5 -> 0, global 15 -> 10)
    const logsForCon = (
      await req(`/api/consumables/stock-logs?consumableId=${conId}&all=1`, { cookie: adminCookie })
    ).json.logs;
    const allocLog = logsForCon.find((l: any) => l.warehouseAction === 'allocate');
    const inLog = logsForCon.find((l: any) => l.warehouseAction === 'in');
    expect(allocLog).toBeTruthy();
    expect(inLog).toBeTruthy();

    expect(
      (
        await req(`/api/consumables/stock-logs/${allocLog.id}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'จัดสรรผิดคลัง' },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(`/api/consumables/stock-logs/${inLog.id}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'รับเข้าซ้ำ' },
        })
      ).status,
    ).toBe(200);

    // Global should now be 10 (initial 10), BNJ 0 -> set initial 10 down to 0 so item can be deleted
    const midGlobal = (await req('/api/consumables?all=1', { cookie: adminCookie })).json.consumables.find(
      (c: any) => c.id === conId,
    );
    expect(midGlobal.stockQty).toBe(10);
    expect(
      (
        await req(`/api/consumables/${conId}/stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { mode: 'set', qty: 0, note: 'ล้างสต็อกเหลือ 0 เพื่อลบรายการ' },
        })
      ).status,
    ).toBe(200);

    // HQ Manager still cannot delete item that has history (409); Admin CAN delete with reason (200)
    expect((await req(`/api/consumables/${conId}`, { method: 'DELETE', cookie: hqManagerCookie })).status).toBe(409);
    expect(
      (
        await req(`/api/consumables/${conId}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ล้างวัสดุทดสอบออกจากระบบ' },
        })
      ).status,
    ).toBe(200);

    // 3. Verify immutable Audit Log captured every delete action + supports search/kind filters
    const delAudit = await req('/api/audit?kind=delete', { cookie: adminCookie });
    expect(delAudit.status).toBe(200);
    const actions = new Set<string>(delAudit.json.logs.map((a: any) => a.action));
    expect(actions.has('ลบงานขนส่ง')).toBe(true);
    expect(actions.has('ลบประเภท')).toBe(true);
    expect(actions.has('ลบใบเบิกวัสดุสิ้นเปลือง')).toBe(true);
    expect(actions.has('ลบประวัติสต็อกวัสดุสิ้นเปลือง')).toBe(true);
    expect(actions.has('ลบวัสดุสิ้นเปลือง')).toBe(true);
    const filteredReason = await req(
      `/api/audit?search=${encodeURIComponent('คีย์งานขนส่งผิดคลัง')}`,
      { cookie: adminCookie },
    );
    expect(filteredReason.json.logs.length).toBeGreaterThanOrEqual(1);
    expect((await req(`/api/audit/${delAudit.json.logs[0].id}`, { method: 'DELETE', cookie: adminCookie })).status).toBe(404);
  });

  it('keeps consumable summary KPIs, sub-unit usage, per-warehouse values, and Excel report 100% consistent across all views', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const hqManagerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');

    // Create item with piecesPerUnit = 3 and odd price to test sub-unit conversion + satang parity
    const packRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ฟิล์มแบ่งชิ้นเทส', code: 'PACK3', unit: 'แพ็ค', piecesPerUnit: 3, pieceUnit: 'ม้วน', unitPrice: 100, stockQty: 2 },
    });
    expect(packRes.status).toBe(201);
    const packId = packRes.json.consumable.id as string;

    // Allocate 1 pack into BNJ (so BNJ = 1 pack, unallocated central = 1 pack), then withdraw 1 piece (baseQty = 0.3333)
    expect(
      (
        await req(`/api/consumables/${packId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'allocate', qty: 1, note: 'จัดสรรเทสหน่วยย่อย' },
        })
      ).status,
    ).toBe(201);

    const pSub = await uploadDummyPhoto(driverCookie, 'pick');
    const subReq = await req('/api/consumables/requisitions', {
      method: 'POST',
      cookie: driverCookie,
      body: { warehouseId: 'BNJ', items: [{ consumableId: packId, qty: 1, withdrawUnit: 'ม้วน' }], photoIds: [pSub] },
    });
    expect(subReq.status).toBe(201);
    // Stored requisition totalQty and baseQty must both reflect base units (0.3333), matching KPI and usage reports
    expect(subReq.json.requisition.totalQty).toBeCloseTo(0.3333, 4);
    expect(subReq.json.requisition.items[0].baseQty).toBeCloseTo(0.3333, 4);

    // Fetch all endpoints and compare cross-system totals
    const [reqSummaryRes, wsRes, consStatsRes, usageByWh, usageByItem, usageByActor] = await Promise.all([
      req('/api/consumables/requisitions?all=1', { cookie: hqManagerCookie }),
      req('/api/consumables/warehouse-stocks', { cookie: hqManagerCookie }),
      req('/api/consumables?all=1&includeStats=1', { cookie: hqManagerCookie }),
      req('/api/consumables/warehouse-usage?groupBy=warehouse', { cookie: hqManagerCookie }),
      req('/api/consumables/warehouse-usage?groupBy=item', { cookie: hqManagerCookie }),
      req('/api/consumables/warehouse-usage?groupBy=actor', { cookie: hqManagerCookie }),
    ]);

    const summary = reqSummaryRes.json.summary;
    const sumWhUsage = usageByWh.json.rows.reduce((s: number, r: any) => s + Number(r.used || 0), 0);
    const sumWhAmt = usageByWh.json.rows.reduce((s: number, r: any) => s + Number(r.amount || 0), 0);
    const sumItemUsage = usageByItem.json.rows.reduce((s: number, r: any) => s + Number(r.used || 0), 0);
    const sumItemAmt = usageByItem.json.rows.reduce((s: number, r: any) => s + Number(r.amount || 0), 0);
    const sumActorUsage = usageByActor.json.rows.reduce((s: number, r: any) => s + Number(r.used || 0), 0);
    const sumActorAmt = usageByActor.json.rows.reduce((s: number, r: any) => s + Number(r.amount || 0), 0);

    expect(summary.totalUsedQty).toBeCloseTo(sumWhUsage, 4);
    expect(summary.totalUsedQty).toBeCloseTo(sumItemUsage, 4);
    expect(summary.totalUsedQty).toBeCloseTo(sumActorUsage, 4);
    expect(summary.totalUsedAmount).toBeCloseTo(sumWhAmt, 2);
    expect(summary.totalUsedAmount).toBeCloseTo(sumItemAmt, 2);
    expect(summary.totalUsedAmount).toBeCloseTo(sumActorAmt, 2);

    // Sum of active warehouse card values + unallocated central values MUST equal summary.totalStockValue down to exact satang
    const activeItems = (consStatsRes.json.consumables as any[]).filter((c) => c.isActive);
    const sumStatsUsed = activeItems.reduce((s, c) => s + Number(c.totalUsedQty || 0), 0);
    expect(sumStatsUsed).toBeCloseTo(summary.totalUsedQty, 4);

    let computedCardsTotal = 0;
    for (const c of activeItems) {
      const rows = (wsRes.json.stocks as any[]).filter((s) => s.consumableId === c.id && s.qty > 0);
      let alloc = 0;
      for (const s of rows) {
        alloc += Number(s.qty);
        computedCardsTotal = Math.round((computedCardsTotal + Math.round(Number(s.qty) * c.unitPrice * 100) / 100) * 100) / 100;
      }
      const unalloc = Math.max(0, Math.round((c.stockQty - alloc) * 10000) / 10000);
      if (unalloc > 0) {
        computedCardsTotal = Math.round((computedCardsTotal + Math.round(unalloc * c.unitPrice * 100) / 100) * 100) / 100;
      }
    }
    expect(summary.totalStockValue).toBeCloseTo(computedCardsTotal, 2);
  });

  it('guards inactive warehouses, concurrent idempotency + price masking, sub-unit cleanup, invalid dates, and orphan photo batching', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const driverCookie = await loginAs('wichai', '3333');
    const staffCookie = await loginAs('somchai', '1111');

    // 1. Create temporary warehouse whTmpId (move empty -> inUse), complete a transfer -> BNJ leaving whTmpId at 0, deactivate, then block DELETE transfer
    const whTmpRes = await req('/api/warehouses', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'คลังชั่วคราวเทส', initialEmpty: 5 },
    });
    expect(whTmpRes.status).toBe(201);
    const whTmpId = whTmpRes.json.warehouse.id as string;
    expect(
      (
        await req(`/api/warehouses/${whTmpId}/bucket-move`, {
          method: 'POST',
          cookie: adminCookie,
          body: { fromBucket: 'empty', toBucket: 'inUse', qty: 5, note: 'พร้อมเบิก' },
        })
      ).status,
    ).toBe(200);

    const pPickTmp = await uploadDummyPhoto(driverCookie, 'pick');
    const trTmp = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: whTmpId, toWarehouseId: 'BNJ', vehicleId: 'v1', qty: 5, photoIds: [pPickTmp] },
    });
    expect(trTmp.status).toBe(201);
    const trTmpId = trTmp.json.transfer.id as string;

    const pDelivTmp = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${trTmpId}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: 'BNJ', qty: 5, photoIds: [pDelivTmp] },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(`/api/transfers/${trTmpId}/receive`, {
          method: 'POST',
          cookie: adminCookie,
          body: { qty: 5, damagedQty: 0, note: '' },
        })
      ).status,
    ).toBe(200);

    expect((await req(`/api/warehouses/${whTmpId}`, { method: 'DELETE', cookie: adminCookie })).status).toBe(200);
    expect(
      (
        await req(`/api/transfers/${trTmpId}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ทดสอบป้องกันคืนยอดเข้าคลังที่ปิด' },
        })
      ).status,
    ).toBe(409);

    // 2. Concurrent idempotency on pick transfer + bucket-move when last available stock is consumed
    const whRace = await req('/api/warehouses', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'คลังเทสซ้ำพร้อมกัน', initialEmpty: 4 },
    });
    expect(whRace.status).toBe(201);
    const whRaceId = whRace.json.warehouse.id as string;
    expect(
      (
        await req(`/api/warehouses/${whRaceId}/bucket-move`, {
          method: 'POST',
          cookie: adminCookie,
          body: { fromBucket: 'empty', toBucket: 'inUse', qty: 4, note: 'พร้อมเบิก' },
        })
      ).status,
    ).toBe(200);
    const pRacePick = await uploadDummyPhoto(driverCookie, 'pick');
    const racePickKey = `race-pick-${Date.now()}`;
    const [rPickA, rPickB] = await Promise.all([
      req('/api/transfers', {
        method: 'POST',
        cookie: driverCookie,
        body: {
          fromWarehouseId: whRaceId,
          toWarehouseId: 'BNJ',
          vehicleId: 'v1',
          qty: 4,
          photoIds: [pRacePick],
          idempotencyKey: racePickKey,
        },
      }),
      req('/api/transfers', {
        method: 'POST',
        cookie: driverCookie,
        body: {
          fromWarehouseId: whRaceId,
          toWarehouseId: 'BNJ',
          vehicleId: 'v1',
          qty: 4,
          photoIds: [pRacePick],
          idempotencyKey: racePickKey,
        },
      }),
    ]);
    expect([rPickA.status, rPickB.status].sort()).toEqual([200, 201]);
    expect(rPickA.json.transfer.id).toBe(rPickB.json.transfer.id);
    const dedupPick = rPickA.status === 200 ? rPickA : rPickB;
    expect(dedupPick.json.deduplicated).toBe(true);

    // Move all 3 inUse -> empty on whMvId via race bucket-move, then drain via race damages
    const whMvRes = await req('/api/warehouses', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'คลังเทสย้ายพร้อมกัน', initialEmpty: 3 },
    });
    expect(whMvRes.status).toBe(201);
    const whMvId = whMvRes.json.warehouse.id as string;
    expect(
      (
        await req(`/api/warehouses/${whMvId}/bucket-move`, {
          method: 'POST',
          cookie: adminCookie,
          body: { fromBucket: 'empty', toBucket: 'inUse', qty: 3, note: 'เตรียมย้าย' },
        })
      ).status,
    ).toBe(200);
    const raceMvKey = `race-mv-${Date.now()}`;
    const [rMvA, rMvB] = await Promise.all([
      req(`/api/warehouses/${whMvId}/bucket-move`, {
        method: 'POST',
        cookie: adminCookie,
        body: { fromBucket: 'inUse', toBucket: 'empty', qty: 3, note: 'พร้อมกัน', idempotencyKey: raceMvKey },
      }),
      req(`/api/warehouses/${whMvId}/bucket-move`, {
        method: 'POST',
        cookie: adminCookie,
        body: { fromBucket: 'inUse', toBucket: 'empty', qty: 3, note: 'พร้อมกัน', idempotencyKey: raceMvKey },
      }),
    ]);
    expect(rMvA.status).toBe(200);
    expect(rMvB.status).toBe(200);
    expect(rMvA.json.warehouse.empty).toBe(3);
    expect(rMvB.json.warehouse.empty).toBe(3);

    // Also test concurrent idempotency on POST /api/damages draining whMvId empty=3 -> damaged=3
    expect(
      (
        await req('/api/auth/me/warehouse', {
          method: 'PATCH',
          cookie: staffCookie,
          body: { warehouseId: whMvId },
        })
      ).status,
    ).toBe(200);
    const dmgRacePhoto = await uploadDummyPhoto(staffCookie, 'damage');
    const raceDmgKey = `race-dmg-${Date.now()}`;
    const [rDmgA, rDmgB] = await Promise.all([
      req('/api/damages', {
        method: 'POST',
        cookie: staffCookie,
        body: {
          warehouseId: whMvId,
          fromBucket: 'empty',
          qty: 3,
          photoIds: [dmgRacePhoto],
          note: 'ชำรุดพร้อมกัน',
          idempotencyKey: raceDmgKey,
        },
      }),
      req('/api/damages', {
        method: 'POST',
        cookie: staffCookie,
        body: {
          warehouseId: whMvId,
          fromBucket: 'empty',
          qty: 3,
          photoIds: [dmgRacePhoto],
          note: 'ชำรุดพร้อมกัน',
          idempotencyKey: raceDmgKey,
        },
      }),
    ]);
    expect([rDmgA.status, rDmgB.status].sort()).toEqual([200, 201]);
    expect(rDmgA.json.movementId).toBe(rDmgB.json.movementId);
    expect((rDmgA.status === 200 ? rDmgA : rDmgB).json.deduplicated).toBe(true);
    await req('/api/auth/me/warehouse', { method: 'PATCH', cookie: staffCookie, body: { warehouseId: 'BNJ' } });

    // 3. Consumables: concurrent duplicate masks driver prices, sub-unit 1/3 x 3 leaves exact 0 dust, delete companion updates base_qty total_qty
    const dustItemRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ม้วนเทสหมดเศษ', code: 'DUST3', unit: 'แพ็ค', piecesPerUnit: 3, pieceUnit: 'ม้วน', unitPrice: 90, stockQty: 1 },
    });
    expect(dustItemRes.status).toBe(201);
    const dustId = dustItemRes.json.consumable.id as string;

    const compItemRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'เทปร่วมใบเบิก', code: 'COMP1', unit: 'ม้วน', piecesPerUnit: 1, pieceUnit: 'ม้วน', unitPrice: 50, stockQty: 1 },
    });
    expect(compItemRes.status).toBe(201);
    const compId = compItemRes.json.consumable.id as string;

    expect(
      (
        await req(`/api/consumables/${dustId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'allocate', qty: 1, note: 'จัดสรรเทสเศษ' },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req(`/api/consumables/${compId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'allocate', qty: 1, note: 'จัดสรรเทสคู่' },
        })
      ).status,
    ).toBe(201);

    // Withdraw 1/3 of DUST3 + 1 COMP1 simultaneously with duplicate key -> driver must get masked prices on BOTH 201 and 200 deduplicated
    const raceConKey = `race-con-${Date.now()}`;
    const [rConA, rConB] = await Promise.all([
      req('/api/consumables/requisitions', {
        method: 'POST',
        cookie: driverCookie,
        body: {
          warehouseId: 'BNJ',
          items: [
            { consumableId: dustId, qty: 1, withdrawUnit: 'ม้วน' },
            { consumableId: compId, qty: 1, withdrawUnit: 'ม้วน' },
          ],
          idempotencyKey: raceConKey,
        },
      }),
      req('/api/consumables/requisitions', {
        method: 'POST',
        cookie: driverCookie,
        body: {
          warehouseId: 'BNJ',
          items: [
            { consumableId: dustId, qty: 1, withdrawUnit: 'ม้วน' },
            { consumableId: compId, qty: 1, withdrawUnit: 'ม้วน' },
          ],
          idempotencyKey: raceConKey,
        },
      }),
    ]);
    expect([rConA.status, rConB.status].sort()).toEqual([200, 201]);
    expect(rConA.json.requisition.totalAmount).toBe(0);
    expect(rConB.json.requisition.totalAmount).toBe(0);
    for (const it of rConA.json.requisition.items) expect(it.lineTotal).toBe(0);
    for (const it of rConB.json.requisition.items) expect(it.lineTotal).toBe(0);
    const sharedReqId = rConA.json.requisition.id as string;

    // Delete COMP1 (now stock 0) -> remaining req total_qty must equal 0.3333 (base_qty), NOT 1 (raw piece qty)
    expect(
      (
        await req(`/api/consumables/${compId}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ทดสอบคำนวณ base_qty หลังลบรายการร่วม' },
        })
      ).status,
    ).toBe(200);
    const sharedReqRow = await proxy.env.DB.prepare('SELECT total_qty FROM consumable_requisitions WHERE id = ?')
      .bind(sharedReqId)
      .first<{ total_qty: number }>();
    expect(sharedReqRow?.total_qty).toBeCloseTo(0.3333, 4);

    // Withdraw remaining 2 single pieces sequentially (1/3 + 1/3) -> must snap residual 0.0001 dust to exact 0
    for (let i = 0; i < 2; i++) {
      const wRes = await req('/api/consumables/requisitions', {
        method: 'POST',
        cookie: driverCookie,
        body: { warehouseId: 'BNJ', items: [{ consumableId: dustId, qty: 1, withdrawUnit: 'ม้วน' }] },
      });
      expect(wRes.status).toBe(201);
    }
    const dustWh = (await req('/api/consumables/warehouse-stocks', { cookie: adminCookie })).json.stocks.find(
      (s: any) => s.consumableId === dustId && s.warehouseId === 'BNJ',
    )?.qty;
    expect(dustWh).toBe(0);
    // And deleting DUST3 now succeeds cleanly because stock_qty is 0 (no 0.0001 dust blocking)
    expect(
      (
        await req(`/api/consumables/${dustId}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ล้างรายการเทสหมดสต็อกจริง' },
        })
      ).status,
    ).toBe(200);

    // 4. Deleting a 'missing' stock log on a deactivated warehouse must fail (409) instead of crediting inactive warehouse
    const whConOffRes = await req('/api/warehouses', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'คลังทดสอบสต็อกวัสดุปิด', initialEmpty: 0 },
    });
    expect(whConOffRes.status).toBe(201);
    const whConOffId = whConOffRes.json.warehouse.id as string;
    const offConRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'วัสดุเทสคลังปิด', code: 'CONOFF', unit: 'ชิ้น', unitPrice: 10, stockQty: 0 },
    });
    const offConId = offConRes.json.consumable.id as string;
    expect(
      (
        await req(`/api/consumables/${offConId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: whConOffId, action: 'in', qty: 5, note: 'รับเข้า' },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req(`/api/consumables/${offConId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: whConOffId, action: 'missing', qty: 5, note: 'สูญหาย' },
        })
      ).status,
    ).toBe(201);
    expect((await req(`/api/warehouses/${whConOffId}`, { method: 'DELETE', cookie: adminCookie })).status).toBe(200);
    const missLog = await proxy.env.DB.prepare(
      "SELECT id FROM consumable_stock_logs WHERE consumable_id = ? AND warehouse_id = ? AND warehouse_action = 'missing'",
    )
      .bind(offConId, whConOffId)
      .first<{ id: string }>();
    expect(missLog?.id).toBeTruthy();
    expect(
      (
        await req(`/api/consumables/stock-logs/${missLog!.id}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'พยายามคืนสต็อกเข้าคลังปิด' },
        })
      ).status,
    ).toBe(409);

    // 5. Legacy requisition with NO deduction log restores 0 phantom stock when cancelled
    const legConRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'วัสดุเทสใบเก่า', code: 'LEG01', unit: 'ชิ้น', unitPrice: 20, stockQty: 3 },
    });
    const legConId = legConRes.json.consumable.id as string;
    await proxy.env.DB.prepare(
      `INSERT INTO consumable_requisitions (id, warehouse_id, vehicle_label, actor_id, actor_name, actor_role, total_qty, total_amount, status, created_at)
       VALUES ('CR-LEGACY-01', 'BNJ', '', 'u3', 'วิชัย ขับรถ', 'driver', 5, 100, 'completed', ?)`,
    )
      .bind(Date.now())
      .run();
    await proxy.env.DB.prepare(
      `INSERT INTO consumable_requisition_items (id, requisition_id, consumable_id, consumable_code, consumable_name, unit, qty, base_qty, unit_price, line_total)
       VALUES ('CRI-LEGACY-01', 'CR-LEGACY-01', ?, 'LEG01', 'วัสดุเทสใบเก่า', 'ชิ้น', 5, 5, 20, 100)`,
    )
      .bind(legConId)
      .run();
    expect(
      (
        await req('/api/consumables/requisitions/CR-LEGACY-01/cancel', {
          method: 'POST',
          cookie: adminCookie,
          body: { reason: 'ยกเลิกใบเก่าที่ไม่ได้ตัดสต็อก' },
        })
      ).status,
    ).toBe(200);
    const legAfter = await proxy.env.DB.prepare('SELECT stock_qty FROM consumables WHERE id = ?')
      .bind(legConId)
      .first<{ stock_qty: number }>();
    expect(legAfter?.stock_qty).toBe(3);

    // 6. Invalid calendar date parameters never crash with 500
    expect((await req('/api/reports/stock?from=2026-99-99&to=2026-02-30', { cookie: adminCookie })).status).toBe(200);
    expect(
      (await req('/api/consumables/requisitions?from=2026-99-99&to=2026-02-30', { cookie: adminCookie })).status,
    ).toBe(200);

    // 7. pruneDatabaseHygiene deletes only the 20 orphan photos it processed from storage
    const nowOrph = Date.now();
    const oldTs = nowOrph - 48 * 3600 * 1000;
    for (let i = 0; i < 23; i++) {
      await proxy.env.DB.prepare(
        `INSERT INTO photos (id, transfer_id, movement_id, consumable_req_id, kind, storage_provider, file_key, mime_type, size_bytes, taken_by_id, taken_at)
         VALUES (?, NULL, NULL, NULL, 'pick', 'r2', ?, 'image/jpeg', 12, 'u5', ?)`,
      )
        .bind(`PH-ORPH-${i}`, `orphan/key-${i}.jpg`, oldTs)
        .run();
    }
    const orphanCountSql =
      'SELECT COUNT(*) AS cnt FROM photos WHERE transfer_id IS NULL AND movement_id IS NULL AND consumable_req_id IS NULL AND taken_at < ?';
    const beforePrune = await proxy.env.DB.prepare(orphanCountSql).bind(nowOrph - 24 * 3600 * 1000).first<{
      cnt: number;
    }>();
    await pruneDatabaseHygiene(proxy.env.DB, nowOrph, proxy.env);
    const afterFirstPrune = await proxy.env.DB.prepare(orphanCountSql).bind(nowOrph - 24 * 3600 * 1000).first<{
      cnt: number;
    }>();
    expect(Number(afterFirstPrune?.cnt ?? 0)).toBe(Number(beforePrune?.cnt ?? 0) - 20);
    await pruneDatabaseHygiene(proxy.env.DB, nowOrph, proxy.env);
    const afterSecondPrune = await proxy.env.DB.prepare(orphanCountSql).bind(nowOrph - 24 * 3600 * 1000).first<{
      cnt: number;
    }>();
    expect(Number(afterSecondPrune?.cnt ?? 0)).toBe(0);
  });

  it('enforces full-module audit regression fixes across consumables, movements, basket-types, audit, cache, and empty XLSX totals', async () => {
    const adminCookie = await loginAs('admin', '5555');
    const managerCookie = await loginAs('manee', '4444');
    const driverCookie = await loginAs('wichai', '3333');
    const staffBnjCookie = await loginAs('somchai', '1111');
    const staffKrtCookie = await loginAs('somying', '2222');

    // Make sure somchai is scoped to BNJ
    await req('/api/auth/me/warehouse', { method: 'PATCH', cookie: staffBnjCookie, body: { warehouseId: 'BNJ' } });

    // 1. hasHistory includes consumable_stock_logs even without requisitions, so zero-stock item cannot be non-admin deleted
    const logOnlyCon = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'วัสดุประวัติสต๊อกอย่างเดียว', code: 'LOGONLY01', unit: 'ชิ้น', unitPrice: 15, stockQty: 0 },
    });
    expect(logOnlyCon.status).toBe(201);
    const logOnlyId = logOnlyCon.json.consumable.id as string;

    expect(
      (
        await req(`/api/consumables/${logOnlyId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'in', qty: 3, note: 'รับเข้าทดสอบ' },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req(`/api/consumables/${logOnlyId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'missing', qty: 3, note: 'หายหมดทดสอบ' },
        })
      ).status,
    ).toBe(201);

    const listWithStats = await req('/api/consumables?all=1&includeStats=1', { cookie: managerCookie });
    expect(listWithStats.status).toBe(200);
    const logOnlyEntry = listWithStats.json.consumables.find((c: any) => c.id === logOnlyId);
    expect(logOnlyEntry).toBeDefined();
    expect(logOnlyEntry.stockQty).toBe(0);
    expect(logOnlyEntry.hasHistory).toBe(true);

    // Non-admin delete without reason is blocked with 409; admin delete with reason succeeds
    expect((await req(`/api/consumables/${logOnlyId}`, { method: 'DELETE', cookie: managerCookie })).status).toBe(409);
    expect(
      (
        await req(`/api/consumables/${logOnlyId}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ล้างรายการทดสอบ' },
        })
      ).status,
    ).toBe(200);

    // 2. Requisition cancel records warehouse_id & branch qty_before/qty_after,
    //    while status=cancelled & search properly scope requisitions summary, stock-logs, and warehouse-usage
    const canItemRes = await req('/api/consumables', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'เทปใสทดสอบ', code: 'TAPE99', unit: 'ม้วน', unitPrice: 25, stockQty: 0 },
    });
    expect(canItemRes.status).toBe(201);
    const canItemId = canItemRes.json.consumable.id as string;
    expect(
      (
        await req(`/api/consumables/${canItemId}/warehouse-stock`, {
          method: 'POST',
          cookie: adminCookie,
          body: { warehouseId: 'BNJ', action: 'in', qty: 10, note: 'เติมสต๊อก BNJ' },
        })
      ).status,
    ).toBe(201);

    const reqPhotoId = await uploadDummyPhoto(driverCookie, 'pick');
    const creqRes = await req('/api/consumables/requisitions', {
      method: 'POST',
      cookie: driverCookie,
      body: {
        warehouseId: 'BNJ',
        vehicleId: 'v1',
        items: [{ consumableId: canItemId, qty: 4 }],
        note: 'เบิกทดสอบยกเลิก',
        photoIds: [reqPhotoId],
      },
    });
    expect(creqRes.status).toBe(201);
    const creqId = creqRes.json.requisition.id as string;

    expect(
      (
        await req(`/api/consumables/requisitions/${creqId}/cancel`, {
          method: 'POST',
          cookie: adminCookie,
          body: { reason: 'ยกเลิกทดสอบสาขา' },
        })
      ).status,
    ).toBe(200);

    const searchLogs = await req(`/api/consumables/stock-logs?consumableId=${canItemId}&search=${encodeURIComponent(creqId)}`, {
      cookie: adminCookie,
    });
    expect(searchLogs.status).toBe(200);
    const cancelLog = searchLogs.json.logs.find((l: any) => l.kind === 'cancel');
    expect(cancelLog).toBeDefined();
    expect(cancelLog.warehouseId).toBe('BNJ');
    expect(cancelLog.warehouseAction).toBe('cancel');
    expect(cancelLog.qtyBefore).toBe(6);
    expect(cancelLog.qtyAfter).toBe(10);

    const cancelledSummary = await req(
      `/api/consumables/requisitions?status=cancelled&search=${encodeURIComponent(creqId)}`,
      { cookie: adminCookie },
    );
    expect(cancelledSummary.status).toBe(200);
    expect(cancelledSummary.json.requisitions.some((r: any) => r.id === creqId)).toBe(true);
    expect(cancelledSummary.json.summary.totalUsedQty).toBe(0);
    expect(cancelledSummary.json.summary.totalUsedAmount).toBe(0);

    const cancelledUsage = await req(
      `/api/consumables/warehouse-usage?groupBy=item&status=cancelled&search=${encodeURIComponent('TAPE99')}`,
      { cookie: adminCookie },
    );
    expect(cancelledUsage.status).toBe(200);
    const tapeRow = cancelledUsage.json.rows.find((r: any) => r.key === canItemId);
    if (tapeRow) {
      expect(tapeRow.used).toBe(0);
      expect(tapeRow.amount).toBe(0);
    }

    // 3. Branch manager GET /api/basket-types?includeTotals=1 scopes transit transfers to their branch
    const brMgrCreate = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ผู้จัดการบางน้ำจืด', username: 'mgr_bnj_t', password: '4444', role: 'manager', warehouseId: 'BNJ' },
    });
    expect(brMgrCreate.status).toBe(201);
    const branchMgrCookie = await loginAs('mgr_bnj_t', '4444');
    const bnjBtBefore = await req('/api/basket-types?includeTotals=1', { cookie: branchMgrCookie });
    expect(bnjBtBefore.status).toBe(200);
    const stdBnjBefore = bnjBtBefore.json.basketTypes.find((b: any) => b.id === 'STD').totalInSystem;

    // Unrouted transit (toWarehouseId = NULL) is visible to all branch managers (matching dashboard/summary),
    // while KRT->KRT (status='mgr') must NOT leak into BNJ's totalInSystem
    const krtPickPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const krtPick = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'KRT', vehicleId: 'v1', qty: 2, photoIds: [krtPickPhoto] },
    });
    expect(krtPick.status).toBe(201);
    const krtTrId = krtPick.json.transfer.id as string;

    const bnjBtDuringUnrouted = await req('/api/basket-types?includeTotals=1', { cookie: branchMgrCookie });
    expect(bnjBtDuringUnrouted.status).toBe(200);
    expect(bnjBtDuringUnrouted.json.basketTypes.find((b: any) => b.id === 'STD').totalInSystem).toBe(stdBnjBefore + 2);

    const krtDelivKrtPhoto = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${krtTrId}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: 'KRT', qty: 2, photoIds: [krtDelivKrtPhoto] },
        })
      ).status,
    ).toBe(200);

    const bnjBtAfterKrtMgr = await req('/api/basket-types?includeTotals=1', { cookie: branchMgrCookie });
    expect(bnjBtAfterKrtMgr.status).toBe(200);
    expect(bnjBtAfterKrtMgr.json.basketTypes.find((b: any) => b.id === 'STD').totalInSystem).toBe(stdBnjBefore);

    // 4. GET /api/movements & GET /api/reports/stock exclude transfer photos that Staff GET /api/photos/:id would reject (403)
    const krtPick2Photo = await uploadDummyPhoto(driverCookie, 'pick');
    const krtPick2 = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'KRT', vehicleId: 'v1', qty: 2, photoIds: [krtPick2Photo] },
    });
    expect(krtPick2.status).toBe(201);
    const krtTr2Id = krtPick2.json.transfer.id as string;
    const delivPhoto = await uploadDummyPhoto(driverCookie, 'deliver');
    expect(
      (
        await req(`/api/transfers/${krtTr2Id}/deliver`, {
          method: 'POST',
          cookie: driverCookie,
          body: { toWarehouseId: 'BNJ', qty: 2, photoIds: [delivPhoto] },
        })
      ).status,
    ).toBe(200);

    // Also create a BNJ transfer then cancel it so BNJ has a cancelled transfer photo in movements
    const cancelPickPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const bnjCancelPick = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', vehicleId: 'v1', qty: 1, photoIds: [cancelPickPhoto] },
    });
    expect(bnjCancelPick.status).toBe(201);
    const cancelTrId = bnjCancelPick.json.transfer.id as string;
    expect(
      (
        await req(`/api/transfers/${cancelTrId}/cancel`, {
          method: 'POST',
          cookie: adminCookie,
          body: { reason: 'ยกเลิกเทสกรองรูป' },
        })
      ).status,
    ).toBe(200);

    // Direct access to cancelled transfer photo is 403 for Staff at BNJ
    expect((await req(`/api/photos/${cancelPickPhoto}`, { cookie: staffBnjCookie })).status).toBe(403);
    // And GET /api/movements and /api/reports/stock must NEVER return an inaccessible photo to Staff
    const staffMvs = await req('/api/movements?warehouseId=BNJ', { cookie: staffBnjCookie });
    expect(staffMvs.status).toBe(200);
    for (const m of staffMvs.json.movements) {
      for (const p of m.photos || []) {
        const pr = await req(`/api/photos/${p.id}`, { cookie: staffBnjCookie });
        expect(pr.status).not.toBe(403);
      }
    }
    const staffRep = await req('/api/reports/stock?format=json&warehouse=BNJ', { cookie: staffBnjCookie });
    expect(staffRep.status).toBe(200);
    for (const m of staffRep.json.movements) {
      for (const p of m.photos || []) {
        const pr = await req(`/api/photos/${p.id}`, { cookie: staffBnjCookie });
        expect(pr.status).not.toBe(403);
      }
    }
    // Note: Staff at KRT (unrelated to BNJ receive) vs pick photo check cleanly via cancelled & staff endpoints

    // Clean up KRT->BNJ transfer back to KRT state isn't needed for later tests; let's also test reassign + audit edit filter
    const drv2Create = await req('/api/users', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'คนขับเทส 2', username: 'drv_test2', password: '3333', role: 'driver' },
    });
    expect(drv2Create.status).toBe(201);

    const rPickPhoto = await uploadDummyPhoto(driverCookie, 'pick');
    const rPick = await req('/api/transfers', {
      method: 'POST',
      cookie: driverCookie,
      body: { fromWarehouseId: 'BNJ', vehicleId: 'v1', qty: 1, photoIds: [rPickPhoto] },
    });
    expect(rPick.status).toBe(201);
    const rTrId = rPick.json.transfer.id as string;

    expect(
      (
        await req(`/api/transfers/${rTrId}/reassign`, {
          method: 'POST',
          cookie: adminCookie,
          body: { driverId: drv2Create.json.id, note: 'เปลี่ยนคนขับทดสอบ' },
        })
      ).status,
    ).toBe(200);

    // 5. GET /api/audit?kind=edit includes โอน, ปิดใช้งาน, เปิดใช้งาน, ย้ายสถานะ
    expect(
      (
        await req('/api/warehouses/BNJ/bucket-move', {
          method: 'POST',
          cookie: managerCookie,
          body: { fromBucket: 'inUse', toBucket: 'empty', qty: 1, note: 'ย้ายสถานะทดสอบ audit' },
        })
      ).status,
    ).toBe(200);

    const emptyBtRes = await req('/api/basket-types', {
      method: 'POST',
      cookie: adminCookie,
      body: { name: 'ประเภทศูนย์ทดสอบ', code: 'ZERO99', colorHex: '#0891b2' },
    });
    expect(emptyBtRes.status).toBe(201);
    const emptyBtId = emptyBtRes.json.basketType.id as string;
    expect(
      (
        await req(`/api/basket-types/${emptyBtId}`, {
          method: 'PATCH',
          cookie: adminCookie,
          body: { isActive: false },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await req(`/api/basket-types/${emptyBtId}`, {
          method: 'PATCH',
          cookie: adminCookie,
          body: { isActive: true },
        })
      ).status,
    ).toBe(200);

    const editAudit = await req('/api/audit?kind=edit', { cookie: adminCookie });
    expect(editAudit.status).toBe(200);
    const editActions = editAudit.json.logs.map((l: any) => String(l.action));
    expect(editActions.some((a: string) => a.includes('โอน'))).toBe(true);
    expect(editActions.some((a: string) => a.includes('ย้ายสถานะ'))).toBe(true);
    expect(editActions.some((a: string) => a.includes('ปิดใช้งาน'))).toBe(true);
    expect(editActions.some((a: string) => a.includes('เปิดใช้งาน'))).toBe(true);

    // 6. Deleting a requisition owning d1_pending photos invalidates cached pendingPhotosCount immediately
    await proxy.env.DB.prepare(
      `INSERT INTO photos (id, consumable_req_id, kind, storage_provider, file_key, mime_type, size_bytes, data_base64, taken_by_id, taken_at)
       VALUES ('PH-PEND-CREQ', ?, 'pick', 'd1_pending', 'pending/PH-PEND-CREQ.jpg', 'image/jpeg', 12, '/9j/4AAQSkZJ/9k=', 'u3', ?)`,
    )
      .bind(creqId, Date.now())
      .run();
    const warmSettings = await req('/api/settings', { cookie: adminCookie });
    expect(warmSettings.status).toBe(200);
    const pendingBeforeDel = warmSettings.json.settings.pendingPhotosCount as number;
    expect(pendingBeforeDel).toBeGreaterThanOrEqual(1);

    expect(
      (
        await req(`/api/consumables/requisitions/${creqId}`, {
          method: 'DELETE',
          cookie: adminCookie,
          body: { reason: 'ลบใบเบิกล้างรูป pending' },
        })
      ).status,
    ).toBe(200);
    const settingsAfterDel = await req('/api/settings', { cookie: adminCookie });
    expect(settingsAfterDel.status).toBe(200);
    expect(settingsAfterDel.json.settings.pendingPhotosCount).toBe(pendingBeforeDel - 1);

    // 7. XLSX stock report for zero-stock basketType writes 0 (0.0%) in total percent cell instead of hardcoded 1 (100.0%)
    const zeroXlsx = await app.fetch(
      new Request(`http://localhost/api/reports/stock?format=xlsx&warehouse=all&basketTypeId=${emptyBtId}`, {
        headers: { Cookie: adminCookie },
      }),
      proxy.env,
      execCtx(),
    );
    expect(zeroXlsx.status).toBe(200);
    const { unzipSync, strFromU8 } = await import('fflate');
    const zeroZip = unzipSync(new Uint8Array(await zeroXlsx.arrayBuffer()));
    const sheetXml = strFromU8(zeroZip['xl/worksheets/sheet1.xml']);
    expect(sheetXml).toContain('<v>0</v></c></row>');
    expect(sheetXml).not.toContain('<v>1</v></c></row>');

    // Keep somchai unused check happy by cleaning staffKrtCookie reference cleanly
    expect((await req('/api/warehouses', { cookie: staffKrtCookie })).status).toBe(200);
  });
});
