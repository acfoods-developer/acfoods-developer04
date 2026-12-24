import { useEffect, useState } from 'react';
import type { AppNotificationItem } from '../lib/notifications';
import { formatThaiTime } from '../lib/export';
import { Modal } from './Modal';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function usePwaInstall() {
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIos, setIsIos] = useState(false);

  useEffect(() => {
    const standalone =
      window.matchMedia?.('(display-mode: standalone)').matches ||
      Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
    setIsStandalone(standalone);
    setIsIos(/iphone|ipad|ipod/i.test(navigator.userAgent) && !(window as unknown as { MSStream?: unknown }).MSStream);

    const onPrompt = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setIsStandalone(true);
      setInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onPrompt);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const triggerInstall = async (): Promise<'accepted' | 'dismissed' | 'unavailable'> => {
    if (!installPrompt) return 'unavailable';
    await installPrompt.prompt();
    const res = await installPrompt.userChoice;
    if (res.outcome === 'accepted') setInstallPrompt(null);
    return res.outcome;
  };

  return { canPromptInstall: Boolean(installPrompt), isStandalone, isIos, triggerInstall };
}

export function NotificationCenterModal({
  notifications,
  isStandalone,
  canPromptInstall,
  isIos,
  onInstallClick,
  onSelectNotification,
  onClose,
  onToast,
}: {
  notifications: AppNotificationItem[];
  isStandalone: boolean;
  canPromptInstall: boolean;
  isIos: boolean;
  onInstallClick: () => Promise<void>;
  onSelectNotification: (item: AppNotificationItem) => void;
  onClose: () => void;
  onToast: (msg: string, err?: boolean) => void;
}) {
  const [perm, setPerm] = useState<NotificationPermission>(
    typeof Notification !== 'undefined' ? Notification.permission : 'denied',
  );

  const requestPerm = async () => {
    if (typeof Notification === 'undefined') {
      onToast('เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือนอุปกรณ์', true);
      return;
    }
    const res = await Notification.requestPermission();
    setPerm(res);
    if (res === 'granted') {
      onToast('เปิดการแจ้งเตือนบนอุปกรณ์เรียบร้อยแล้ว');
    } else if (res === 'denied') {
      onToast('เบราว์เซอร์บล็อกการแจ้งเตือน กรุณาอนุญาตในการตั้งค่าเว็บไซต์', true);
    }
  };

  return (
    <Modal
      title={`🔔 แจ้งเตือน (${notifications.length})`}
      color="linear-gradient(135deg, #1d4ed8, #1e3a8a)"
      onClose={onClose}
    >
      <div className="row sp" style={{ marginBottom: 12 }}>
        {typeof Notification !== 'undefined' && perm !== 'granted' && (
          <button type="button" className="btn sm sec" onClick={() => void requestPerm()}>
            🔔 เปิดแจ้งเตือนบนเครื่อง
          </button>
        )}
        {typeof Notification !== 'undefined' && perm === 'granted' && (
          <span className="st s-received">✓ เปิดแจ้งเตือนบนเครื่องแล้ว</span>
        )}
        {!isStandalone && canPromptInstall && (
          <button type="button" className="btn sm green" onClick={() => void onInstallClick()}>
            📲 ติดตั้งแอป (PWA)
          </button>
        )}
      </div>

      {!isStandalone && isIos && !canPromptInstall && (
        <div
          className="card"
          style={{
            boxShadow: 'none',
            background: '#eff6ff',
            borderColor: '#93c5fd',
            padding: '10px 14px',
            fontSize: 14,
          }}
        >
          📲 <b>ติดตั้งบน iPhone/iPad:</b> แตะปุ่ม <b>แชร์ (Share)</b> ด้านล่างของ Safari แล้วเลือก{' '}
          <b>“เพิ่มไปยังหน้าจอโฮม” (Add to Home Screen)</b>
        </div>
      )}

      {notifications.length === 0 ? (
        <div className="card" style={{ boxShadow: 'none', textAlign: 'center', padding: 26 }}>
          <div style={{ fontSize: 36 }}>🔕</div>
          <div style={{ fontWeight: 800, marginTop: 6 }}>ไม่มีแจ้งเตือนค้างในขณะนี้</div>
          <div className="muted">ระบบอัปเดตอัตโนมัติทุก 25 วินาที</div>
        </div>
      ) : (
        <div className="grid" style={{ gap: 10 }}>
          {notifications.map((item) => (
            <button
              type="button"
              key={item.id}
              onClick={() => onSelectNotification(item)}
              className="notif-item"
              style={{
                borderLeft: `6px solid ${item.level === 'urgent' ? '#dc2626' : '#7c3aed'}`,
              }}
            >
              <div className="notif-icon">{item.icon}</div>
              <div style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                <div style={{ fontWeight: 800, color: '#0f172a', fontSize: 16 }}>{item.title}</div>
                <div className="muted" style={{ fontSize: 13 }}>{item.body}</div>
                <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>{formatThaiTime(item.time)}</div>
              </div>
              <span style={{ fontWeight: 800, color: '#64748b', fontSize: 20 }}>›</span>
            </button>
          ))}
        </div>
      )}
    </Modal>
  );
}
