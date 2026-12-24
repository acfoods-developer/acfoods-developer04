import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { changePasswordSchema, loginSchema, updateOwnProfileSchema } from '../../shared/validation';
import type { Role, UserPublic } from '../../shared/types';
import type { HonoEnv } from '../lib/types';
import { hashPassword, logJson, randomHex, sha256Hex, signToken, verifyPassword } from '../lib/crypto';
import {
  getSessionSecret,
  getSystemSettings,
  requireAuth,
  scopeSettingsForUser,
  SESSION_COOKIE_NAME,
  SESSION_TTL_MS,
} from '../lib/auth';

export const authRoutes = new Hono<HonoEnv>();

const DUMMY_HASH =
  'pbkdf2_sha256$50000$000102030405060708090a0b0c0d0e0f$000102030405060708090a0b0c0d0e0f000102030405060708090a0b0c0d0e0f';
const MAX_LOGIN_FAILS = 8;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;

async function recordLoginFailure(db: D1Database, key: string, now: number): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO login_attempts (key, fail_count, window_start, locked_until)
         VALUES (?, 1, ?, 0)
         ON CONFLICT(key) DO UPDATE SET
           fail_count = CASE
             WHEN ? - login_attempts.window_start < ? THEN login_attempts.fail_count + 1
             ELSE 1
           END,
           window_start = CASE
             WHEN ? - login_attempts.window_start < ? THEN login_attempts.window_start
             ELSE ?
           END,
           locked_until = CASE
             WHEN (CASE WHEN ? - login_attempts.window_start < ? THEN login_attempts.fail_count + 1 ELSE 1 END) >= ?
             THEN ?
             ELSE 0
           END`,
      )
      .bind(
        key,
        now,
        now,
        LOGIN_WINDOW_MS,
        now,
        LOGIN_WINDOW_MS,
        now,
        now,
        LOGIN_WINDOW_MS,
        MAX_LOGIN_FAILS,
        now + LOGIN_LOCK_MS,
      )
      .run();
  } catch {
    // Non-fatal rate-limit write
  }
}

authRoutes.post('/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' }, 400);
  }
  const { username, password } = parsed.data;
  const ip = (c.req.header('CF-Connecting-IP') || c.req.header('X-Forwarded-For') || 'local')
    .split(',')[0]
    .trim();
  const rlKey = `${username}:${ip}`;
  const now = Date.now();

  try {
    if (c.env.KV) {
      const kvLocked = await c.env.KV.get(`login:lock:${rlKey}`, 'text');
      if (kvLocked) {
        const lockedUntil = Number(kvLocked);
        if (lockedUntil > now) {
          const waitMin = Math.max(1, Math.ceil((lockedUntil - now) / 60000));
          logJson('warn', 'login locked (KV)', { username, ip, waitMin });
          return c.json({ error: `กรอกรหัสผิดเกินกำหนด กรุณารอ ${waitMin} นาทีแล้วดำเนินการใหม่อีกครั้ง` }, 429);
        }
      }
    }

    const attempt = await c.env.DB.prepare('SELECT locked_until FROM login_attempts WHERE key = ?')
      .bind(rlKey)
      .first<{ locked_until: number }>();
    if (attempt && attempt.locked_until > now) {
      const waitMin = Math.max(1, Math.ceil((attempt.locked_until - now) / 60000));
      logJson('warn', 'login locked', { username, ip, waitMin });
      if (c.env.KV) {
        const ttlSec = Math.ceil((attempt.locked_until - now) / 1000) + 60;
        c.env.KV.put(`login:lock:${rlKey}`, String(attempt.locked_until), {
          expirationTtl: ttlSec,
        }).catch(() => {});
      }
      return c.json({ error: `กรอกรหัสผิดเกินกำหนด กรุณารอ ${waitMin} นาทีแล้วดำเนินการใหม่อีกครั้ง` }, 429);
    }
  } catch {
    // Graceful if migration not yet run
  }

  const row = await c.env.DB.prepare(
    `SELECT id, name, username, password_hash, role, warehouse_id, last_warehouse_id, is_active
     FROM users
     WHERE username = ?`,
  )
    .bind(username)
    .first<{
      id: string;
      name: string;
      username: string;
      password_hash: string;
      role: Role;
      warehouse_id: string | null;
      last_warehouse_id: string | null;
      is_active: number;
    }>();

  if (!row || row.is_active !== 1) {
    await verifyPassword(password, DUMMY_HASH);
    await recordLoginFailure(c.env.DB, rlKey, now);
    logJson('warn', 'login failed', { username, reason: row ? 'inactive' : 'not_found' });
    return c.json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }, 401);
  }

  const valid = await verifyPassword(password, row.password_hash);
  if (!valid) {
    await recordLoginFailure(c.env.DB, rlKey, now);
    logJson('warn', 'login failed', { username, reason: 'bad_password' });
    return c.json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }, 401);
  }

  try {
    await c.env.DB.prepare('DELETE FROM login_attempts WHERE key = ? OR window_start < ?')
      .bind(rlKey, now - LOGIN_WINDOW_MS * 2)
      .run();
    if (c.env.KV) {
      await c.env.KV.delete(`login:lock:${rlKey}`).catch(() => {});
    }
  } catch {
    // ignore
  }

  const rawToken = randomHex(32);
  const tokenHash = await sha256Hex(rawToken);
  const expiresAt = now + SESSION_TTL_MS;
  const ua = (c.req.header('User-Agent') || '').slice(0, 200);

  await c.env.DB.batch([
    c.env.DB.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    c.env.DB.prepare(
      'INSERT INTO sessions (token_hash, user_id, expires_at, created_at, user_agent) VALUES (?, ?, ?, ?, ?)',
    ).bind(tokenHash, row.id, expiresAt, now, ua),
  ]);

  const secret = await getSessionSecret(c.env.DB, c.env);
  const signed = await signToken(rawToken, secret);
  const isHttps = new URL(c.req.url).protocol === 'https:';

  setCookie(c, SESSION_COOKIE_NAME, signed, {
    httpOnly: true,
    secure: isHttps,
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });

  const user: UserPublic = {
    id: row.id,
    name: row.name,
    username: row.username,
    role: row.role,
    warehouseId: row.warehouse_id,
    lastWarehouseId: row.last_warehouse_id,
    isActive: true,
  };
  const settings = scopeSettingsForUser(await getSystemSettings(c.env.DB, c.env), user.role);
  logJson('info', 'login success', { userId: user.id, role: user.role });
  return c.json({ user, settings });
});

authRoutes.post('/logout', requireAuth, async (c) => {
  const tokenHash = c.get('sessionTokenHash');
  await c.env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
  return c.json({ ok: true });
});

authRoutes.get('/me', requireAuth, async (c) => {
  const user = c.get('user');
  const settings = scopeSettingsForUser(await getSystemSettings(c.env.DB, c.env), user.role);
  return c.json({ user, settings });
});

authRoutes.patch('/me/warehouse', requireAuth, async (c) => {
  const user = c.get('user');
  if (user.role !== 'staff' && user.role !== 'admin') {
    return c.json({ error: 'เฉพาะพนักงานคลังเท่านั้น' }, 403);
  }
  const settings = await getSystemSettings(c.env.DB, c.env);
  if (user.role === 'staff' && !settings.staffCanSwitchWarehouse) {
    return c.json({ error: 'ผู้ดูแลระบบล็อกให้ดูได้เฉพาะคลังประจำตัว' }, 403);
  }
  const body = await c.req.json().catch(() => null);
  const parsed = z.object({ warehouseId: z.string().trim().min(1).max(64) }).safeParse(body);
  if (!parsed.success) return c.json({ error: 'ข้อมูลคลังไม่ถูกต้อง' }, 400);

  const wh = await c.env.DB.prepare('SELECT id FROM warehouses WHERE id = ? AND is_active = 1')
    .bind(parsed.data.warehouseId)
    .first<{ id: string }>();
  if (!wh) return c.json({ error: 'ไม่พบคลังสินค้านี้' }, 404);

  const whRes = await c.env.DB.prepare(
    `UPDATE users SET last_warehouse_id = ?, updated_at = ?
     WHERE id = ? AND is_active = 1 AND EXISTS (SELECT 1 FROM warehouses WHERE id = ? AND is_active = 1)`,
  )
    .bind(wh.id, Date.now(), user.id, wh.id)
    .run();
  if ((whRes.meta?.changes ?? 0) !== 1) {
    return c.json({ error: 'ไม่พบคลังสินค้านี้หรือคลังถูกปิดใช้งานแล้ว' }, 404);
  }
  return c.json({ ok: true, lastWarehouseId: wh.id });
});

authRoutes.patch('/me/profile', requireAuth, async (c) => {
  const user = c.get('user');
  const tokenHash = c.get('sessionTokenHash');
  const body = await c.req.json().catch(() => null);
  const parsed = updateOwnProfileSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'ข้อมูลโปรไฟล์ไม่ถูกต้อง' }, 400);
  }

  const row = await c.env.DB.prepare(
    'SELECT id, name, username, password_hash, role, warehouse_id, last_warehouse_id, is_active FROM users WHERE id = ? AND is_active = 1',
  )
    .bind(user.id)
    .first<{
      id: string;
      name: string;
      username: string;
      password_hash: string;
      role: Role;
      warehouse_id: string | null;
      last_warehouse_id: string | null;
      is_active: number;
    }>();
  if (!row) {
    return c.json({ error: 'ไม่พบบัญชีผู้ใช้' }, 404);
  }

  if (parsed.data.username !== row.username) {
    return c.json(
      { error: 'ไม่อนุญาตให้เปลี่ยนชื่อผู้ใช้ (Username) ด้วยตนเอง กรุณาติดต่อ Admin' },
      403,
    );
  }

  if (user.role !== 'admin' && parsed.data.name !== row.name) {
    return c.json({ error: 'ไม่อนุญาตให้เปลี่ยนชื่อผู้ใช้งานด้วยตนเอง กรุณาติดต่อ Admin' }, 403);
  }

  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];
  let changedPw = false;

  if (parsed.data.newPassword) {
    if (!parsed.data.currentPassword) {
      return c.json({ error: 'กรุณากรอกรหัส PIN ปัจจุบันเพื่อเปลี่ยนรหัสใหม่' }, 400);
    }
    const valid = await verifyPassword(parsed.data.currentPassword, row.password_hash);
    if (!valid) {
      return c.json({ error: 'รหัสผ่าน/PIN ปัจจุบันไม่ถูกต้อง' }, 400);
    }
    const newHash = await hashPassword(parsed.data.newPassword);
    changedPw = true;
    stmts.push(
      c.env.DB.prepare('UPDATE users SET name = ?, username = ?, password_hash = ?, updated_at = ? WHERE id = ?').bind(
        parsed.data.name,
        parsed.data.username,
        newHash,
        now,
        user.id,
      ),
      c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, tokenHash),
    );
  } else {
    stmts.push(
      c.env.DB.prepare('UPDATE users SET name = ?, username = ?, updated_at = ? WHERE id = ?').bind(
        parsed.data.name,
        parsed.data.username,
        now,
        user.id,
      ),
    );
  }

  stmts.push(
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, 'แก้ไขข้อมูลส่วนตัว', ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      parsed.data.name,
      user.role,
      `${row.name} (@${row.username}) → ${parsed.data.name} (@${parsed.data.username})${changedPw ? ' (พร้อมเปลี่ยนรหัส PIN)' : ''}`,
    ),
  );

  await c.env.DB.batch(stmts);
  const updatedUser: UserPublic = {
    id: row.id,
    name: parsed.data.name,
    username: parsed.data.username,
    role: row.role,
    warehouseId: row.warehouse_id,
    lastWarehouseId: row.last_warehouse_id,
    isActive: true,
  };
  return c.json({ ok: true, user: updatedUser });
});

authRoutes.post('/change-password', requireAuth, async (c) => {
  const user = c.get('user');
  const tokenHash = c.get('sessionTokenHash');
  const body = await c.req.json().catch(() => null);
  const parsed = changePasswordSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message || 'กรุณากรอกข้อมูลรหัสผ่านให้ครบถ้วน' }, 400);
  }
  const row = await c.env.DB.prepare('SELECT password_hash FROM users WHERE id = ? AND is_active = 1')
    .bind(user.id)
    .first<{ password_hash: string }>();
  if (!row) {
    return c.json({ error: 'ไม่พบบัญชีผู้ใช้' }, 404);
  }
  const valid = await verifyPassword(parsed.data.currentPassword, row.password_hash);
  if (!valid) {
    return c.json({ error: 'รหัสผ่าน/PIN ปัจจุบันไม่ถูกต้อง' }, 400);
  }
  const newHash = await hashPassword(parsed.data.newPassword);
  const now = Date.now();
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?').bind(newHash, now, user.id),
    c.env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, tokenHash),
    c.env.DB.prepare(
      `INSERT INTO audit_logs (id, at, actor_id, actor_name, actor_role, action, detail)
       VALUES (?, ?, ?, ?, ?, 'เปลี่ยนรหัส PIN', ?)`,
    ).bind(
      `AU-${crypto.randomUUID().slice(0, 10)}`,
      now,
      user.id,
      user.name,
      user.role,
      `${user.name} (@${user.username}) เปลี่ยนรหัส PIN ด้วยตนเอง`,
    ),
  ]);
  logJson('info', 'password changed by user', { userId: user.id });
  return c.json({ ok: true });
});
