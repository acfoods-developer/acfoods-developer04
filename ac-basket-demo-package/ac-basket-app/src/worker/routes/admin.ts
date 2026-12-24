import { Hono } from 'hono';
import { ROLE_LABELS, type Role } from '../../shared/types';
import {
  createUserSchema,
  createVehicleSchema,
  updateSettingsSchema,
  updateUserSchema,
  updateVehicleSchema,
} from '../../shared/validation';
import type { HonoEnv } from '../lib/types';
import { hashPassword } from '../lib/crypto';
import {
  getAdminAlertSettings,
  getScopedWarehouseId,
  invalidateSettingsCache,
  requireAuth,
  requireRole,
} from '../lib/auth';
import { sendTestAlert } from '../lib/notify';
import { testGasBridge } from '../lib/gdrive';
import { runBackup, syncGdrivePhotosToR2 } from '../lib/backup';

export const adminRoutes = new Hono<HonoEnv>();

adminRoutes.get('/vehicles', requireAuth, requireRole('driver', 'manager', 'admin'), async (c) => {
  const includeInactive = c.req.query('all') === '1' && ['manager', 'admin'].includes(c.get('user').role);
  const rows = await c.env.DB.prepare(
    includeInactive
      ? 'SELECT * FROM vehicles ORDER BY created_at ASC'
      : 'SELECT * FROM vehicles WHERE is_active = 1 ORDER BY created_at ASC',
  ).all<{
    id: string;
    label: string;
    plate_no: string;
    default_driver_id: string | null;
    is_active: number;
  }>();
  return c.json({
    vehicles: (rows.results || []).map((v) => ({
      id: v.id,
      label: v.label,
      plateNo: v.plate_no,
      defaultDriverId: v.default_driver_id,
      isActive: v.is_active === 1,
    })),
  });
});

adminRoutes.post('/vehicles', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const actor = c.get('user');
  if (getScopedWarehouseId(actor)) {
    return c.json({ error: 'ไม่มีสิทธิ์จัดการข้อมูลรถขนส่งส่วนกลาง' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = createVehicleSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'กรุณากรอกข้อมูลรถให้ครบถ้วน' }, 400);

  const defaultDriverId = parsed.data.defaultDriverId || null;
  if (defaultDriverId) {
    const drv = await c.env.DB.prepare("SELECT id FROM users WHERE id = ? AND role = 'driver' AND is_active = 1")
      .bind(defaultDriverId)
      .first();
    if (!drv) return c.json({ error: 'ไม่พบพนักงานขับรถที่เลือก หรือบัญชีถูกปิดใช้งานแล้ว' }, 400);
  }

  const id = `VEH-${crypto.randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const driverGuard = defaultDriverId ? "WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'driver' AND is_active = 1)" : '';
  const drvBinds = defaultDriverId ? [defaultDriverId] : [];
  const vehRes = await c.env.DB.prepare(
    `INSERT INTO vehicles (id, label, plate_no, default_driver_id, is_active, created_at, updated_at)
     SELECT ?, ?, ?, ?, 1, ?, ? ${driverGuard}`,
  )
    .bind(id, parsed.data.label, parsed.data.plateNo, defaultDriverId, now, now, ...drvBinds)
    .run();
  if ((vehRes.meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่พบพนักงานขับรถที่เลือก หรือบัญชีถูกปิดใช้งานแล้ว' }, 400);
  }
  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'เพิ่มรถขนส่ง', ?)`,
  )
    .bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      actor.id,
      actor.name,
      actor.role,
      `${parsed.data.label} (${parsed.data.plateNo})`,
    )
    .run();

  return c.json({ id }, 201);
});

