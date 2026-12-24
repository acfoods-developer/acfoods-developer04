# A&C Basket Management (Production App)

ระบบติดตามและจัดการตะกร้าพลาสติกใส่เนื้อหมู (Cloudflare Workers + D1 SQL + Workers Static Assets + Google Drive / Google Sheets 9 แท็บ)

## ลิงก์ใช้งานจริง & ข้อมูลระบบส่งมอบ

- **Production URL**: `https://ac-basket-app.sale-acfoods001.workers.dev`
- **Cloudflare Account ID**: `a7c43e24e1ee418580834e182e675aa2` (`sale-acfoods001.workers.dev`)
- **D1 Database**: `ac-basket-db` (`6a8b132a-1768-4eba-8e74-059843bea171`) — 7 Migrations (`migrations/0001..0007.sql`)
- **Google Drive Backup Folder ID**: `1jupCRoBu6cE7KxS_XjBd5eVvPpjUCezq`
- **Google Sheet ฐานข้อมูล (9 แท็บ)**: `1b6yWwaBb1VI-lckVnueycMdpu-MXHuVHSPtXNT5Z01I`

## เอกสารส่งมอบในโฟลเดอร์ `docs/`

1. **คู่มือการใช้งานฉบับส่งมอบ (ครบทุกบทบาท ทุกหน้าจอ ทุกฟีเจอร์ — 58 หัวข้อ + Matrix & FAQ)**
   - `docs/user-manual-handover.html` *(ไฟล์เดียว ฝังภาพทั้งหมด เปิดดูออฟไลน์ ค้นหาและคลิกซูมภาพได้)*
   - `docs/user-manual-handover.pdf` *(มาตรฐานกระดาษ A4 พร้อมพิมพ์และใบลงนามตรวจรับมอบ)*
2. **เอกสารเปรียบเทียบขอบเขตงาน (Handoff Spec vs Production จริง — 12 หมวด + 9 ชุดฟีเจอร์เสริม)**
   - `docs/handoff-vs-production-comparison.html`
   - `docs/handoff-vs-production-comparison.pdf`

## โครงสร้างระบบและความสามารถหลัก

- **Frontend**: React + TypeScript + Vite PWA (`src/client/`) เสิร์ฟผ่าน Cloudflare Workers Static Assets (`dist/client/`, Service Worker `ac-basket-shell-v16`)
  - **พนักงานคลัง (`staff`) & พนักงานขนส่ง (`driver`)**: Mobile-first PWA, รองรับกล้องหลังพร้อมบีบอัดรูปอัตโนมัติ (max 1280px), คิวออฟไลน์ (IndexedDB + `idempotencyKey`), เลือก **ประเภทตะกร้า** ตอนเบิก/แจ้งชำรุด, ดูยอดแยกประเภท × สถานะบนหน้าแรก, **เลือกส่งมอบกลับคลังต้นทางได้ (ตีกลับ/วนรอบ)** และป้องกันการพิมพ์เลข `0` นำหน้าในช่องกรอกจำนวนทุกจุด
  - **ผู้จัดการคลังสาขา (`manager` ผูกคลัง) & ผู้จัดการสำนักงานใหญ่ (`manager` ทุกคลัง)**: Desktop/Tablet Dashboard กรองดูภาพรวมและประวัติแยกตามประเภทตะกร้าได้ พร้อมตาราง/การ์ดแสดง **ยอดแยกตามประเภท × สถานะ (กำลังใช้งาน / ว่าง / ชำรุด / รอทำลาย)** ทุกหน้าจอเมื่อมีหลายประเภท, **แก้ไขชื่อและสีการ์ดคลังสินค้า**, **ตั้งชื่อสถานะ 4 ช่องได้อิสระ** (HQ Manager & Admin), แยกขอบเขตสิทธิ์สาขาอย่างเคร่งครัด, ปิดเรื่องตะกร้าหาย, ย้ายสถานะ/ปรับปรุงสต๊อกแยกตามประเภทตะกร้า, เพิ่ม/แก้ไข/ปิดใช้งาน/ลบประเภทตะกร้า และส่งออก A4 จากข้อมูลจริงในฐานข้อมูลครบ 4 รูปแบบทั้งโหมด **สีมาตรฐาน** และ **ขาวดำทางการ** (`.xlsx` OpenXML สูตรอัตโนมัติพร้อมชีตแยกตามประเภท / PDF กรอบคู่ลงนาม 3 ฝ่าย / JPEG)
  - **Admin (`admin`)**: จัดการผู้ใช้/สิทธิ์/สาขา (รองรับการ์ดบนมือถือ), **จัดการประเภทตะกร้า (`POST/PATCH/DELETE /api/basket-types`)**, **แก้ไขสีคลังสินค้า & ตั้งชื่อสถานะ 4 ช่อง**, **ปิดใช้งานคลังแบบ Soft Delete & เปิดใช้งานคลังกลับมา (`DELETE /api/warehouses/:id`, `POST /api/warehouses/:id/reactivate`)**, **↩ ตีกลับ / ยกเลิกงาน (`POST /api/transfers/:id/cancel`)**, จัดการทะเบียนรถขนส่ง (เพิ่ม/แก้ไข/ปิด-เปิด/ลบรถที่ยังไม่มีงาน), สำรองข้อมูล Google Drive/Sheets, ตั้งค่านโยบายการทำงาน และ Audit Log
  - **ทุกบทบาท**: เปลี่ยนรหัส PIN ด้วยตนเองได้ (ล็อก `Username` และชื่อพนักงานไม่ให้แก้เองเพื่อป้องกันเข้าสู่ระบบไม่ได้) และศูนย์แจ้งเตือน 🔔 + PWA App Badge แบบเรียลไทม์
