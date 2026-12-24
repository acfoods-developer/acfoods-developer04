import type { TransferDto } from '../../shared/types';
import { isSafeWebhookUrl } from '../../shared/validation';
import { logJson } from './crypto';
import type { AppEnv } from './types';

async function readAlertConfig(db: D1Database): Promise<{ alertWebhookUrl: string }> {
  const row = await db
    .prepare("SELECT value FROM system_settings WHERE key = 'alert_webhook_url'")
    .first<{ value: string }>();
  return {
    alertWebhookUrl: (row?.value || '').trim(),
  };
}

async function deliverMessage(
  db: D1Database,
  _env: AppEnv,
  payload: {
    event: 'deliver' | 'diff' | 'test' | 'system';
    title: string;
    message: string;
    transfer?: TransferDto;
  },
): Promise<{ delivered: boolean; channels: string[]; errors: string[] }> {
  const cfg = await readAlertConfig(db);
  const channels: string[] = [];
  const errors: string[] = [];

  if (!cfg.alertWebhookUrl) {
    return { delivered: false, channels: [], errors: [] };
  }

  if (!isSafeWebhookUrl(cfg.alertWebhookUrl)) {
    return { delivered: false, channels: [], errors: ['Webhook URL ไม่ปลอดภัยหรือไม่ถูกต้อง'] };
  }

  let res: Response | null = null;
  try {
    res = await fetch(cfg.alertWebhookUrl, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        source: 'ac-basket-app',
        event: payload.event,
        title: payload.title,
        message: payload.message,
        transfer: payload.transfer
          ? {
              id: payload.transfer.id,
              from: payload.transfer.fromWarehouseName,
              to: payload.transfer.toWarehouseName,
              driverName: payload.transfer.driverName,
              pickQty: payload.transfer.pickQty,
              delivQty: payload.transfer.delivQty,
              recvQty: payload.transfer.recvQty,
              recvNote: payload.transfer.recvNote,
            }
          : undefined,
        sentAt: new Date().toISOString(),
      }),
    });
    if (!res.ok) {
      errors.push(`Webhook HTTP ${res.status}`);
    } else {
      channels.push('webhook');
    }
  } catch (err) {
    errors.push(`Webhook: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    await res?.body?.cancel().catch(() => {});
  }

  if (errors.length > 0) {
    logJson('warn', 'alert dispatch partial failure', { event: payload.event, channels, errors });
  }
  return { delivered: channels.length > 0, channels, errors };
}

export async function dispatchTransferAlert(
  db: D1Database,
  env: AppEnv,
  event: 'deliver' | 'diff',
  transfer: TransferDto,
): Promise<void> {
  const typeTag = transfer.basketTypeName ? ` (${transfer.basketTypeName})` : '';
  if (event === 'deliver') {
    await deliverMessage(db, env, {
      event,
      title: `📥 แจ้งส่งมอบวัสดุ ${transfer.id}`,
      message: `จาก ${transfer.fromWarehouseName} ไปยัง ${transfer.toWarehouseName || '-'} · ส่งมอบ ${transfer.delivQty ?? transfer.pickQty} หน่วย${typeTag} · พนักงานขนส่ง: ${transfer.driverName}`,
      transfer,
    });
    return;
  }

  const lost = transfer.pickQty - (transfer.recvQty ?? 0);
  await deliverMessage(db, env, {
    event,
    title: `⚠️ พบวัสดุหาย ${transfer.id} (ขาด ${lost} หน่วย${transfer.basketTypeName ? ` · ${transfer.basketTypeName}` : ''})`,
    message: `จาก ${transfer.fromWarehouseName} ไปยัง ${transfer.toWarehouseName || '-'} · เบิก ${transfer.pickQty} หน่วย${typeTag} / รับจริง ${transfer.recvQty ?? 0} หน่วย · พนักงานขนส่ง: ${transfer.driverName}${transfer.recvNote ? `\nหมายเหตุ: ${transfer.recvNote}` : ''}`,
    transfer,
  });
}

export async function sendTestAlert(
  db: D1Database,
  env: AppEnv,
  actorName: string,
): Promise<{ delivered: boolean; channels: string[]; errors: string[] }> {
  return deliverMessage(db, env, {
    event: 'test',
    title: '🔔 ทดสอบแจ้งเตือนระบบจัดการวัสดุหมุนเวียน A&C',
    message: `เชื่อมต่อการแจ้งเตือนอัตโนมัติสำเร็จ (ทดสอบโดย ${actorName})`,
  });
}

export async function dispatchSystemAlert(
  db: D1Database,
  env: AppEnv,
  title: string,
  message: string,
): Promise<void> {
  await deliverMessage(db, env, {
    event: 'system',
    title,
    message,
  });
}