adminRoutes.patch('/vehicles/:id', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const actor = c.get('user');
  if (getScopedWarehouseId(actor)) {
    return c.json({ error: 'ไม่มีสิทธิ์จัดการข้อมูลรถขนส่งส่วนกลาง' }, 403);
  }
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = updateVehicleSchema.safeParse(body);
  if (!parsed.success) return c.json({ error: 'ข้อมูลรถไม่ถูกต้อง' }, 400);

  const existing = await c.env.DB.prepare('SELECT * FROM vehicles WHERE id = ?')
    .bind(id)
    .first<{
      id: string;
      label: string;
      plate_no: string;
      default_driver_id: string | null;
      is_active: number;
    }>();
  if (!existing) return c.json({ error: 'ไม่พบข้อมูลรถ' }, 404);

  const label = parsed.data.label ?? existing.label;
  const plateNo = parsed.data.plateNo ?? existing.plate_no;
  const defaultDriverId =
    parsed.data.defaultDriverId !== undefined ? parsed.data.defaultDriverId || null : existing.default_driver_id;
  const isActive = parsed.data.isActive !== undefined ? (parsed.data.isActive ? 1 : 0) : existing.is_active;
  const now = Date.now();

  if (parsed.data.defaultDriverId) {
    const drv = await c.env.DB.prepare("SELECT id FROM users WHERE id = ? AND role = 'driver' AND is_active = 1")
      .bind(parsed.data.defaultDriverId)
      .first();
    if (!drv) return c.json({ error: 'ไม่พบพนักงานขับรถที่เลือก หรือบัญชีถูกปิดใช้งานแล้ว' }, 400);
  }

  const drvGuard = parsed.data.defaultDriverId
    ? "AND EXISTS (SELECT 1 FROM users WHERE id = ? AND role = 'driver' AND is_active = 1)"
    : '';
  const drvBinds = parsed.data.defaultDriverId ? [parsed.data.defaultDriverId] : [];
  const updRes = await c.env.DB.prepare(
    `UPDATE vehicles SET label = ?, plate_no = ?, default_driver_id = ?, is_active = ?, updated_at = ? WHERE id = ? ${drvGuard}`,
  )
    .bind(label, plateNo, defaultDriverId, isActive, now, id, ...drvBinds)
    .run();
  if ((updRes.meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่สามารถแก้ไขข้อมูลรถได้ กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }
  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'แก้ไขรถขนส่ง', ?)`,
  )
    .bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      actor.id,
      actor.name,
      actor.role,
      `${label} (${plateNo}) ${isActive ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}`,
    )
    .run();
  return c.json({ ok: true });
});

adminRoutes.delete('/vehicles/:id', requireAuth, requireRole('manager', 'admin'), async (c) => {
  const actor = c.get('user');
  if (getScopedWarehouseId(actor)) {
    return c.json({ error: 'ไม่มีสิทธิ์จัดการข้อมูลรถขนส่งส่วนกลาง' }, 403);
  }
  const id = c.req.param('id');
  const existing = await c.env.DB.prepare('SELECT id, label, plate_no FROM vehicles WHERE id = ?')
    .bind(id)
    .first<{ id: string; label: string; plate_no: string }>();
  if (!existing) return c.json({ error: 'ไม่พบข้อมูลรถ' }, 404);

  const [usedTransfers, usedConsumables] = await Promise.all([
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM transfers WHERE vehicle_id = ?')
      .bind(id)
      .first<{ cnt: number }>(),
    c.env.DB.prepare('SELECT COUNT(*) AS cnt FROM consumable_requisitions WHERE vehicle_id = ?')
      .bind(id)
      .first<{ cnt: number }>(),
  ]);
  const trCnt = Number(usedTransfers?.cnt ?? 0);
  const conCnt = Number(usedConsumables?.cnt ?? 0);
  if (trCnt > 0 || conCnt > 0) {
    const parts: string[] = [];
    if (trCnt > 0) parts.push(`ขนส่งวัสดุ ${trCnt} งาน`);
    if (conCnt > 0) parts.push(`เบิกวัสดุสิ้นเปลือง ${conCnt}`);
    return c.json(
      { error: `รถ "${existing.label}" มีประวัติ${parts.join(' และ ')}แล้ว กรุณากด "ปิดใช้งาน" แทนการลบเพื่อเก็บประวัติ` },
      409,
    );
  }

  const now = Date.now();
  const delRes = await c.env.DB.prepare(
    `DELETE FROM vehicles
     WHERE id = ?
       AND NOT EXISTS (SELECT 1 FROM transfers WHERE vehicle_id = ?)
       AND NOT EXISTS (SELECT 1 FROM consumable_requisitions WHERE vehicle_id = ?)`,
  )
    .bind(id, id, id)
    .run();
  if ((delRes.meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่สามารถลบรถขนส่งได้ ข้อมูลมีการเปลี่ยนแปลง กรุณารีเฟรชและดำเนินการใหม่อีกครั้ง' }, 409);
  }
  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'ลบรถขนส่ง', ?)`,
  )
    .bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      actor.id,
      actor.name,
      actor.role,
      `${existing.label} (${existing.plate_no})`,
    )
    .run();
  return c.json({ ok: true });
});

