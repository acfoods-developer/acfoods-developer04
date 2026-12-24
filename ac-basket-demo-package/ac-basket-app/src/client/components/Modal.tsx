import React, { useEffect, useId, useRef } from 'react';

const dialogStack: symbol[] = [];

function useEscapeDialog(active: boolean, onClose: () => void) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!active) return;
    const token = Symbol('dialog');
    dialogStack.push(token);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dialogStack[dialogStack.length - 1] === token) {
        e.preventDefault();
        e.stopPropagation();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      const idx = dialogStack.lastIndexOf(token);
      if (idx >= 0) dialogStack.splice(idx, 1);
    };
  }, [active]);
}

export function Modal({
  title,
  color = 'linear-gradient(135deg, #1d4ed8, #1e3a8a)',
  maxWidth = '580px',
  headerArt,
  closeOnBackdrop = true,
  onClose,
  children,
}: {
  title: React.ReactNode;
  color?: string;
  maxWidth?: string;
  headerArt?: React.ReactNode;
  closeOnBackdrop?: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const titleId = useId();
  useEscapeDialog(true, onClose);
  const bg = color.includes('gradient') ? color : `linear-gradient(135deg, ${color}, #0f172a)`;

  return (
    <div
      className="lb modal-overlay"
      onClick={(e) => {
        if (closeOnBackdrop && e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="modal-box"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{
          background: '#f8fbff',
          borderRadius: 24,
          overflow: 'hidden',
          width: '100%',
          maxWidth,
          margin: 'auto',
          boxShadow: '0 24px 48px rgba(15, 23, 42, 0.35)',
          border: '1px solid rgba(255,255,255,0.6)',
        }}
      >
        <div
          className="modal-header-bar"
          style={{
            background: bg,
            color: '#fff',
            padding: '14px 20px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 10,
            position: 'relative',
            overflow: 'hidden',
          }}
        >
          <div id={titleId} className="modal-title-text">
            {title}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, zIndex: 1, flexShrink: 0 }}>
            {headerArt && <div className="modal-header-art">{headerArt}</div>}
            <button
              type="button"
              onClick={onClose}
              aria-label="ปิด"
              style={{
                width: 36,
                height: 36,
                flexShrink: 0,
                borderRadius: '50%',
                background: 'rgba(255,255,255,0.18)',
                border: '1px solid rgba(255,255,255,0.35)',
                color: '#fff',
                fontSize: 20,
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              ✕
            </button>
          </div>
        </div>
        <div className="modal-body-content" style={{ padding: '16px 18px' }}>
          {children}
        </div>
      </div>
    </div>
  );
}

export function PhotoLightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  useEscapeDialog(Boolean(src), onClose);
  if (!src) return null;
  return (
    <div
      className="lb photo-lightbox"
      role="dialog"
      aria-modal="true"
      aria-label="รูปขยาย"
      onClick={onClose}
    >
      <button
        type="button"
        className="photo-lightbox-close"
        aria-label="ปิดรูปขยาย"
        onClick={(e) => {
          e.stopPropagation();
          onClose();
        }}
      >
        ✕
      </button>
      <img
        className="zoom-img"
        src={src}
        alt="รูปขยาย"
        onClick={(e) => e.stopPropagation()}
      />
    </div>
  );
}
