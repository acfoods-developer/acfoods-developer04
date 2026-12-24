export interface WarehouseCardTheme {
  gradient: string;
  shadow: string;
  crates: 'blue' | 'green' | 'purple' | 'orange' | 'pink' | 'lime';
  barInUse: string;
  barEmpty: string;
  barEmptyInk: string;
}

/** Resolve gradient, crate illustration variant, and progress bar colors from any #RRGGBB warehouse hex. */
export function resolveWarehouseTheme(colorHex: string): WarehouseCardTheme {
  const hex = (colorHex || '').toLowerCase();
  if (hex === '#0d9488' || hex === '#059669' || hex === '#10b981' || hex === '#16a34a') {
    return {
      gradient: 'linear-gradient(135deg, #10b981 0%, #059669 55%, #047857 100%)',
      shadow: '0 14px 28px rgba(5, 150, 105, 0.28)',
      crates: 'green',
      barInUse: 'linear-gradient(90deg, #16a34a, #22c55e)',
      barEmpty: '#bbf7d0',
      barEmptyInk: '#065f46',
    };
  }
  if (hex === '#9333ea' || hex === '#7c3aed') {
    return {
      gradient: 'linear-gradient(135deg, #9333ea 0%, #7e22ce 55%, #581c87 100%)',
      shadow: '0 14px 28px rgba(126, 34, 206, 0.28)',
      crates: 'purple',
      barInUse: 'linear-gradient(90deg, #9333ea, #a855f7)',
      barEmpty: '#e9d5ff',
      barEmptyInk: '#4c1d95',
    };
  }
  if (hex === '#ea580c' || hex === '#f97316') {
    return {
      gradient: 'linear-gradient(135deg, #f97316 0%, #ea580c 55%, #c2410c 100%)',
      shadow: '0 14px 28px rgba(234, 88, 12, 0.28)',
      crates: 'orange',
      barInUse: 'linear-gradient(90deg, #ea580c, #fb923c)',
      barEmpty: '#fed7aa',
      barEmptyInk: '#7c2d12',
    };
  }
  if (hex === '#db2777' || hex === '#ec4899') {
    return {
      gradient: 'linear-gradient(135deg, #ec4899 0%, #db2777 55%, #9d174d 100%)',
      shadow: '0 14px 28px rgba(219, 39, 119, 0.28)',
      crates: 'pink',
      barInUse: 'linear-gradient(90deg, #db2777, #f472b6)',
      barEmpty: '#fbcfe8',
      barEmptyInk: '#831843',
    };
  }
  if (hex === '#65a30d' || hex === '#84cc16') {
    return {
      gradient: 'linear-gradient(135deg, #65a30d 0%, #4d7c0f 55%, #365314 100%)',
      shadow: '0 14px 28px rgba(101, 163, 13, 0.28)',
      crates: 'lime',
      barInUse: 'linear-gradient(90deg, #65a30d, #84cc16)',
      barEmpty: '#d9f99d',
      barEmptyInk: '#365314',
    };
  }
  if (hex && hex !== '#1d4ed8') {
    return {
      gradient: `linear-gradient(135deg, color-mix(in srgb, ${colorHex} 86%, #ffffff) 0%, ${colorHex} 58%, color-mix(in srgb, ${colorHex} 78%, #0f172a) 100%)`,
      shadow: `0 14px 28px color-mix(in srgb, ${colorHex} 32%, transparent)`,
      crates: 'blue',
      barInUse: `linear-gradient(90deg, ${colorHex}, color-mix(in srgb, ${colorHex} 75%, #ffffff))`,
      barEmpty: `color-mix(in srgb, ${colorHex} 24%, #ffffff)`,
      barEmptyInk: '#0f172a',
    };
  }
  return {
    gradient: 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 52%, #1e40af 100%)',
    shadow: '0 14px 28px rgba(29, 78, 216, 0.3)',
    crates: 'blue',
    barInUse: 'linear-gradient(90deg, #2563eb, #3b82f6)',
    barEmpty: '#bfdbfe',
    barEmptyInk: '#1e3a8a',
  };
}

/**
 * Strip non-digits and leading zeros from typed integer strings.
 * When min === 0, a single "0" is preserved, while "05" or "00" collapses cleanly.
 * When min >= 1, leading zeros are stripped completely so typing "0" first stays empty.
 */
export function sanitizeIntDraft(raw: string, min = 0): string {
  const digits = raw.replace(/\D+/g, '');
  if (!digits) return '';
  const stripped = digits.replace(/^0+/, '');
  if (!stripped) {
    return min === 0 ? '0' : '';
  }
  return stripped;
}

export function blockNonDigitKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault: () => void }): void {
  if (e.ctrlKey || e.metaKey) return;
  if (e.key === 'e' || e.key === 'E' || e.key === '+' || e.key === '-' || e.key === '.') {
    e.preventDefault();
  }
}

export function blockNonDecimalKey(e: { key: string; ctrlKey: boolean; metaKey: boolean; preventDefault: () => void }): void {
  if (e.ctrlKey || e.metaKey) return;
  if (e.key === 'e' || e.key === 'E' || e.key === '+' || e.key === '-') {
    e.preventDefault();
  }
}

export function sanitizeDecimalDraft(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  if (!cleaned) return '';
  const dot = cleaned.indexOf('.');
  if (dot === -1) {
    return cleaned.replace(/^0+(?=\d)/, '');
  }
  const intPart = cleaned.slice(0, dot).replace(/^0+(?=\d)/, '') || '0';
  const fracPart = cleaned.slice(dot + 1).replace(/\./g, '').slice(0, 2);
  return `${intPart}.${fracPart}`;
}

export function sanitizePositiveDecimalDraft(raw: string): string {
  const cleaned = raw.replace(/[^0-9.]/g, '');
  if (!cleaned) return '';
  const dot = cleaned.indexOf('.');
  if (dot === -1) {
    return cleaned.replace(/^0+(?=\d)/, '');
  }
  const intPart = cleaned.slice(0, dot).replace(/^0+(?=\d)/, '') || '0';
  const fracPart = cleaned.slice(dot + 1).replace(/\./g, '').slice(0, 4);
  return `${intPart}.${fracPart}`;
}

export function formatQty(n: number): string {
  return (Math.round((Number(n) || 0) * 10000) / 10000).toLocaleString('en-US', {
    maximumFractionDigits: 4,
  });
}

export function formatMoney(n: number): string {
  return (Math.round((Number(n) || 0) * 10000) / 10000).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  });
}
