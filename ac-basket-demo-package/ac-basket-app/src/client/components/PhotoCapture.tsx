import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { PhotoKind } from '@shared/types';
import { api } from '../lib/api';
import { compressImageFile } from '../lib/image';

export interface CapturedPhoto {
  localId: string;
  previewUrl: string;
  blob: Blob;
  uploadedId?: string;
}

const HIDDEN_FILE_INPUT_STYLE: CSSProperties = {
  position: 'fixed',
  top: -9999,
  left: -9999,
  width: 1,
  height: 1,
  opacity: 0,
  pointerEvents: 'none',
};

export function PhotoCapture({
  kind,
  photos,
  onChange,
  onBusyChange,
  onZoom,
  onToast,
  compact = false,
  required = false,
}: {
  kind: PhotoKind;
  photos: CapturedPhoto[];
  onChange: (next: CapturedPhoto[]) => void;
  onBusyChange?: (busy: boolean) => void;
  onZoom: (src: string) => void;
  onToast: (msg: string, err?: boolean) => void;
  compact?: boolean;
  required?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const ownedUrlsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const photosRef = useRef(photos);
  photosRef.current = photos;
  const removedIdsRef = useRef<Set<string>>(new Set());
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const galleryInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (photos.length === 0 && ownedUrlsRef.current.size > 0) {
      for (const url of ownedUrlsRef.current) URL.revokeObjectURL(url);
      ownedUrlsRef.current.clear();
    }
  }, [photos.length]);

  const busyCallbackRef = useRef(onBusyChange);
  busyCallbackRef.current = onBusyChange;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      busyCallbackRef.current?.(false);
      for (const url of ownedUrlsRef.current) URL.revokeObjectURL(url);
      ownedUrlsRef.current.clear();
    };
  }, []);

  const openPicker = (ref: React.RefObject<HTMLInputElement | null>) => {
    if (busy) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== ref.current) {
      document.activeElement.blur();
    }
    ref.current?.click();
  };

  const handleFiles = async (fileList: File[]) => {
    if (fileList.length === 0) return;
    setBusy(true);
    busyCallbackRef.current?.(true);
    try {
      for (const file of fileList) {
        const blob = await compressImageFile(file, 1280, 0.76);
        if (!mountedRef.current) return;
        const previewUrl = URL.createObjectURL(blob);
        ownedUrlsRef.current.add(previewUrl);
        let uploadedId: string | undefined;
        if (navigator.onLine) {
          try {
            const up = await api.uploadPhoto(blob, kind);
            uploadedId = up.id;
          } catch {
            // Keep local blob so offline queue can retry
          }
        }
        if (!mountedRef.current) {
          URL.revokeObjectURL(previewUrl);
          ownedUrlsRef.current.delete(previewUrl);
          return;
        }
        const entry: CapturedPhoto = {
          localId: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          previewUrl,
          blob,
          uploadedId,
        };
        const nextList = [...photosRef.current.filter((p) => !removedIdsRef.current.has(p.localId)), entry];
        photosRef.current = nextList;
        onChange(nextList);
      }
    } catch (e) {
      if (mountedRef.current) {
        onToast(e instanceof Error ? e.message : 'ไม่สามารถอ่านรูปได้', true);
      }
    } finally {
      if (mountedRef.current) setBusy(false);
      busyCallbackRef.current?.(false);
    }
  };

  const onInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (picked.length > 0) void handleFiles(picked);
  };

  const remove = (localId: string) => {
    removedIdsRef.current.add(localId);
    const current = photosRef.current;
    const target = current.find((p) => p.localId === localId);
    if (target && ownedUrlsRef.current.has(target.previewUrl)) {
      URL.revokeObjectURL(target.previewUrl);
      ownedUrlsRef.current.delete(target.previewUrl);
    }
    const nextList = current.filter((p) => p.localId !== localId);
    photosRef.current = nextList;
    onChange(nextList);
  };

  if (compact) {
    return (
      <>
        <input
          ref={cameraInputRef}
          type="file"
          accept="image/*"
          capture="environment"
          tabIndex={-1}
          aria-hidden="true"
          style={HIDDEN_FILE_INPUT_STYLE}
          disabled={busy}
          onChange={onInputChange}
        />
        <button
          type="button"
          className={`cam-inline-btn${required && photos.length === 0 ? ' req' : ''}`}
          disabled={busy}
          onClick={() => openPicker(cameraInputRef)}
        >
          {busy ? '⏳' : `📷 ${photos.length > 0 ? `${photos.length} รูป` : required ? 'รูป*' : 'ถ่ายรูป'}`}
        </button>
        {photos.length > 0 && (
          <div className="photos compact-photos" style={{ flexBasis: '100%', marginTop: 4 }}>
            {photos.map((p) => (
              <div key={p.localId} style={{ position: 'relative' }}>
                <img src={p.previewUrl} alt="รูปหลักฐาน" onClick={() => onZoom(p.previewUrl)} />
                <button
                  type="button"
                  onClick={() => remove(p.localId)}
                  aria-label="ลบรูป"
                  style={{
                    position: 'absolute',
                    top: -5,
                    right: -5,
                    width: 20,
                    height: 20,
                    borderRadius: '50%',
                    border: 0,
                    background: '#dc2626',
                    color: '#fff',
                    fontWeight: 800,
                    cursor: 'pointer',
                    fontSize: 11,
                  }}
                >
                  ✕
                </button>
              </div>
            ))}
          </div>
        )}
      </>
    );
  }

  return (
    <div>
      {photos.length > 0 && (
        <div className="photos">
          {photos.map((p) => (
            <div key={p.localId} style={{ position: 'relative' }}>
              <img src={p.previewUrl} alt="รูปหลักฐาน" onClick={() => onZoom(p.previewUrl)} />
              <button
                type="button"
                onClick={() => remove(p.localId)}
                aria-label="ลบรูป"
                style={{
                  position: 'absolute',
                  top: -6,
                  right: -6,
                  width: 24,
                  height: 24,
                  borderRadius: '50%',
                  border: 0,
                  background: '#dc2626',
                  color: '#fff',
                  fontWeight: 800,
                  cursor: 'pointer',
                  fontSize: 13,
                }}
              >
                ✕
              </button>
            </div>
          ))}
        </div>
      )}
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        tabIndex={-1}
        aria-hidden="true"
        style={HIDDEN_FILE_INPUT_STYLE}
        disabled={busy}
        onChange={onInputChange}
      />
      <input
        ref={galleryInputRef}
        type="file"
        accept="image/*"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        style={HIDDEN_FILE_INPUT_STYLE}
        disabled={busy}
        onChange={onInputChange}
      />
      <button
        type="button"
        className="dashed-cam-btn"
        disabled={busy}
        onClick={() => openPicker(cameraInputRef)}
      >
        {busy
          ? '⏳ กำลังย่อและอัปโหลดรูป...'
          : photos.length > 0
            ? '📷 ถ่ายรูปเพิ่ม'
            : '📷 แตะเพื่อถ่ายรูปทันที'}
      </button>
      <div style={{ textAlign: 'center', marginTop: 8 }}>
        <button
          type="button"
          disabled={busy}
          onClick={() => openPicker(galleryInputRef)}
          style={{
            background: 'transparent',
            border: '1px solid #cbd5e1',
            borderRadius: 99,
            padding: '5px 14px',
            fontSize: 13.5,
            fontWeight: 700,
            color: '#475569',
            cursor: 'pointer',
          }}
        >
          🖼️ หรือเลือกจากคลังภาพในเครื่อง
        </button>
      </div>
    </div>
  );
}