adminRoutes.get('/users', requireAuth, requireRole('admin'), async (c) => {
  const rows = await c.env.DB.prepare(
    `SELECT id, name, username, role, warehouse_id, last_warehouse_id, is_active
     FROM users
     ORDER BY created_at ASC`,
  ).all<{
    id: string;
    name: string;
    username: string;
    role: Role;
    warehouse_id: string | null;
    last_warehouse_id: string | null;
    is_active: number;
  }>();

  const users = (rows.results || []).map((u) => ({
    id: u.id,
    name: u.name,
    username: u.username,
    role: u.role,
    warehouseId: u.warehouse_id,
    lastWarehouseId: u.last_warehouse_id,
    isActive: u.is_active === 1,
  }));
  return c.json({ users });
});

adminRoutes.post('/users', requireAuth, requireRole('admin'), async (c) => {
  const actor = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกข้อมูลผู้ใช้ให้ครบถ้วน' }, 400);
  }

  const { name, username, password, role, warehouseId } = parsed.data;
  const dup = await c.env.DB.prepare('SELECT id FROM users WHERE username = ?').bind(username).first();
  if (dup) return c.json({ error: 'ชื่อผู้ใช้นี้ถูกใช้แล้ว' }, 409);

  const id = `u-${crypto.randomUUID().slice(0, 8)}`;
  const pwHash = await hashPassword(password);
  const now = Date.now();
  const wh = warehouseId || null;

  if (wh) {
    const whOk = await c.env.DB.prepare('SELECT id FROM warehouses WHERE id = ? AND is_active = 1').bind(wh).first();
    if (!whOk) return c.json({ error: 'ไม่พบคลังที่เลือก หรือคลังนี้ถูกปิดใช้งานแล้ว' }, 400);
  }

  const whGuard = wh ? 'WHERE EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)' : '';
  const whBinds = wh ? [wh] : [];
  try {
    const insRes = await c.env.DB.prepare(
      `INSERT INTO users (id, name, username, password_hash, role, warehouse_id, last_warehouse_id, is_active, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, 1, ?, ? ${whGuard}`,
    )
      .bind(id, name, username, pwHash, role, wh, wh, now, now, ...whBinds)
      .run();
    if ((insRes.meta?.changes ?? 0) !== 1) {
      return c.json({ error: 'ไม่พบคลังที่เลือก หรือคลังนี้ถูกปิดใช้งานแล้ว' }, 400);
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE')) {
      return c.json({ error: 'ชื่อผู้ใช้นี้ถูกใช้แล้ว' }, 409);
    }
    throw err;
  }

  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'เพิ่มผู้ใช้', ?)`,
  )
    .bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      actor.id,
      actor.name,
      actor.role,
      `${name} (@${username}, ${ROLE_LABELS[role]})`,
    )
    .run();

  return c.json({ id }, 201);
});

adminRoutes.patch('/users/:id', requireAuth, requireRole('admin'), async (c) => {
  const actor = c.get('user');
  const id = c.req.param('id');
  const body = await c.req.json().catch(() => null);
  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'ข้อมูลผู้ใช้ไม่ถูกต้อง' }, 400);
  }

  const existing = await c.env.DB.prepare(
    'SELECT id, name, username, role, warehouse_id, is_active FROM users WHERE id = ?',
  )
    .bind(id)
    .first<{
      id: string;
      name: string;
      username: string;
      role: Role;
      warehouse_id: string | null;
      is_active: number;
    }>();
  if (!existing) return c.json({ error: 'ไม่พบผู้ใช้' }, 404);

  const dup = await c.env.DB.prepare('SELECT id FROM users WHERE username = ? AND id != ?')
    .bind(parsed.data.username, id)
    .first();
  if (dup) return c.json({ error: 'ชื่อผู้ใช้นี้ซ้ำกับผู้ใช้อื่น' }, 409);

  if (id === actor.id && parsed.data.role && parsed.data.role !== existing.role) {
    return c.json({ error: 'เปลี่ยนบทบาทของตัวเองไม่ได้' }, 400);
  }
  if (id === actor.id && parsed.data.isActive === false) {
    return c.json({ error: 'ปิดการใช้งานบัญชีตัวเองไม่ได้' }, 400);
  }

  const nextRole: Role = id === actor.id ? existing.role : parsed.data.role ?? existing.role;
  const nextWh = parsed.data.warehouseId !== undefined ? parsed.data.warehouseId || null : existing.warehouse_id;
  const whChanged = nextWh !== existing.warehouse_id;
  const nextActive = parsed.data.isActive !== undefined ? (parsed.data.isActive ? 1 : 0) : existing.is_active;
  if (nextActive === 1 && nextWh) {
    const whOk = await c.env.DB.prepare('SELECT id FROM warehouses WHERE id = ? AND is_active = 1').bind(nextWh).first();
    if (!whOk) {
      return c.json({ error: 'ไม่พบคลังที่เลือก หรือคลังนี้ถูกปิดใช้งานแล้ว กรุณาย้ายคลังก่อนเปิดใช้งานผู้ใช้' }, 400);
    }
  }
  const now = Date.now();
  const updWhGuard =
    nextActive === 1 && nextWh ? 'AND EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)' : '';
  const updWhBinds = nextActive === 1 && nextWh ? [nextWh] : [];

  let userUpdRes: D1Result;
  try {
    if (parsed.data.password) {
      const pwHash = await hashPassword(parsed.data.password);
      userUpdRes = await (whChanged
        ? c.env.DB.prepare(
            `UPDATE users
             SET name = ?, username = ?, password_hash = ?, role = ?, warehouse_id = ?, last_warehouse_id = ?, is_active = ?, updated_at = ?
             WHERE id = ? ${updWhGuard}`,
          ).bind(
            parsed.data.name,
            parsed.data.username,
            pwHash,
            nextRole,
            nextWh,
            nextWh,
            nextActive,
            now,
            id,
            ...updWhBinds,
          )
        : c.env.DB.prepare(
            `UPDATE users
             SET name = ?, username = ?, password_hash = ?, role = ?, warehouse_id = ?, is_active = ?, updated_at = ?
             WHERE id = ? ${updWhGuard}`,
          ).bind(parsed.data.name, parsed.data.username, pwHash, nextRole, nextWh, nextActive, now, id, ...updWhBinds)
      ).run();
    } else {
      userUpdRes = await (whChanged
        ? c.env.DB.prepare(
            `UPDATE users
             SET name = ?, username = ?, role = ?, warehouse_id = ?, last_warehouse_id = ?, is_active = ?, updated_at = ?
             WHERE id = ? ${updWhGuard}`,
          ).bind(
            parsed.data.name,
            parsed.data.username,
            nextRole,
            nextWh,
            nextWh,
            nextActive,
            now,
            id,
            ...updWhBinds,
          )
        : c.env.DB.prepare(
            `UPDATE users
             SET name = ?, username = ?, role = ?, warehouse_id = ?, is_active = ?, updated_at = ?
             WHERE id = ? ${updWhGuard}`,
          ).bind(parsed.data.name, parsed.data.username, nextRole, nextWh, nextActive, now, id, ...updWhBinds)
      ).run();
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('UNIQUE')) {
      return c.json({ error: 'ชื่อผู้ใช้นี้ซ้ำกับผู้ใช้อื่น' }, 409);
    }
    throw err;
  }

  if ((userUpdRes.meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่พบคลังที่เลือก หรือคลังนี้ถูกปิดใช้งานแล้ว กรุณาย้ายคลังก่อนเปิดใช้งานผู้ใช้' }, 400);
  }

  const stmts: D1PreparedStatement[] = [];
  if (nextRole !== existing.role || whChanged || nextActive === 0) {
    stmts.push(c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id));
  } else if (parsed.data.password) {
    if (id === actor.id) {
      stmts.push(
        c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(
          id,
          c.get('sessionTokenHash'),
        ),
      );
    } else {
      stmts.push(c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id));
    }
  }

  const statusNote =
    existing.is_active !== nextActive
      ? nextActive === 1
        ? ' [สถานะ: ปิดใช้งาน → เปิดใช้งาน]'
        : ' [สถานะ: เปิดใช้งาน → ปิดใช้งาน]'
      : '';
  const whNote = whChanged ? ` [คลัง: ${existing.warehouse_id || 'ส่วนกลาง'} → ${nextWh || 'ส่วนกลาง'}]` : '';
  const pwNote = parsed.data.password ? ' (เปลี่ยนรหัสผ่าน)' : '';

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, 'แก้ไขผู้ใช้', ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      actor.id,
      actor.name,
      actor.role,
      `${existing.name}/@${existing.username}/${ROLE_LABELS[existing.role]} → ${parsed.data.name}/@${parsed.data.username}/${ROLE_LABELS[nextRole]}${whNote}${statusNote}${pwNote}`,
    ),
  );
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

adminRoutes.delete('/users/:id', requireAuth, requireRole('admin'), async (c) => {
  const actor = c.get('user');
  const id = c.req.param('id');
  if (id === actor.id) return c.json({ error: 'ลบบัญชีตัวเองไม่ได้' }, 400);

  const existing = await c.env.DB.prepare('SELECT id, name, username FROM users WHERE id = ?')
    .bind(id)
    .first<{ id: string; name: string; username: string }>();
  if (!existing) return c.json({ error: 'ไม่พบผู้ใช้' }, 404);

  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
    c.env.DB.prepare('UPDATE users SET is_active = 0, updated_at = ? WHERE id = ?').bind(now, id),
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, 'ปิดใช้งานผู้ใช้', ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      actor.id,
      actor.name,
      actor.role,
      `${existing.name} (@${existing.username})`,
    ),
  ]);

  return c.json({ ok: true });
});

adminRoutes.get('/audit', requireAuth, requireRole('admin'), async (c) => {
  const search = c.req.query('search')?.trim().slice(0, 150) || '';
  const kind = c.req.query('kind') || 'all';
  const conds: string[] = [];
  const params: string[] = [];
  if (kind === 'delete') {
    conds.push("instr(action, 'ลบ') > 0");
  } else if (kind === 'edit') {
    conds.push(
      "(instr(action, 'แก้ไข') > 0 OR instr(action, 'ปรับ') > 0 OR instr(action, 'ยกเลิก') > 0 OR instr(action, 'โอน') > 0 OR instr(action, 'สลับ') > 0 OR instr(action, 'ตั้งค่า') > 0 OR instr(action, 'เปลี่ยน') > 0 OR instr(action, 'ปิดใช้งาน') > 0 OR instr(action, 'เปิดใช้งาน') > 0 OR instr(action, 'ย้ายสถานะ') > 0 OR instr(action, 'ปิดเรื่อง') > 0)",
    );
  }
  if (search) {
    conds.push('(instr(lower(actor_name), lower(?)) > 0 OR instr(lower(action), lower(?)) > 0 OR instr(lower(detail), lower(?)) > 0)');
    params.push(search, search, search);
  }
  const where = conds.length > 0 ? `WHERE ${conds.join(' AND ')}` : '';
  const stmt = c.env.DB.prepare(`SELECT * FROM audit_logs ${where} ORDER BY at DESC, id DESC`);
  const rows = await (params.length > 0 ? stmt.bind(...params) : stmt).all<{
    id: string;
    at: number;
    actor_name: string;
    actor_role: Role;
    action: string;
    detail: string;
  }>();
  const logs = (rows.results || []).map((r) => ({
    id: r.id,
    at: r.at,
    actorName: r.actor_name,
    actorRole: r.actor_role,
    action: r.action,
    detail: r.detail,
  }));
  return c.json({ logs });
});

adminRoutes.get('/settings', requireAuth, requireRole('admin'), async (c) => {
  const settings = await getAdminAlertSettings(c.env.DB, c.env);
  return c.json({ settings });
});

adminRoutes.patch('/settings', requireAuth, requireRole('admin'), async (c) => {
  const actor = c.get('user');
  const body = await c.req.json().catch(() => null);
  const parsed = updateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'ข้อมูลการตั้งค่าไม่ถูกต้อง' }, 400);
  }

  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];
  const changes: string[] = [];

  if (parsed.data.staffCanSwitchWarehouse !== undefined) {
    const val = parsed.data.staffCanSwitchWarehouse ? 'true' : 'false';
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by)
         VALUES ('staff_can_switch_warehouse', ?, ?, ?)`,
      ).bind(val, now, actor.username),
    );
    changes.push(`staffCanSwitchWarehouse=${val}`);
  }
  if (parsed.data.requirePhotoOnShortReceive !== undefined) {
    const val = parsed.data.requirePhotoOnShortReceive ? 'true' : 'false';
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by)
         VALUES ('require_photo_on_short_receive', ?, ?, ?)`,
      ).bind(val, now, actor.username),
    );
    changes.push(`requirePhotoOnShortReceive=${val}`);
  }
  if (parsed.data.requirePhotoOnTransferDamage !== undefined) {
    const val = parsed.data.requirePhotoOnTransferDamage ? 'true' : 'false';
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by)
         VALUES ('require_photo_on_transfer_damage', ?, ?, ?)`,
      ).bind(val, now, actor.username),
    );
    changes.push(`requirePhotoOnTransferDamage=${val}`);
  }
  if (parsed.data.alertWebhookUrl !== undefined) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by)
         VALUES ('alert_webhook_url', ?, ?, ?)`,
      ).bind(parsed.data.alertWebhookUrl, now, actor.username),
    );
    changes.push(parsed.data.alertWebhookUrl ? 'alertWebhookUrl=configured' : 'alertWebhookUrl=cleared');
  }
  if (parsed.data.bucketLabels !== undefined) {
    const bl = parsed.data.bucketLabels;
    stmts.push(
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by) VALUES ('bucket_label_inUse', ?, ?, ?)`,
      ).bind(bl.inUse, now, actor.username),
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by) VALUES ('bucket_label_empty', ?, ?, ?)`,
      ).bind(bl.empty, now, actor.username),
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by) VALUES ('bucket_label_damaged', ?, ?, ?)`,
      ).bind(bl.damaged, now, actor.username),
      c.env.DB.prepare(
        `INSERT OR REPLACE INTO system_settings (key, value, updated_at, updated_by) VALUES ('bucket_label_destroy', ?, ?, ?)`,
      ).bind(bl.destroy, now, actor.username),
      c.env.DB.prepare(`UPDATE bucket_states SET label = ? WHERE key = 'inUse'`).bind(bl.inUse),
      c.env.DB.prepare(`UPDATE bucket_states SET label = ? WHERE key = 'empty'`).bind(bl.empty),
      c.env.DB.prepare(`UPDATE bucket_states SET label = ? WHERE key = 'damaged'`).bind(bl.damaged),
      c.env.DB.prepare(`UPDATE bucket_states SET label = ? WHERE key = 'destroy'`).bind(bl.destroy),
    );
    changes.push(`bucketLabels=${bl.inUse}/${bl.empty}/${bl.damaged}/${bl.destroy}`);
  }

  if (stmts.length > 0) {
    stmts.push(
      c.env.DB.prepare(
        `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
         VALUES (?, ?, ?, ?, ?, 'เปลี่ยนการตั้งค่าระบบ', ?)`,
      ).bind(
        `AU-${crypto.randomUUID().slice(0, 10)}`,
        now,
        actor.id,
        actor.name,
        actor.role,
        changes.join(', '),
      ),
    );
    await c.env.DB.batch(stmts);
    await invalidateSettingsCache(c.env.DB, c.env);
  }

  const settings = await getAdminAlertSettings(c.env.DB, c.env);
  return c.json({ settings });
});

