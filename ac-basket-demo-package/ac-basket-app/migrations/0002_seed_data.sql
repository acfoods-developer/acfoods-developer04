-- Initial operational seed for A&C Basket Management (idempotent)
INSERT OR IGNORE INTO warehouses (id, name, color_hex, in_use, empty, damaged, destroy, is_active, version, created_at, updated_at) VALUES
  ('BNJ', 'คลังบางน้ำจืด', '#1d4ed8', 420, 180, 12, 8, 1, 1, 1732250000000, 1732250000000),
  ('KRT', 'คลังโคราช', '#0d9488', 260, 140, 6, 4, 1, 1, 1732250000000, 1732250000000);

INSERT OR IGNORE INTO users (id, name, username, password_hash, role, warehouse_id, last_warehouse_id, is_active, created_at, updated_at) VALUES
  ('u1', 'สมชาย ใจดี', 'somchai', 'pbkdf2_sha256$50000$2dd11d5b5f82ec86b57d4eac83fd926c$461771797bf6e172e2ca800858736a1408bff8b8e270f4e02707f0ff21dcbbb6', 'staff', 'BNJ', 'BNJ', 1, 1732250000000, 1732250000000),
  ('u2', 'สมหญิง รักงาน', 'somying', 'pbkdf2_sha256$50000$3b9913076702bb2351a4455c0e01eb3f$8ab3fd7c33ee5ab9e2a201cb677739d727fc5aae83baa7e5c4f9cf6c265f98d3', 'staff', 'KRT', 'KRT', 1, 1732250000000, 1732250000000),
  ('u3', 'วิชัย ขับรถ', 'wichai', 'pbkdf2_sha256$50000$83d8e478067fff231bca0be972c0e3fd$f78373f0e50860d4a295d4fa4d8abede2393102a18a2674d37256a5f13f8008d', 'driver', NULL, NULL, 1, 1732250000000, 1732250000000),
  ('u6', 'สมศักดิ์ ขับรถ', 'somsak', 'pbkdf2_sha256$50000$6162525cf78441b3e9ce44d28d94809e$846cb8dd7d23e178ad506e75acc60954456604306d5cadc730ee7e028f5b802d', 'driver', NULL, NULL, 1, 1732250000000, 1732250000000),
  ('u7', 'ประเสริฐ ขับรถ', 'prasert', 'pbkdf2_sha256$50000$d43845a267f9144353696908bddc097e$0059e7d3c76da0112fc94c9b733ec9d54bc70ef7e5d7120f63adb228cddd7553', 'driver', NULL, NULL, 1, 1732250000000, 1732250000000),
  ('u4', 'คุณมานี ผู้จัดการ', 'manee', 'pbkdf2_sha256$50000$8fa321349e981d85c47a1c91f91f8086$2be3296094f2c9209eb77c8d0733f90c394812c5dd3b9c856e216b57494d1238', 'manager', NULL, NULL, 1, 1732250000000, 1732250000000),
  ('u5', 'แอดมิน A&C', 'admin', 'pbkdf2_sha256$50000$9e04f747e72da44498cf56ca20bcc866$511db10220c076530bd8376c59f8aabea2ce5c88f909f1a3300715306572b49b', 'admin', NULL, NULL, 1, 1732250000000, 1732250000000);

INSERT OR IGNORE INTO vehicles (id, label, plate_no, default_driver_id, is_active, created_at, updated_at) VALUES
  ('v1', 'รถ 1 · 70-1234', '70-1234', 'u3', 1, 1732250000000, 1732250000000),
  ('v2', 'รถ 2 · 71-5678', '71-5678', 'u6', 1, 1732250000000, 1732250000000),
  ('v3', 'รถ 3 · 72-9012', '72-9012', 'u7', 1, 1732250000000, 1732250000000);