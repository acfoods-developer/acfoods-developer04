import { Hono } from 'hono';
import type { AppEnv, HonoEnv } from './lib/types';
import { logJson } from './lib/crypto';
import { runBackup } from './lib/backup';
import { authRoutes } from './routes/auth';
import { photoRoutes } from './routes/photos';
import { warehouseRoutes } from './routes/warehouses';
import { basketTypeRoutes } from './routes/basket-types';
import { consumableRoutes } from './routes/consumables';
import { transferRoutes } from './routes/transfers';
import { damageRoutes } from './routes/damages';
import { reportRoutes } from './routes/reports';
import { adminRoutes } from './routes/admin';

export function createApp() {
  const app = new Hono<HonoEnv>();

  app.use('*', async (c, next) => {
    const t0 = performance.now();
    const reqUrl = new URL(c.req.url);
    const pathname = reqUrl.pathname;
    const method = c.req.method.toUpperCase();

    try {
      let blocked = false;
      if (pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        const origin = c.req.header('Origin');
        if (origin) {
          let originNormalized = '';
          try {
            originNormalized = new URL(origin).origin;
          } catch {
            c.res = c.json({ error: 'ไม่อนุญาตให้ส่งคำขอข้ามโดเมน' }, 403);
            blocked = true;
          }
          const isLocalhost =
            originNormalized.startsWith('http://localhost:') || originNormalized.startsWith('http://127.0.0.1:');
          if (!blocked && !isLocalhost && originNormalized !== reqUrl.origin) {
            c.res = c.json({ error: 'ไม่อนุญาตให้ส่งคำขอข้ามโดเมน' }, 403);
            blocked = true;
          }
        } else {
          const fetchSite = (c.req.header('Sec-Fetch-Site') || '').toLowerCase();
          if (fetchSite === 'cross-site' || fetchSite === 'same-site') {
            c.res = c.json({ error: 'ไม่อนุญาตให้ส่งคำขอข้ามโดเมน' }, 403);
            blocked = true;
          }
        }
      }
      if (!blocked) {
        await next();
      }
    } finally {
      const durMs = Math.max(0, performance.now() - t0).toFixed(2);
      const headers = new Headers(c.res.headers);
      headers.set('Server-Timing', `worker;dur=${durMs}`);
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('X-Frame-Options', 'SAMEORIGIN');
      headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      headers.set('Permissions-Policy', 'camera=(self), geolocation=(), microphone=()');
      headers.set(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' blob: data:; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'; form-action 'self'",
      );
      if (reqUrl.protocol === 'https:') {
        headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
      if (pathname.startsWith('/api/') && (!pathname.startsWith('/api/photos/') || c.res.status >= 400)) {
        headers.set('Cache-Control', 'no-store');
      }
      const body = c.res.status === 204 || c.res.status === 304 ? null : c.res.body;
      c.res = new Response(body, {
        status: c.res.status,
        statusText: c.res.statusText,
        headers,
      });
    }
  });

  app.onError((err, c) => {
    const msg = err instanceof Error ? err.message : String(err);
    logJson('error', 'unhandled worker error', {
      path: new URL(c.req.url).pathname,
      method: c.req.method,
      error: msg,
    });
    return c.json({ error: 'เกิดข้อผิดพลาดภายในระบบ กรุณาดำเนินการใหม่อีกครั้ง' }, 500);
  });

  app.get('/health', async (c) => {
    await c.env.DB.prepare('SELECT 1').first();
    return c.json({ ok: true, service: 'ac-basket-app', ts: Date.now() });
  });

  app.route('/api/auth', authRoutes);
  app.route('/api', photoRoutes);
  app.route('/api/warehouses', warehouseRoutes);
  app.route('/api/basket-types', basketTypeRoutes);
  app.route('/api/consumables', consumableRoutes);
  app.route('/api/transfers', transferRoutes);
  app.route('/api/damages', damageRoutes);
  app.route('/api', reportRoutes);
  app.route('/api', adminRoutes);

  app.all('/api/*', (c) => c.json({ error: 'ไม่พบ API ที่เรียกใช้' }, 404));

  app.all('*', async (c) => {
    if (c.env.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.text('Not found', 404);
  });

  return app;
}

const app = createApp();

export default {
  async fetch(request: Request, env: AppEnv, ctx: ExecutionContext) {
    return app.fetch(request, env, ctx);
  },
  async scheduled(controller: ScheduledController, env: AppEnv, ctx: ExecutionContext) {
    logJson('info', 'scheduled backup triggered', {
      cron: controller.cron,
      scheduledTime: controller.scheduledTime,
    });
    ctx.waitUntil(runBackup(env.DB, env, 'cron'));
  },
};