adminRoutes.post('/alerts/test', requireAuth, requireRole('admin'), async (c) => {
  const actor = c.get('user');
  const res = await sendTestAlert(c.env.DB, c.env, actor.name);
  if (res.channels.length === 0 && res.errors.length === 0) {
    return c.json({ ok: false, error: 'ยังไม่ได้ตั้งค่า Webhook URL' }, 400);
  }
  return c.json({ ok: res.delivered, ...res }, res.delivered ? 200 : 502);
});

adminRoutes.get('/backups', requireAuth, requireRole('admin'), async (c) => {
  const [runs, settings, gdriveCntRow] = await Promise.all([
    c.env.DB.prepare('SELECT * FROM backup_runs ORDER BY started_at DESC').all<{
      id: string;
      started_at: number;
      finished_at: number | null;
      trigger_type: 'cron' | 'manual';
      status: 'running' | 'success' | 'failed';
      gdrive_folder_id: string | null;
      files_json: string | null;
      photos_synced: number;
      error_message: string | null;
    }>(),
    getAdminAlertSettings(c.env.DB, c.env),
    c.env.DB.prepare(
      "SELECT COUNT(*) AS cnt FROM photos WHERE storage_provider = 'gdrive' AND gdrive_file_id IS NOT NULL",
    ).first<{ cnt: number }>(),
  ]);

  const formatted = (runs.results || []).map((r) => {
    let files: { name: string; gdriveFileId?: string; bytes: number }[] = [];
    if (r.files_json) {
      try {
        const parsed = JSON.parse(r.files_json);
        if (Array.isArray(parsed)) files = parsed;
      } catch {
        files = [];
      }
    }
    return {
      id: r.id,
      startedAt: r.started_at,
      finishedAt: r.finished_at,
      triggerType: r.trigger_type,
      status: r.status,
      gdriveFolderId: r.gdrive_folder_id,
      files,
      photosSynced: r.photos_synced,
      errorMessage: r.error_message,
    };
  });
  return c.json({
    runs: formatted,
    settings,
    gdrivePhotosCount: Number(gdriveCntRow?.cnt ?? 0),
  });
});

