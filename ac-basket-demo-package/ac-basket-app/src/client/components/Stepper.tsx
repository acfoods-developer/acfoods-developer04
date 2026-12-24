import { useEffect, useState } from 'react';
import { blockNonDigitKey, sanitizeIntDraft } from '../lib/warehouseTheme';

export function Stepper({
  value,
  min = 0,
  max = 100000,
  onChange,
}: {
  value: number;
  min?: number;
  max?: number;
  onChange: (next: number) => void;
}) {
  const [draft, setDraft] = useState(String(value));

  useEffect(() => {
    setDraft(String(value));
  }, [value]);

  const dec = () => onChange(Math.max(min, value - 1));
  const inc = () => onChange(Math.min(max, value + 1));

  const commit = (raw: string) => {
    const cleaned = sanitizeIntDraft(raw, min);
    if (cleaned === '') {
      onChange(min);
      setDraft(String(min));
      return;
    }
    const parsed = Math.floor(Number(cleaned));
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, parsed));
    onChange(clamped);
    setDraft(String(clamped));
  };

  return (
    <div className="stepper">
      <button type="button" onClick={dec} disabled={value <= min} aria-label="ลด">
        −
      </button>
      <div className="n">
        <input
          type="text"
          inputMode="numeric"
          pattern="[0-9]*"
          value={draft}
          aria-label="จำนวนวัสดุ"
          className="stepper-input"
          onFocus={(e) => e.currentTarget.select()}
          onKeyDown={blockNonDigitKey}
          onChange={(e) => {
            const cleaned = sanitizeIntDraft(e.target.value, min);
            if (cleaned === '') {
              setDraft('');
              return;
            }
            const parsed = Math.floor(Number(cleaned));
            if (Number.isFinite(parsed)) {
              if (parsed > max) {
                setDraft(String(max));
                onChange(max);
                return;
              }
              setDraft(cleaned);
              if (parsed >= min) onChange(parsed);
            }
          }}
          onBlur={(e) => commit(e.target.value)}
        />
        <small>หน่วย</small>
      </div>
      <button type="button" onClick={inc} disabled={value >= max} aria-label="เพิ่ม">
        +
      </button>
    </div>
  );
}