- **Backend**: Cloudflare Workers + Hono (`src/worker/`) + Cloudflare D1 (`ac-basket-db`)
  - Password hashing: `PBKDF2-SHA256` (50,000 iterations) + Signed `HttpOnly` Cookie + Brute-force rate limit (8 ครั้ง / 15 นาที)
  - Atomic Transactions (`db.batch` + status/version guards + `idempotencyKey` + Dual-Sync `warehouse_basket_stocks` ⇄ `warehouses`) ป้องกันรับซ้ำและรักษาสมการ Zero-Sum Conservation ทั้งระดับรวมและแยกตามประเภทตะกร้า
- **Photo Storage, Automated Backup & Alerts**:
  - อัปโหลดรูปแยกเดือน (`photos/YYYY-MM/`) ขึ้น Google Drive ผ่าน Apps Script Bridge (พร้อม Fallback ลง `d1_pending` และ Edge Cache 24 ชม.)
  - Cron Trigger (`0 19 * * *` UTC = 02:00 น. เวลาไทย) + ปุ่มสำรองทันทีในหน้า Admin สร้าง Daily Snapshot, DB JSON (`db-backups/YYYY-MM/`), CSV (`daily-reports/YYYY-MM/`) และซิงก์ Google Sheets ครบ 9 แท็บภาษาไทย
  - แจ้งเตือนทันทีเมื่อส่งมอบ/พบตะกร้าหาย ผ่านศูนย์แจ้งเตือน 🔔 ในแอป และ PWA Notification บนเครื่อง

## การรันในเครื่อง (Local Development)

1. ติดตั้งแพ็กเกจ:

   ```bash
   npm install
   ```

2. สร้างไฟล์ `.dev.vars` จากไฟล์แม่แบบ (ห้าม commit `.dev.vars` ขึ้น Git):

   ```bash
   cp .dev.vars.example .dev.vars
   ```

   แล้วกรอกค่า `SESSION_SECRET` และค่าเชื่อมต่อ Google Drive / Apps Script Bridge
3. รัน Migration ลงฐานข้อมูล Local D1 (ครบทั้ง 7 ชุด `0001..0007`):

   ```bash
   npm run db:migrate:local
   ```

4. Build และรัน Local Worker:

   ```bash
   npm run dev
   ```

   *(หรือรันทดสอบอัตโนมัติ: `npx vitest run --no-file-parallelism` — 3 ไฟล์ / 22 Tests)*

## การตั้งค่า Secret & Deploy Production

1. ตั้งค่า Session Secret บน Cloudflare:

   ```bash
   npx wrangler secret put SESSION_SECRET
   ```

2. เชื่อมต่อ Google Drive (เลือก 1 วิธี):
   - **วิธี A (Google Apps Script Bridge — ใช้งานอยู่ปัจจุบัน)**:
     - นำโค้ดจาก `scripts/google-apps-script-bridge.gs` ไปวางใน Apps Script ของบัญชีเจ้าของโฟลเดอร์ ตั้งค่า `SHARED_SECRET` ให้ตรงกับ `GDRIVE_BRIDGE_TOKEN` แล้ว Deploy เป็น Web App
     - ตั้ง Secret:

       ```bash
       npx wrangler secret put GDRIVE_BRIDGE_URL
       npx wrangler secret put GDRIVE_BRIDGE_TOKEN
       ```

   - **วิธี B (Google OAuth 2.0 Refresh Token)**:
     - รัน `GDRIVE_CLIENT_ID=... GDRIVE_CLIENT_SECRET=... node scripts/get-gdrive-refresh-token.mjs`
     - ตั้ง Secret `GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET`, `GDRIVE_REFRESH_TOKEN`
3. รัน Remote Migration และ Deploy (ใช้บัญชี `sale.acfoods001@gmail.com` / Account ID `a7c43e24e1ee418580834e182e675aa2`):

   ```powershell
   Remove-Item Env:CLOUDFLARE_API_TOKEN -ErrorAction SilentlyContinue
   npx wrangler whoami
   npm run db:migrate:remote
   npm run deploy
   ```

## บัญชีเริ่มต้น (จาก `migrations/0002_seed_data.sql`)
>
> **สำคัญ**: เปลี่ยนรหัสผ่านทุกบัญชีทันทีหลังล็อกอินครั้งแรกผ่านเมนูโปรไฟล์มุมขวาบน หรือหน้า Admin (`👥 ผู้ใช้`)

- `admin` / `5555` (Admin)
- `manee` / `4444` (ผู้จัดการสำนักงานใหญ่)
- `somchai` / `1111` (พนักงานคลังบางน้ำจืด)
- `somying` / `2222` (พนักงานคลังโคราช)
- `wichai` / `3333`, `somsak` / `6666`, `prasert` / `7777` (พนักงานขนส่ง)