adminRoutes.get('/backups/test', requireAuth, requireRole('admin'), async (c) => {
  const result = await testGasBridge(c.env);
  return c.json(result);
});

adminRoutes.post('/backups/migrate-r2', requireAuth, requireRole('admin'), async (c) => {
  const actor = c.get('user');
  const result = await syncGdrivePhotosToR2(c.env.DB, c.env, 30);
  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'ย้ายรูปเก่าขึ้น R2', ?)`,
  )
    .bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      Date.now(),
      actor.id,
      actor.name,
      actor.role,
      `ย้ายสำเร็จ ${result.synced} รูป · ไม่สำเร็จ ${result.failed} · คงเหลือ ${result.remaining}`,
    )
    .run();
  return c.json(result);
});

adminRoutes.post('/backups/run', requireAuth, requireRole('admin'), async (c) => {
  const actor = c.get('user');
  const result = await runBackup(c.env.DB, c.env, 'manual');
  await c.env.DB.prepare(
    `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
     VALUES (?, ?, ?, ?, ?, 'สำรองข้อมูล Google Drive', ?)`,
  )
    .bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      Date.now(),
      actor.id,
      actor.name,
      actor.role,
      `${result.status} (sync รูป ${result.photosSynced} ไฟล์${result.errorMessage ? ` – ${result.errorMessage}` : ''})`,
    )
    .run();
  return c.json(result, result.status === 'success' ? 200 : 502);
});
