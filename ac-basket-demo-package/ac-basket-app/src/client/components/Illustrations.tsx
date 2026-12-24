import React from 'react';

export function BrandBoxSvg({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="36" height="36" rx="10" fill="rgba(255,255,255,0.16)" stroke="rgba(255,255,255,0.35)" />
      <path d="M20 8L31 14V26L20 32L9 26V14L20 8Z" fill="#f59e0b" stroke="#fde68a" strokeWidth="1.6" />
      <path d="M20 8L31 14L20 20L9 14L20 8Z" fill="#fbbf24" />
      <path d="M20 20V32M9 14L20 20L31 14" stroke="#78350f" strokeWidth="1.5" strokeOpacity="0.45" />
    </svg>
  );
}

export function WarehouseArtSvg({ width = 150, height = 90 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 180 110" fill="none" aria-hidden="true">
      {/* Warehouse Building */}
      <path d="M52 38L112 14L172 38V98H52V38Z" fill="#1e3a8a" fillOpacity="0.6" stroke="#60a5fa" strokeWidth="2" />
      <path d="M46 40L112 12L178 40" stroke="#93c5fd" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="74" y="50" width="76" height="48" rx="4" fill="#0f172a" fillOpacity="0.65" stroke="#38bdf8" strokeWidth="1.5" />
      {/* Stacked Crates inside bay */}
      <rect x="82" y="76" width="18" height="18" rx="3" fill="#f59e0b" />
      <rect x="102" y="76" width="18" height="18" rx="3" fill="#fbbf24" />
      <rect x="122" y="76" width="18" height="18" rx="3" fill="#22c55e" />
      <rect x="92" y="56" width="18" height="18" rx="3" fill="#3b82f6" />
      <rect x="112" y="56" width="18" height="18" rx="3" fill="#f59e0b" />
      {/* Forklift */}
      <rect x="18" y="74" width="30" height="18" rx="5" fill="#f59e0b" />
      <rect x="26" y="60" width="14" height="15" rx="3" fill="#fbbf24" />
      <path d="M50 54V94H64" stroke="#cbd5e1" strokeWidth="3.5" strokeLinecap="round" />
      <rect x="54" y="74" width="14" height="12" rx="2" fill="#38bdf8" />
      <circle cx="25" cy="94" r="6" fill="#1e293b" stroke="#94a3b8" strokeWidth="2" />
      <circle cx="43" cy="94" r="6" fill="#1e293b" stroke="#94a3b8" strokeWidth="2" />
    </svg>
  );
}

export function StackedCratesSvg({
  color = 'green',
  badge,
  size = 86,
}: {
  color?: 'green' | 'blue' | 'both';
  badge?: 'check' | 'warn' | 'cross';
  size?: number;
}) {
  const renderCrate = (x: number, y: number, c1: string, c2: string, c3: string) => (
    <g transform={`translate(${x}, ${y})`}>
      <rect x="0" y="6" width="54" height="28" rx="5" fill={c1} stroke={c3} strokeWidth="1.5" />
      <rect x="3" y="2" width="48" height="7" rx="3" fill={c2} stroke={c3} strokeWidth="1.2" />
      <rect x="6" y="13" width="8" height="15" rx="2" fill={c3} fillOpacity="0.45" />
      <rect x="17" y="13" width="8" height="15" rx="2" fill={c3} fillOpacity="0.45" />
      <rect x="28" y="13" width="8" height="15" rx="2" fill={c3} fillOpacity="0.45" />
      <rect x="39" y="13" width="8" height="15" rx="2" fill={c3} fillOpacity="0.45" />
    </g>
  );

  return (
    <svg width={size} height={size} viewBox="0 0 96 86" fill="none" aria-hidden="true">
      {color === 'both' ? (
        <>
          {renderCrate(6, 10, '#2563eb', '#60a5fa', '#1e40af')}
          {renderCrate(6, 36, '#1d4ed8', '#3b82f6', '#1e3a8a')}
          {renderCrate(34, 42, '#16a34a', '#4ade80', '#14532d')}
        </>
      ) : color === 'blue' ? (
        <>
          {renderCrate(18, 12, '#2563eb', '#60a5fa', '#1e40af')}
          {renderCrate(14, 38, '#1d4ed8', '#3b82f6', '#1e3a8a')}
        </>
      ) : (
        <>
          {renderCrate(18, 10, '#22c55e', '#86efac', '#15803d')}
          {renderCrate(14, 38, '#16a34a', '#4ade80', '#166534')}
        </>
      )}
      {badge === 'check' && (
        <g transform="translate(62, 52)">
          <circle cx="14" cy="14" r="13" fill="#22c55e" stroke="#fff" strokeWidth="2.5" />
          <path d="M8 14.5L12.5 19L20.5 10" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        </g>
      )}
      {badge === 'warn' && (
        <g transform="translate(60, 50)">
          <circle cx="15" cy="15" r="14" fill="#ef4444" stroke="#fff" strokeWidth="2.5" />
          <path d="M15 8V16" stroke="#fff" strokeWidth="3.2" strokeLinecap="round" />
          <circle cx="15" cy="21" r="1.8" fill="#fff" />
        </g>
      )}
      {badge === 'cross' && (
        <g transform="translate(60, 50)">
          <circle cx="15" cy="15" r="14" fill="#dc2626" stroke="#fff" strokeWidth="2.5" />
          <path d="M10 10L20 20M20 10L10 20" stroke="#fff" strokeWidth="3" strokeLinecap="round" />
        </g>
      )}
    </svg>
  );
}

export function ClipboardCheckSvg({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none" aria-hidden="true">
      <rect x="9" y="8" width="30" height="36" rx="6" fill="#fff" stroke="#cbd5e1" strokeWidth="2" />
      <rect x="17" y="4" width="14" height="7" rx="3" fill="#94a3b8" />
      <path d="M15 19L18 22L23 17M15 28L18 31L23 26" stroke="#16a34a" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="26" y1="20" x2="34" y2="20" stroke="#64748b" strokeWidth="2.5" strokeLinecap="round" />
      <line x1="26" y1="29" x2="34" y2="29" stroke="#64748b" strokeWidth="2.5" strokeLinecap="round" />
      <circle cx="37" cy="37" r="8" fill="#22c55e" stroke="#fff" strokeWidth="2" />
      <path d="M33.5 37L36 39.5L40.5 34.5" stroke="#fff" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function BasketIconSvg({ size = 24, color = '#fff' }: { size?: number; color?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path
        d="M5 10H19L17.6 19H6.4L5 10Z"
        stroke={color}
        strokeWidth="2"
        strokeLinejoin="round"
      />
      <path d="M8 10L10.5 5H13.5L16 10" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
      <line x1="9" y1="13" x2="9" y2="16" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
      <line x1="12" y1="13" x2="12" y2="16" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
      <line x1="15" y1="13" x2="15" y2="16" stroke={color} strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  );
}

export function WarehousePillIcon({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <path d="M4 11L14 5L24 11V23H4V11Z" fill="#dbeafe" stroke="#1d4ed8" strokeWidth="1.8" strokeLinejoin="round" />
      <rect x="8" y="14" width="12" height="9" rx="1.5" fill="#1e3a8a" />
      <rect x="10" y="17" width="3.5" height="6" fill="#f59e0b" />
      <rect x="14.5" y="17" width="3.5" height="6" fill="#60a5fa" />
    </svg>
  );
}

export function BrandArcLogoSvg() {
  return (
    <svg width="210" height="46" viewBox="0 0 210 46" fill="none" aria-hidden="true">
      {/* 3D Navy & Amber Cube Box */}
      <path d="M24 7L39 15V32L24 40L9 32V15L24 7Z" fill="#1e3a8a" />
      <path d="M24 7L39 15L24 23L9 15L24 7Z" fill="#fbbf24" />
      <path d="M24 23L39 15V32L24 40V23Z" fill="#1d4ed8" />
      <path d="M9 15L24 23V40L9 32V15Z" fill="#f59e0b" />
      <path d="M16 11L31 19" stroke="#fef3c7" strokeWidth="1.8" strokeLinecap="round" />
      {/* Bold A&C */}
      <text
        x="52"
        y="34"
        fill="#1e3a8a"
        fontSize="31"
        fontWeight="900"
        fontFamily="'Sarabun', 'TH Sarabun New', system-ui, sans-serif"
        letterSpacing="-1"
      >
        A&amp;C
      </text>
      {/* Dynamic Orange Arc */}
      <path
        d="M116 12C142 5 170 7 194 22C174 14 146 13 116 16Z"
        fill="url(#acOrangeArc)"
      />
      <defs>
        <linearGradient id="acOrangeArc" x1="116" y1="8" x2="194" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fb923c" />
          <stop offset="100%" stopColor="#ea580c" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function LoginHeroCratesQrSvg() {
  return (
    <svg width="166" height="72" viewBox="0 0 166 72" fill="none" aria-hidden="true">
      {/* Soft radial shadow */}
      <ellipse cx="78" cy="64" rx="58" ry="6" fill="#bfdbfe" fillOpacity="0.6" />
      {/* Upper blue crate */}
      <g transform="translate(54, 8)">
        <rect x="0" y="6" width="54" height="27" rx="4" fill="#1d4ed8" stroke="#1e3a8a" strokeWidth="1.4" />
        <rect x="2" y="2" width="50" height="7" rx="2.5" fill="#3b82f6" stroke="#1e40af" strokeWidth="1.2" />
        <rect x="6" y="13" width="7" height="14" rx="1.5" fill="#93c5fd" fillOpacity="0.45" />
        <rect x="17" y="13" width="7" height="14" rx="1.5" fill="#93c5fd" fillOpacity="0.45" />
        <rect x="28" y="13" width="7" height="14" rx="1.5" fill="#93c5fd" fillOpacity="0.45" />
        <rect x="39" y="13" width="7" height="14" rx="1.5" fill="#93c5fd" fillOpacity="0.45" />
      </g>
      {/* Lower blue crate */}
      <g transform="translate(54, 32)">
        <rect x="0" y="6" width="54" height="27" rx="4" fill="#1e40af" stroke="#172554" strokeWidth="1.4" />
        <rect x="2" y="2" width="50" height="7" rx="2.5" fill="#2563eb" stroke="#1e3a8a" strokeWidth="1.2" />
        <rect x="6" y="13" width="7" height="14" rx="1.5" fill="#60a5fa" fillOpacity="0.4" />
        <rect x="17" y="13" width="7" height="14" rx="1.5" fill="#60a5fa" fillOpacity="0.4" />
        <rect x="28" y="13" width="7" height="14" rx="1.5" fill="#60a5fa" fillOpacity="0.4" />
        <rect x="39" y="13" width="7" height="14" rx="1.5" fill="#60a5fa" fillOpacity="0.4" />
      </g>
      {/* Front green crate */}
      <g transform="translate(22, 29)">
        <rect x="0" y="6" width="54" height="29" rx="4" fill="#16a34a" stroke="#14532d" strokeWidth="1.4" />
        <rect x="2" y="2" width="50" height="7" rx="2.5" fill="#4ade80" stroke="#15803d" strokeWidth="1.2" />
        <rect x="6" y="13" width="7" height="16" rx="1.5" fill="#bbf7d0" fillOpacity="0.5" />
        <rect x="17" y="13" width="7" height="16" rx="1.5" fill="#bbf7d0" fillOpacity="0.5" />
        <rect x="28" y="13" width="7" height="16" rx="1.5" fill="#bbf7d0" fillOpacity="0.5" />
        <rect x="39" y="13" width="7" height="16" rx="1.5" fill="#bbf7d0" fillOpacity="0.5" />
      </g>
      {/* Verified Inventory Shield Badge */}
      <g transform="translate(110, 14)">
        <rect x="0" y="0" width="40" height="40" rx="12" fill="#eff6ff" stroke="#93c5fd" strokeWidth="1.5" />
        <circle cx="20" cy="20" r="13" fill="#22c55e" stroke="#ffffff" strokeWidth="2" />
        <path d="M14 20.5L18.2 24.5L26 16" stroke="#ffffff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

export function LoginFeatureIconSvg({ kind }: { kind: 'track' | 'transfer' | 'stock' | 'report' }) {
  if (kind === 'track') {
    return (
      <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
        <path d="M5 12H23L21 22H7L5 12Z" fill="#dbeafe" stroke="#2563eb" strokeWidth="2" strokeLinejoin="round" />
        <path d="M8.5 12L12 6.5H16L19.5 12" stroke="#1d4ed8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="10" y1="15" x2="10" y2="19" stroke="#2563eb" strokeWidth="1.8" strokeLinecap="round" />
        <line x1="14" y1="15" x2="14" y2="19" stroke="#2563eb" strokeWidth="1.8" strokeLinecap="round" />
        <line x1="18" y1="15" x2="18" y2="19" stroke="#2563eb" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === 'transfer') {
    return (
      <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
        <path d="M6 10H21M21 10L17 6M21 10L17 14" stroke="#16a34a" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M22 18H7M7 18L11 14M7 18L11 22" stroke="#dc2626" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'stock') {
    return (
      <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
        <rect x="8" y="4" width="12" height="9" rx="2" fill="#3b82f6" stroke="#1e40af" strokeWidth="1.4" />
        <rect x="4" y="14" width="9.5" height="9" rx="2" fill="#60a5fa" stroke="#1e40af" strokeWidth="1.4" />
        <rect x="14.5" y="14" width="9.5" height="9" rx="2" fill="#2563eb" stroke="#1e3a8a" strokeWidth="1.4" />
      </svg>
    );
  }
  return (
    <svg width="26" height="26" viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <rect x="5" y="15" width="4" height="8" rx="1.5" fill="#38bdf8" />
      <rect x="12" y="10" width="4" height="13" rx="1.5" fill="#2563eb" />
      <rect x="19" y="5" width="4" height="18" rx="1.5" fill="#1e3a8a" />
    </svg>
  );
}

export function LoginWarehouseFooterSvg() {
  return (
    <svg viewBox="0 0 430 118" width="100%" preserveAspectRatio="none" className="login-footer-svg" aria-hidden="true">
      <defs>
        <linearGradient id="whSceneBg" x1="0" y1="0" x2="430" y2="118" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#1e40af" />
          <stop offset="50%" stopColor="#1d4ed8" />
          <stop offset="100%" stopColor="#0f172a" />
        </linearGradient>
        <linearGradient id="floorGlow" x1="215" y1="45" x2="215" y2="95" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#60a5fa" stopOpacity="0.2" />
          <stop offset="100%" stopColor="#0f172a" stopOpacity="0.85" />
        </linearGradient>
      </defs>
      {/* Top double wave transition */}
      <path d="M0 16C85 38 150 4 235 16C315 27 375 8 430 18V118H0V16Z" fill="#bfdbfe" fillOpacity="0.55" />
      <path d="M0 24C90 44 155 12 245 24C325 35 380 16 430 24V118H0V24Z" fill="url(#whSceneBg)" />
      {/* Warehouse perspective corridor & ceiling lights */}
      <polygon points="155,34 275,34 330,90 100,90" fill="url(#floorGlow)" />
      <rect x="176" y="28" width="22" height="4" rx="2" fill="#e0f2fe" fillOpacity="0.85" />
      <rect x="232" y="28" width="22" height="4" rx="2" fill="#e0f2fe" fillOpacity="0.85" />
      <rect x="198" y="39" width="34" height="3" rx="1.5" fill="#bae6fd" fillOpacity="0.7" />
      {/* Left crate stacks */}
      <g opacity="0.9">
        <rect x="14" y="42" width="34" height="16" rx="3" fill="#2563eb" stroke="#93c5fd" strokeWidth="1" />
        <rect x="14" y="60" width="34" height="16" rx="3" fill="#1d4ed8" stroke="#60a5fa" strokeWidth="1" />
        <rect x="52" y="50" width="32" height="14" rx="3" fill="#16a34a" stroke="#86efac" strokeWidth="1" />
        <rect x="52" y="66" width="32" height="14" rx="3" fill="#15803d" stroke="#4ade80" strokeWidth="1" />
        <rect x="88" y="58" width="26" height="16" rx="3" fill="#3b82f6" stroke="#93c5fd" strokeWidth="1" />
      </g>
      {/* Right crate stacks */}
      <g opacity="0.9">
        <rect x="382" y="42" width="34" height="16" rx="3" fill="#2563eb" stroke="#93c5fd" strokeWidth="1" />
        <rect x="382" y="60" width="34" height="16" rx="3" fill="#1d4ed8" stroke="#60a5fa" strokeWidth="1" />
        <rect x="346" y="50" width="32" height="14" rx="3" fill="#3b82f6" stroke="#93c5fd" strokeWidth="1" />
        <rect x="346" y="66" width="32" height="14" rx="3" fill="#16a34a" stroke="#86efac" strokeWidth="1" />
        <rect x="316" y="58" width="26" height="16" rx="3" fill="#1d4ed8" stroke="#60a5fa" strokeWidth="1" />
      </g>
      {/* Bottom deep navy arc pill */}
      <path d="M0 78C125 60 305 60 430 78V118H0V78Z" fill="#0f296b" />
      <path d="M0 78C125 60 305 60 430 78" stroke="#38bdf8" strokeWidth="2.5" strokeOpacity="0.65" fill="none" />
    </svg>
  );
}

export function LoginBackdropArtSvg() {
  return (
    <div className="login-backdrop-art" aria-hidden="true">
      {/* Left stacked crates + scanner accent */}
      <svg className="login-bg-left" width="290" height="240" viewBox="0 0 290 240" fill="none">
        <ellipse cx="110" cy="216" rx="95" ry="14" fill="#0f172a" fillOpacity="0.28" />
        <g transform="translate(24, 34)">
          <rect x="0" y="10" width="136" height="62" rx="9" fill="#22c55e" stroke="#15803d" strokeWidth="2" />
          <rect x="6" y="3" width="124" height="12" rx="4" fill="#4ade80" />
          <rect x="14" y="24" width="16" height="34" rx="4" fill="#166534" fillOpacity="0.45" />
          <rect x="106" y="24" width="16" height="34" rx="4" fill="#166534" fillOpacity="0.45" />
          <rect x="48" y="20" width="38" height="38" rx="6" fill="#ffffff" />
          <rect x="54" y="26" width="10" height="10" stroke="#0f172a" strokeWidth="2" />
          <rect x="70" y="26" width="10" height="10" stroke="#0f172a" strokeWidth="2" />
          <rect x="54" y="42" width="10" height="10" stroke="#0f172a" strokeWidth="2" />
          <rect x="70" y="42" width="8" height="8" fill="#1d4ed8" />
        </g>
        <g transform="translate(20, 108)">
          <rect x="0" y="10" width="144" height="82" rx="10" fill="#2563eb" stroke="#1e3a8a" strokeWidth="2" />
          <rect x="6" y="3" width="132" height="13" rx="4" fill="#60a5fa" />
          <rect x="14" y="28" width="18" height="44" rx="4" fill="#1e3a8a" fillOpacity="0.45" />
          <rect x="112" y="28" width="18" height="44" rx="4" fill="#1e3a8a" fillOpacity="0.45" />
          <rect x="52" y="28" width="42" height="42" rx="6" fill="#ffffff" />
          <rect x="58" y="34" width="11" height="11" stroke="#0f172a" strokeWidth="2.2" />
          <rect x="76" y="34" width="11" height="11" stroke="#0f172a" strokeWidth="2.2" />
          <rect x="58" y="52" width="11" height="11" stroke="#0f172a" strokeWidth="2.2" />
          <rect x="76" y="52" width="9" height="9" fill="#0f172a" />
        </g>
        {/* Barcode scanner beam */}
        <path d="M168 156L95 162" stroke="#f43f5e" strokeWidth="3" strokeOpacity="0.7" />
        <g transform="translate(168, 128) rotate(-14)">
          <rect x="0" y="0" width="38" height="22" rx="7" fill="#1e293b" stroke="#64748b" strokeWidth="1.5" />
          <rect x="-4" y="4" width="8" height="14" rx="2" fill="#ef4444" />
          <rect x="12" y="20" width="13" height="38" rx="5" fill="#fbbf24" />
        </g>
      </svg>

      {/* Right location pin + translucent basket silhouettes */}
      <svg className="login-bg-right" width="290" height="260" viewBox="0 0 290 260" fill="none">
        <path d="M10 112C55 96 86 122 140 86" stroke="#bae6fd" strokeWidth="2.5" strokeDasharray="6 6" />
        <ellipse cx="164" cy="118" rx="44" ry="12" stroke="#bae6fd" strokeWidth="1.8" strokeOpacity="0.65" />
        <ellipse cx="164" cy="118" rx="24" ry="7" fill="#bae6fd" fillOpacity="0.25" />
        <g transform="translate(136, 36)">
          <path
            d="M28 0C12.5 0 0 12.5 0 28C0 48 28 78 28 78C28 78 56 48 56 28C56 12.5 43.5 0 28 0Z"
            fill="#38bdf8"
            stroke="#e0f2fe"
            strokeWidth="2.5"
          />
          <circle cx="28" cy="27" r="18" fill="#1e3a8a" />
          <path d="M19 25H37L35.2 35H20.8L19 25Z" stroke="#fff" strokeWidth="1.8" strokeLinejoin="round" />
          <path d="M23 25L25.5 20.5H30.5L33 25" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" />
        </g>
        <g opacity="0.28" transform="translate(55, 148)">
          <rect x="0" y="0" width="110" height="54" rx="8" fill="#e0f2fe" stroke="#bae6fd" strokeWidth="1.5" />
          <rect x="96" y="16" width="112" height="58" rx="8" fill="#bae6fd" stroke="#e0f2fe" strokeWidth="1.5" />
          <rect x="76" y="-26" width="108" height="52" rx="8" fill="#e0f2fe" stroke="#bae6fd" strokeWidth="1.5" />
        </g>
      </svg>
    </div>
  );
}

export function AdminIdBadgeArt({ width = 160, height = 150 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 160 150" fill="none" aria-hidden="true">
      {/* Background soft shadow */}
      <ellipse cx="78" cy="140" rx="60" ry="8" fill="#93c5fd" fillOpacity="0.45" />

      {/* Main Blue Clipboard */}
      <g transform="translate(18, 14) rotate(-6)">
        <rect x="0" y="0" width="88" height="114" rx="14" fill="#3b82f6" stroke="#2563eb" strokeWidth="2.5" />
        {/* Top Binder Clip */}
        <rect x="26" y="-7" width="36" height="15" rx="5" fill="#60a5fa" stroke="#1d4ed8" strokeWidth="2" />
        <circle cx="44" cy="-1" r="3.5" fill="#1e3a8a" />

        {/* Pinned ID Card (White Card) */}
        <rect x="8" y="14" width="72" height="88" rx="8" fill="#ffffff" />
        {/* Photo avatar */}
        <circle cx="26" cy="36" r="12" fill="#60a5fa" />
        <circle cx="26" cy="33" r="5" fill="#ffffff" />
        <path d="M17 44C17 39 35 39 35 44" fill="#ffffff" />

        {/* Text lines on ID card */}
        <rect x="44" y="28" width="28" height="4" rx="2" fill="#93c5fd" />
        <rect x="44" y="36" width="20" height="3" rx="1.5" fill="#cbd5e1" />
        <rect x="44" y="43" width="24" height="3" rx="1.5" fill="#cbd5e1" />

        <rect x="12" y="56" width="64" height="3" rx="1.5" fill="#e2e8f0" />
        <rect x="12" y="63" width="56" height="3" rx="1.5" fill="#e2e8f0" />
        <rect x="12" y="70" width="48" height="3" rx="1.5" fill="#e2e8f0" />
        <rect x="12" y="77" width="52" height="3" rx="1.5" fill="#e2e8f0" />
        <rect x="12" y="86" width="28" height="7" rx="3.5" fill="#bfdbfe" />
      </g>

      {/* Verified Shield Badge in front */}
      <g transform="translate(86, 68)">
        {/* 3D Shield */}
        <path
          d="M32 0L64 12V36C64 56 32 70 32 70C32 70 0 56 0 36V12L32 0Z"
          fill="url(#shieldGrad)"
          stroke="#ffffff"
          strokeWidth="3.5"
        />
        {/* White Checkmark */}
        <path
          d="M19 35L28 44L46 25"
          stroke="#ffffff"
          strokeWidth="5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </g>

      <defs>
        <linearGradient id="shieldGrad" x1="0" y1="0" x2="64" y2="70" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" />
          <stop offset="50%" stopColor="#2563eb" />
          <stop offset="100%" stopColor="#1d4ed8" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function AdminHeroWarehouseArt({ width = 160, height = 130 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 160 130" fill="none" aria-hidden="true">
      {/* Light warehouse rack uprights */}
      <rect x="20" y="8" width="4" height="116" fill="#cbd5e1" />
      <rect x="76" y="8" width="4" height="116" fill="#cbd5e1" />
      <rect x="132" y="8" width="4" height="116" fill="#cbd5e1" />
      <rect x="16" y="44" width="124" height="4" fill="#94a3b8" />
      <rect x="16" y="84" width="124" height="4" fill="#94a3b8" />
      <rect x="16" y="120" width="124" height="4" fill="#94a3b8" />

      {/* Top Green Crates */}
      <g transform="translate(84, 18)">
        <rect x="0" y="4" width="44" height="22" rx="3" fill="#22c55e" stroke="#15803d" strokeWidth="1.2" />
        <rect x="2" y="1" width="40" height="5" rx="1.5" fill="#4ade80" />
      </g>

      {/* Middle Blue Crates */}
      <g transform="translate(82, 54)">
        <rect x="0" y="4" width="48" height="26" rx="3" fill="#2563eb" stroke="#1d4ed8" strokeWidth="1.2" />
        <rect x="2" y="1" width="44" height="6" rx="1.5" fill="#60a5fa" />
        <rect x="6" y="12" width="6" height="12" rx="1" fill="#93c5fd" fillOpacity="0.5" />
        <rect x="16" y="12" width="6" height="12" rx="1" fill="#93c5fd" fillOpacity="0.5" />
        <rect x="26" y="12" width="6" height="12" rx="1" fill="#93c5fd" fillOpacity="0.5" />
        <rect x="36" y="12" width="6" height="12" rx="1" fill="#93c5fd" fillOpacity="0.5" />
      </g>

      {/* Bottom Blue Crates */}
      <g transform="translate(80, 92)">
        <rect x="0" y="4" width="52" height="25" rx="3" fill="#1e40af" stroke="#172554" strokeWidth="1.2" />
        <rect x="2" y="1" width="48" height="6" rx="1.5" fill="#3b82f6" />
        <rect x="7" y="12" width="6" height="12" rx="1" fill="#60a5fa" fillOpacity="0.5" />
        <rect x="18" y="12" width="6" height="12" rx="1" fill="#60a5fa" fillOpacity="0.5" />
        <rect x="29" y="12" width="6" height="12" rx="1" fill="#60a5fa" fillOpacity="0.5" />
        <rect x="40" y="12" width="6" height="12" rx="1" fill="#60a5fa" fillOpacity="0.5" />
      </g>
    </svg>
  );
}

export function AdminCardAvatarWatermark() {
  return (
    <svg width="110" height="60" viewBox="0 0 110 60" fill="none" aria-hidden="true" style={{ opacity: 0.18 }}>
      <circle cx="30" cy="20" r="14" fill="#ffffff" />
      <path d="M10 54C10 42 20 36 30 36C40 36 50 42 50 54" fill="#ffffff" />
      <circle cx="65" cy="18" r="16" fill="#ffffff" />
      <path d="M42 58C42 44 53 38 65 38C77 38 88 44 88 58" fill="#ffffff" />
      <circle cx="95" cy="22" r="12" fill="#ffffff" />
      <path d="M78 52C78 42 86 38 95 38C104 38 112 42 112 52" fill="#ffffff" />
    </svg>
  );
}

export function AdminCardDocWatermark() {
  return (
    <svg width="90" height="70" viewBox="0 0 90 70" fill="none" aria-hidden="true" style={{ opacity: 0.14 }}>
      <rect x="10" y="6" width="46" height="58" rx="6" fill="#2563eb" />
      <rect x="18" y="18" width="30" height="4" rx="2" fill="#ffffff" />
      <rect x="18" y="28" width="22" height="4" rx="2" fill="#ffffff" />
      <rect x="18" y="38" width="26" height="4" rx="2" fill="#ffffff" />
      {/* Clock icon badge */}
      <circle cx="62" cy="46" r="18" fill="#3b82f6" stroke="#ffffff" strokeWidth="2.5" />
      <path d="M62 36V46L68 50" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/* ========================================================
   Manager Dashboard High-Craft SVGs
   ======================================================== */

export function DashChartIconSvg({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="3" y="15" width="6.5" height="13" rx="2" fill="#60a5fa" />
      <rect x="12.5" y="6" width="7" height="22" rx="2" fill="#2563eb" />
      <rect x="22.5" y="11" width="6.5" height="17" rx="2" fill="#1d4ed8" />
      <rect x="2" y="27.5" width="28" height="2.2" rx="1.1" fill="#1e3a8a" fillOpacity="0.45" />
    </svg>
  );
}

export function DashRefreshIconSvg({ size = 17, spinning = false }: { size?: number; spinning?: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className={spinning ? 'dash-spin' : undefined}
    >
      <path
        d="M20 12A8 8 0 1 1 17.66 6.34M20 4V9H15"
        stroke="currentColor"
        strokeWidth="2.3"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function DashWarehouseHeaderIconSvg({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <path d="M3 13L16 5L29 13V28H3V13Z" fill="#dbeafe" stroke="#1d4ed8" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M2 13.5L16 5L30 13.5" stroke="#1e40af" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <rect x="8.5" y="16" width="15" height="12" rx="1.5" fill="#2563eb" />
      <rect x="11" y="21" width="4.2" height="7" rx="0.8" fill="#93c5fd" />
      <rect x="16.8" y="21" width="4.2" height="7" rx="0.8" fill="#60a5fa" />
      <rect x="12.5" y="10" width="7" height="3" rx="1" fill="#1e3a8a" />
    </svg>
  );
}

export function DashCardWarehouseIconSvg({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true">
      <path
        d="M3 12L14 5L25 12V24H3V12Z"
        fill="rgba(255,255,255,0.28)"
        stroke="rgba(255,255,255,0.85)"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      <rect x="8" y="15" width="12" height="9" rx="1.5" fill="rgba(255,255,255,0.88)" />
      <rect x="10.2" y="18.2" width="3.2" height="5.8" rx="0.6" fill="rgba(30,64,175,0.45)" />
      <rect x="14.6" y="18.2" width="3.2" height="5.8" rx="0.6" fill="rgba(30,64,175,0.45)" />
    </svg>
  );
}

export function DashMiniTruckIconSvg({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 30 24" fill="none" aria-hidden="true">
      <rect x="2" y="4" width="17" height="13" rx="2.5" fill="#f59e0b" />
      <path d="M19 8H24.2L27.5 12V17H19V8Z" fill="#fbbf24" />
      <path d="M20.5 9.8H23.7L25.8 12.2H20.5V9.8Z" fill="#fef3c7" />
      <circle cx="8" cy="18.5" r="3" fill="#0f172a" stroke="#e2e8f0" strokeWidth="1.4" />
      <circle cx="22.5" cy="18.5" r="3" fill="#0f172a" stroke="#e2e8f0" strokeWidth="1.4" />
    </svg>
  );
}

export type DashKpiIconKind =
  | 'total'
  | 'inUse'
  | 'empty'
  | 'damaged'
  | 'destroy'
  | 'transit'
  | 'review'
  | 'incoming'
  | 'outgoing';

export function DashKpiIconSvg({ kind, size = 38 }: { kind: DashKpiIconKind; size?: number }) {
  switch (kind) {
    case 'total':
      return (
        <svg width={size} height={size} viewBox="0 0 42 42" fill="none" aria-hidden="true">
          <path d="M6 16H36L32.8 33.5C32.5 35 31.2 36 29.6 36H12.4C10.8 36 9.5 35 9.2 33.5L6 16Z" fill="#334155" />
          <rect x="4" y="13" width="34" height="5" rx="2.5" fill="#1e293b" />
          <path d="M13 13L17.5 6.5H24.5L29 13" stroke="#1e293b" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
          <rect x="11.5" y="21" width="3.5" height="10" rx="1.6" fill="#cbd5e1" />
          <rect x="19.25" y="21" width="3.5" height="10" rx="1.6" fill="#cbd5e1" />
          <rect x="27" y="21" width="3.5" height="10" rx="1.6" fill="#cbd5e1" />
        </svg>
      );
    case 'inUse':
      return (
        <svg width={size} height={size} viewBox="0 0 42 42" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="kpiCheckBlue" x1="6" y1="6" x2="36" y2="36" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#3b82f6" />
              <stop offset="100%" stopColor="#1d4ed8" />
            </linearGradient>
          </defs>
          <circle cx="21" cy="21" r="16.5" fill="url(#kpiCheckBlue)" />
          <path d="M13.5 21.5L18.8 26.8L29 16" stroke="#ffffff" strokeWidth="3.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case 'empty':
      return (
        <svg width={size} height={size} viewBox="0 0 42 42" fill="none" aria-hidden="true">
          <path d="M21 5L35 12.8V29.2L21 37L7 29.2V12.8L21 5Z" fill="#38bdf8" stroke="#0284c7" strokeWidth="1.6" strokeLinejoin="round" />
          <path d="M21 5L35 12.8L21 20.6L7 12.8L21 5Z" fill="#bae6fd" />
          <path d="M21 20.6L35 12.8V29.2L21 37V20.6Z" fill="#0ea5e9" />
          <path d="M7 12.8L21 20.6V37L7 29.2V12.8Z" fill="#38bdf8" />
          <path d="M21 20.6V37M7 12.8L21 20.6L35 12.8" stroke="#0369a1" strokeWidth="1.4" strokeOpacity="0.55" />
        </svg>
      );
    case 'damaged':
      return (
        <svg width={size} height={size} viewBox="0 0 42 42" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="kpiRedGrad" x1="6" y1="6" x2="36" y2="36" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#f87171" />
              <stop offset="100%" stopColor="#dc2626" />
            </linearGradient>
          </defs>
          <circle cx="21" cy="21" r="16.5" fill="url(#kpiRedGrad)" />
          <path
            d="M27.3 14.5C25.3 12.6 22.2 12.8 20.4 14.9C19.2 16.3 19.1 18.2 19.8 19.8L13.5 26.1C12.7 26.9 12.7 28.1 13.5 28.9C14.3 29.7 15.5 29.7 16.3 28.9L22.6 22.6C24.2 23.3 26.1 23.1 27.5 21.8C29.4 20 29.5 16.9 27.6 15L24.9 17.7L22.9 15.7L25.6 13"
            fill="#ffffff"
          />
        </svg>
      );
    case 'destroy':
      return (
        <svg width={size} height={size} viewBox="0 0 42 42" fill="none" aria-hidden="true">
          <rect x="10" y="6" width="22" height="3.6" rx="1.8" fill="#475569" />
          <rect x="10" y="32.4" width="22" height="3.6" rx="1.8" fill="#475569" />
          <path
            d="M13 9.6V13.8C13 16.5 15.6 19.2 19 21C15.6 22.8 13 25.5 13 28.2V32.4H29V28.2C29 25.5 26.4 22.8 23 21C26.4 19.2 29 16.5 29 13.8V9.6H13Z"
            fill="#e2e8f0"
            stroke="#475569"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
          <path d="M16.2 13.5H25.8L21 18.4L16.2 13.5Z" fill="#64748b" />
          <path d="M16 30.2H26L21 25.6L16 30.2Z" fill="#64748b" />
        </svg>
      );
    case 'transit':
    case 'incoming':
    case 'outgoing':
      return (
        <svg width={size} height={size} viewBox="0 0 42 42" fill="none" aria-hidden="true">
          <rect x="4" y="11" width="21" height="16" rx="3.2" fill="#14b8a6" />
          <rect x="7" y="14" width="15" height="4" rx="1.5" fill="#99f6e4" fillOpacity="0.65" />
          <path d="M25 15H32.2L37 20.5V27H25V15Z" fill="#2dd4bf" />
          <path d="M27.2 17.2H31.5L34.5 20.8H27.2V17.2Z" fill="#ecfeff" />
          <circle cx="11.5" cy="29.5" r="4.2" fill="#0f766e" stroke="#ffffff" strokeWidth="1.8" />
          <circle cx="30.5" cy="29.5" r="4.2" fill="#0f766e" stroke="#ffffff" strokeWidth="1.8" />
        </svg>
      );
    case 'review':
      return (
        <svg width={size} height={size} viewBox="0 0 42 42" fill="none" aria-hidden="true">
          <defs>
            <linearGradient id="kpiWarnAmb" x1="8" y1="6" x2="34" y2="36" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stopColor="#fbbf24" />
              <stop offset="100%" stopColor="#d97706" />
            </linearGradient>
          </defs>
          <path
            d="M18.6 8.2C19.7 6.3 22.3 6.3 23.4 8.2L35.2 28.8C36.3 30.7 34.9 33 32.8 33H9.2C7.1 33 5.7 30.7 6.8 28.8L18.6 8.2Z"
            fill="url(#kpiWarnAmb)"
          />
          <rect x="19.3" y="15.5" width="3.4" height="9.2" rx="1.7" fill="#ffffff" />
          <circle cx="21" cy="28.2" r="2.1" fill="#ffffff" />
        </svg>
      );
  }
}

export function DashLegendIconSvg({ kind, size = 18 }: { kind: 'inUse' | 'empty' | 'damaged' | 'destroy'; size?: number }) {
  if (kind === 'inUse') {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="9" fill="#4ade80" stroke="#ffffff" strokeWidth="1.2" />
        <path d="M6.2 10.2L8.8 12.8L14 7.4" stroke="#ffffff" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'empty') {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <path d="M10 2.2L17.2 6.2V13.8L10 17.8L2.8 13.8V6.2L10 2.2Z" fill="#7dd3fc" stroke="#ffffff" strokeWidth="1.1" strokeLinejoin="round" />
        <path d="M10 2.2L17.2 6.2L10 10.2L2.8 6.2L10 2.2Z" fill="#e0f2fe" />
        <path d="M10 10.2V17.8" stroke="#0284c7" strokeWidth="1.1" />
      </svg>
    );
  }
  if (kind === 'damaged') {
    return (
      <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="10" cy="10" r="9" fill="#ef4444" stroke="#ffffff" strokeWidth="1.2" />
        <path
          d="M13.2 6.8C12.2 5.9 10.6 6 9.7 7C9.1 7.7 9 8.6 9.4 9.4L6.3 12.5C5.9 12.9 5.9 13.5 6.3 13.9C6.7 14.3 7.3 14.3 7.7 13.9L10.8 10.8C11.6 11.2 12.5 11.1 13.2 10.4C14.1 9.5 14.2 8 13.3 7.1L12 8.4L11 7.4L12.3 6.1"
          fill="#ffffff"
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <rect x="4" y="4.5" width="12" height="2" rx="1" fill="#ffffff" />
      <rect x="7.5" y="2.5" width="5" height="2" rx="1" fill="#ffffff" />
      <path d="M5.5 7.2H14.5L13.7 16.5C13.6 17.3 12.9 18 12.1 18H7.9C7.1 18 6.4 17.3 6.3 16.5L5.5 7.2Z" fill="#e2e8f0" />
      <line x1="8.2" y1="9.5" x2="8.5" y2="15.5" stroke="#475569" strokeWidth="1.3" strokeLinecap="round" />
      <line x1="11.8" y1="9.5" x2="11.5" y2="15.5" stroke="#475569" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

type CrateTheme = 'blue' | 'green' | 'purple' | 'orange' | 'pink' | 'lime';

const CRATE_PALETTES: Record<
  CrateTheme,
  { top: string; front: string; side: string; rim: string; hole: string; stroke: string }
> = {
  blue: {
    top: '#60a5fa',
    front: '#3b82f6',
    side: '#1d4ed8',
    rim: '#93c5fd',
    hole: '#1e3a8a',
    stroke: '#1e40af',
  },
  green: {
    top: '#86efac',
    front: '#22c55e',
    side: '#15803d',
    rim: '#bbf7d0',
    hole: '#14532d',
    stroke: '#166534',
  },
  purple: {
    top: '#d8b4fe',
    front: '#a855f7',
    side: '#6b21a8',
    rim: '#e9d5ff',
    hole: '#4c1d95',
    stroke: '#581c87',
  },
  orange: {
    top: '#fdba74',
    front: '#f97316',
    side: '#c2410c',
    rim: '#fed7aa',
    hole: '#7c2d12',
    stroke: '#9a3412',
  },
  pink: {
    top: '#f9a8d4',
    front: '#ec4899',
    side: '#be185d',
    rim: '#fbcfe8',
    hole: '#831843',
    stroke: '#9d174d',
  },
  lime: {
    top: '#bef264',
    front: '#84cc16',
    side: '#4d7c0f',
    rim: '#d9f99d',
    hole: '#365314',
    stroke: '#3f6212',
  },
};

function IsometricCrate({ x, y, scale = 1, p }: { x: number; y: number; scale?: number; p: (typeof CRATE_PALETTES)['blue'] }) {
  return (
    <g transform={`translate(${x}, ${y}) scale(${scale})`}>
      {/* Top inner recess */}
      <polygon points="0,12 42,12 56,4 14,4" fill={p.hole} fillOpacity="0.55" />
      {/* Top rim */}
      <polygon points="0,12 42,12 56,4 14,4" fill="none" stroke={p.rim} strokeWidth="2.4" strokeLinejoin="round" />
      {/* Front face */}
      <rect x="0" y="12" width="42" height="27" rx="2" fill={p.front} stroke={p.stroke} strokeWidth="1.2" />
      {/* Front top bar highlight */}
      <rect x="1" y="12" width="40" height="4.2" fill={p.top} />
      {/* Front handle cutout */}
      <rect x="15" y="17.5" width="12" height="3.2" rx="1.6" fill={p.hole} fillOpacity="0.72" />
      {/* Front ventilation slats */}
      <rect x="4" y="23" width="4.5" height="12" rx="1" fill={p.hole} fillOpacity="0.62" />
      <rect x="11.2" y="23" width="4.5" height="12" rx="1" fill={p.hole} fillOpacity="0.62" />
      <rect x="18.6" y="23" width="4.5" height="12" rx="1" fill={p.hole} fillOpacity="0.62" />
      <rect x="26" y="23" width="4.5" height="12" rx="1" fill={p.hole} fillOpacity="0.62" />
      <rect x="33.4" y="23" width="4.5" height="12" rx="1" fill={p.hole} fillOpacity="0.62" />
      {/* Right side isometric face */}
      <polygon points="42,12 56,4 56,31 42,39" fill={p.side} stroke={p.stroke} strokeWidth="1.2" strokeLinejoin="round" />
      {/* Right side slats */}
      <polygon points="45,16 48.2,14.2 48.2,29 45,30.8" fill={p.hole} fillOpacity="0.55" />
      <polygon points="50.5,12.8 53.5,11 53.5,25.8 50.5,27.6" fill={p.hole} fillOpacity="0.55" />
    </g>
  );
}

export function DashWarehouseCratesSvg({ variant = 'blue' }: { variant?: CrateTheme }) {
  const p = CRATE_PALETTES[variant] ?? CRATE_PALETTES.blue;
  return (
    <svg width="114" height="80" viewBox="0 0 116 82" fill="none" aria-hidden="true" className="dash-card-art">
      <ellipse cx="62" cy="76" rx="48" ry="5.5" fill="#0f172a" fillOpacity="0.28" />
      {/* Back stack (2 crates) */}
      <IsometricCrate x={44} y={28} scale={1.06} p={p} />
      <IsometricCrate x={44} y={2} scale={1.06} p={p} />
      {/* Front-left single crate */}
      <IsometricCrate x={8} y={34} scale={1.06} p={p} />
    </svg>
  );
}

export function DashDeliveryTruckSvg() {
  const p = CRATE_PALETTES.blue;
  return (
    <svg width="136" height="82" viewBox="0 0 138 84" fill="none" aria-hidden="true" className="dash-card-art">
      {/* Ground shadow */}
      <ellipse cx="69" cy="76" rx="60" ry="6" fill="#020617" fillOpacity="0.4" />

      {/* Cargo Box (Royal Blue with A&C emblem) */}
      <path d="M40 16L94 12L108 18V56L54 62L40 54V16Z" fill="#2563eb" stroke="#1e3a8a" strokeWidth="1.4" strokeLinejoin="round" />
      {/* Box Top Roof */}
      <polygon points="40,16 94,12 108,18 54,23" fill="#93c5fd" />
      {/* Box Side Panel */}
      <polygon points="54,23 108,18 108,56 54,62" fill="url(#truckCargoGrad)" stroke="#1e40af" strokeWidth="1.2" />
      {/* Box Front Panel */}
      <polygon points="40,16 54,23 54,62 40,54" fill="#1d4ed8" />
      {/* White A&C Circular Badge on cargo side */}
      <ellipse cx="73" cy="37" rx="16.5" ry="10.5" transform="rotate(-5 73 37)" fill="#ffffff" fillOpacity="0.95" />
      <text
        x="73"
        y="41"
        textAnchor="middle"
        fill="#1e3a8a"
        fontSize="11.5"
        fontWeight="900"
        fontFamily="'Sarabun', system-ui, sans-serif"
      >
        A&amp;C
      </text>

      {/* Truck White Cab */}
      <path d="M12 42L22 25L40 23V56L12 58V42Z" fill="#f8fafc" stroke="#94a3b8" strokeWidth="1.3" strokeLinejoin="round" />
      <path d="M22 25L40 23L46 27L28 29L22 25Z" fill="#e2e8f0" />
      {/* Windshield */}
      <polygon points="15,41 23,28 36,27 36,41" fill="#1e293b" />
      <polygon points="17,39.5 24,29.5 31,29 25,39.5" fill="#60a5fa" fillOpacity="0.45" />
      {/* Grille & Headlight */}
      <rect x="14" y="45" width="14" height="5.5" rx="1.5" fill="#cbd5e1" />
      <rect x="13" y="51.5" width="6" height="3" rx="1" fill="#fde047" />
      {/* Bumper */}
      <rect x="10" y="55" width="36" height="4.5" rx="2" fill="#64748b" />

      {/* Wheels */}
      <circle cx="29" cy="61.5" r="7.5" fill="#0f172a" stroke="#64748b" strokeWidth="2" />
      <circle cx="29" cy="61.5" r="3.2" fill="#cbd5e1" />
      <circle cx="72" cy="63" r="7.5" fill="#0f172a" stroke="#64748b" strokeWidth="2" />
      <circle cx="72" cy="63" r="3.2" fill="#cbd5e1" />

      {/* Stacked Blue Crates next to truck */}
      <IsometricCrate x={93} y={46} scale={0.72} p={p} />
      <IsometricCrate x={93} y={27} scale={0.72} p={p} />

      <defs>
        <linearGradient id="truckCargoGrad" x1="54" y1="18" x2="108" y2="62" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3b82f6" />
          <stop offset="100%" stopColor="#1e40af" />
        </linearGradient>
      </defs>
    </svg>
  );
}

export function DashSideCratesBackdropSvg() {
  return (
    <svg width="150" height="175" viewBox="0 0 150 175" fill="none" aria-hidden="true" className="dash-side-crates-art">
      <ellipse cx="72" cy="160" rx="60" ry="9" fill="#93c5fd" fillOpacity="0.42" />
      {/* Back Blue Stack (2 crates) */}
      <IsometricCrate x={46} y={72} scale={1.42} p={CRATE_PALETTES.blue} />
      <IsometricCrate x={46} y={34} scale={1.42} p={CRATE_PALETTES.blue} />
      {/* Front Green Crate */}
      <IsometricCrate x={4} y={96} scale={1.38} p={CRATE_PALETTES.green} />
    </svg>
  );
}

/* ========================================================
   Staff Home Page High-Craft SVGs
   ======================================================== */

export function StaffHeroWarehouseSvg({ width = 166, height = 98 }: { width?: number; height?: number }) {
  return (
    <svg width={width} height={height} viewBox="0 0 190 112" fill="none" aria-hidden="true" className="staff-hero-art">
      <defs>
        <linearGradient id="stWhWall" x1="56" y1="24" x2="184" y2="100" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3b82f6" />
          <stop offset="100%" stopColor="#1e3a8a" />
        </linearGradient>
        <linearGradient id="stBayGlow" x1="126" y1="42" x2="126" y2="98" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38bdf8" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#0f172a" stopOpacity="0.92" />
        </linearGradient>
      </defs>

      {/* Ground shadow */}
      <ellipse cx="102" cy="102" rx="84" ry="7" fill="#020617" fillOpacity="0.38" />

      {/* Warehouse Structure */}
      <path d="M58 34L126 10L184 34V98H58V34Z" fill="url(#stWhWall)" stroke="#93c5fd" strokeWidth="1.6" strokeLinejoin="round" />
      {/* Corrugated Side Ribbing */}
      <line x1="72" y1="30" x2="72" y2="98" stroke="#60a5fa" strokeOpacity="0.35" strokeWidth="1.5" />
      <line x1="170" y1="30" x2="170" y2="98" stroke="#1e40af" strokeOpacity="0.45" strokeWidth="1.5" />
      {/* Bright Roof Gable */}
      <path d="M52 36L126 8L188 36" stroke="#dbeafe" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />

      {/* Open Bay Interior */}
      <rect x="84" y="42" width="80" height="56" rx="3" fill="url(#stBayGlow)" stroke="#93c5fd" strokeWidth="1.4" />
      {/* Overhead Bay Lights */}
      <ellipse cx="108" cy="46" rx="10" ry="2.2" fill="#fef08a" fillOpacity="0.9" />
      <ellipse cx="144" cy="46" rx="10" ry="2.2" fill="#fef08a" fillOpacity="0.9" />

      {/* Stacked Crates inside Warehouse Bay */}
      {/* Blue Stack Left */}
      <g transform="translate(91, 64)">
        <rect x="0" y="0" width="22" height="15" rx="2" fill="#2563eb" stroke="#93c5fd" strokeWidth="0.9" />
        <rect x="3" y="4" width="4" height="8" rx="0.8" fill="#1e3a8a" fillOpacity="0.55" />
        <rect x="9" y="4" width="4" height="8" rx="0.8" fill="#1e3a8a" fillOpacity="0.55" />
        <rect x="15" y="4" width="4" height="8" rx="0.8" fill="#1e3a8a" fillOpacity="0.55" />
        <rect x="0" y="16" width="22" height="16" rx="2" fill="#1d4ed8" stroke="#60a5fa" strokeWidth="0.9" />
        <rect x="3" y="20" width="4" height="8" rx="0.8" fill="#172554" fillOpacity="0.55" />
        <rect x="9" y="20" width="4" height="8" rx="0.8" fill="#172554" fillOpacity="0.55" />
        <rect x="15" y="20" width="4" height="8" rx="0.8" fill="#172554" fillOpacity="0.55" />
      </g>
      {/* Green Stack Middle & Right */}
      <g transform="translate(116, 62)">
        <rect x="0" y="18" width="21" height="16" rx="2" fill="#22c55e" stroke="#bbf7d0" strokeWidth="0.9" />
        <rect x="3" y="22" width="4" height="8" rx="0.8" fill="#14532d" fillOpacity="0.55" />
        <rect x="9" y="22" width="4" height="8" rx="0.8" fill="#14532d" fillOpacity="0.55" />
        <rect x="15" y="22" width="3.5" height="8" rx="0.8" fill="#14532d" fillOpacity="0.55" />
        <rect x="23" y="2" width="21" height="15" rx="2" fill="#4ade80" stroke="#dcfce7" strokeWidth="0.9" />
        <rect x="23" y="18" width="21" height="16" rx="2" fill="#16a34a" stroke="#86efac" strokeWidth="0.9" />
        <rect x="26" y="22" width="4" height="8" rx="0.8" fill="#14532d" fillOpacity="0.55" />
        <rect x="32" y="22" width="4" height="8" rx="0.8" fill="#14532d" fillOpacity="0.55" />
        <rect x="38" y="22" width="3.5" height="8" rx="0.8" fill="#14532d" fillOpacity="0.55" />
      </g>

      {/* Yellow Forklift Carrying Blue Crate */}
      <g transform="translate(14, 54)">
        {/* Roll cage */}
        <path d="M12 24V7H30L33 24" stroke="#1e293b" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        <rect x="15" y="15" width="9" height="9" rx="2" fill="#334155" />
        {/* Forklift Body */}
        <path d="M4 26C4 23 6 21 9 21H34C37 21 39 23 39 26V39H4V26Z" fill="#f59e0b" stroke="#b45309" strokeWidth="1.2" />
        <rect x="6" y="25" width="31" height="5" rx="1.5" fill="#fde047" />
        {/* Mast & Forks */}
        <rect x="39" y="7" width="3.2" height="36" rx="1" fill="#334155" />
        <rect x="43" y="9" width="2.4" height="33" rx="1" fill="#64748b" />
        <path d="M44 39H72" stroke="#cbd5e1" strokeWidth="2.8" strokeLinecap="round" />
        {/* Blue Crate on Forks */}
        <rect x="46" y="20" width="26" height="18" rx="2" fill="#2563eb" stroke="#93c5fd" strokeWidth="1.1" />
        <rect x="47" y="20" width="24" height="3.5" fill="#60a5fa" />
        <rect x="50" y="26" width="4" height="9" rx="0.8" fill="#1e3a8a" fillOpacity="0.6" />
        <rect x="57" y="26" width="4" height="9" rx="0.8" fill="#1e3a8a" fillOpacity="0.6" />
        <rect x="64" y="26" width="4" height="9" rx="0.8" fill="#1e3a8a" fillOpacity="0.6" />
        {/* Wheels */}
        <circle cx="13" cy="40" r="6.5" fill="#0f172a" stroke="#94a3b8" strokeWidth="2" />
        <circle cx="13" cy="40" r="2.5" fill="#fbbf24" />
        <circle cx="33" cy="40" r="6.5" fill="#0f172a" stroke="#94a3b8" strokeWidth="2" />
        <circle cx="33" cy="40" r="2.5" fill="#fbbf24" />
      </g>
    </svg>
  );
}

export function StaffTileIconSvg({ kind, size = 20 }: { kind: 'inUse' | 'empty' | 'damaged' | 'destroy'; size?: number }) {
  if (kind === 'inUse') {
    return (
      <svg width={size} height={size} viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <path d="M5.5 11.2L9.2 15L16.5 7.5" stroke="#ffffff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (kind === 'empty') {
    return (
      <svg width={size} height={size} viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <path d="M11 3L18 7V15L11 19L4 15V7L11 3Z" fill="#ffffff" fillOpacity="0.22" stroke="#ffffff" strokeWidth="1.7" strokeLinejoin="round" />
        <path d="M4 7L11 11L18 7M11 11V19" stroke="#ffffff" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === 'damaged') {
    return (
      <svg width={size} height={size} viewBox="0 0 22 22" fill="none" aria-hidden="true">
        <path
          d="M15.4 6.6C14.1 5.4 12.1 5.5 10.9 6.8C10.1 7.7 10 8.9 10.5 9.9L6.4 14C5.9 14.5 5.9 15.3 6.4 15.8C6.9 16.3 7.7 16.3 8.2 15.8L12.3 11.7C13.3 12.2 14.5 12.1 15.4 11.3C16.6 10.1 16.7 8.1 15.5 6.9L13.7 8.7L12.4 7.4L14.2 5.6"
          fill="#ffffff"
        />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <rect x="5.5" y="3.5" width="11" height="2" rx="1" fill="#ffffff" />
      <rect x="5.5" y="16.5" width="11" height="2" rx="1" fill="#ffffff" />
      <path
        d="M7 5.5V8C7 9.4 8.5 10.5 10.2 11C8.5 11.5 7 12.6 7 14V16.5H15V14C15 12.6 13.5 11.5 11.8 11C13.5 10.5 15 9.4 15 8V5.5H7Z"
        stroke="#ffffff"
        strokeWidth="1.6"
        strokeLinejoin="round"
        fill="rgba(255,255,255,0.22)"
      />
    </svg>
  );
}

export function StaffBasketSolidSvg({ size = 30, bubbles = false }: { size?: number; bubbles?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 36 36" fill="none" aria-hidden="true">
      {bubbles && (
        <>
          <circle cx="23.5" cy="9" r="3" fill="#ffffff" fillOpacity="0.9" />
          <circle cx="17" cy="7" r="2" fill="#e0f2fe" />
          <circle cx="27.5" cy="13.5" r="1.6" fill="#bae6fd" />
        </>
      )}
      <path d="M5 15H31L28.4 28.5C28.1 29.9 26.9 31 25.4 31H10.6C9.1 31 7.9 29.9 7.6 28.5L5 15Z" fill="#ffffff" />
      <rect x="3.5" y="13.5" width="29" height="3.8" rx="1.9" fill="#ffffff" />
      {!bubbles && (
        <path d="M11 14L15 8H21L25 14" stroke="#ffffff" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
      )}
      <rect x="10.2" y="19.5" width="2.8" height="8" rx="1.4" fill="rgba(15,23,42,0.28)" />
      <rect x="16.6" y="19.5" width="2.8" height="8" rx="1.4" fill="rgba(15,23,42,0.28)" />
      <rect x="23" y="19.5" width="2.8" height="8" rx="1.4" fill="rgba(15,23,42,0.28)" />
    </svg>
  );
}

export function StaffWarnTriangleSvg({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <path
        d="M15.1 6.2C16 4.6 18 4.6 18.9 6.2L29.6 25.2C30.5 26.8 29.4 28.8 27.6 28.8H6.4C4.6 28.8 3.5 26.8 4.4 25.2L15.1 6.2Z"
        fill="#facc15"
        stroke="#fef08a"
        strokeWidth="1.4"
      />
      <rect x="15.6" y="12.5" width="2.8" height="8.2" rx="1.4" fill="#1e293b" />
      <circle cx="17" cy="24.2" r="1.7" fill="#1e293b" />
    </svg>
  );
}

export function StaffClockSvg({ size = 30 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <circle cx="17" cy="17" r="12.5" fill="#ffffff" stroke="#cbd5e1" strokeWidth="1.5" />
      <path d="M17 10V17L21.5 19.8" stroke="#1e293b" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17 17L21.5 12.5" stroke="#ef4444" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="17" cy="17" r="2" fill="#1e293b" />
    </svg>
  );
}

export function StaffReceiveCratesSvg() {
  return (
    <svg width="96" height="66" viewBox="0 0 112 78" fill="none" aria-hidden="true" className="staff-card-art">
      <ellipse cx="58" cy="72" rx="46" ry="5" fill="#052e16" fillOpacity="0.28" />
      {/* Back Blue Stack */}
      <IsometricCrate x={12} y={24} scale={1.04} p={CRATE_PALETTES.blue} />
      <IsometricCrate x={12} y={0} scale={1.04} p={CRATE_PALETTES.blue} />
      {/* Front Green Crate */}
      <IsometricCrate x={44} y={32} scale={1.06} p={CRATE_PALETTES.green} />
    </svg>
  );
}

export function StaffWashCratesSvg() {
  return (
    <svg width="102" height="66" viewBox="0 0 118 78" fill="none" aria-hidden="true" className="staff-card-art">
      <ellipse cx="62" cy="72" rx="46" ry="5" fill="#082f49" fillOpacity="0.28" />
      {/* Back Blue Crate */}
      <IsometricCrate x={50} y={24} scale={0.96} p={CRATE_PALETTES.blue} />
      {/* Front Green Crate */}
      <IsometricCrate x={12} y={32} scale={0.96} p={CRATE_PALETTES.green} />
      {/* Sparkling Water Droplets & Bubbles */}
      <circle cx="48" cy="20" r="6" fill="#e0f2fe" fillOpacity="0.72" stroke="#ffffff" strokeWidth="1.2" />
      <circle cx="46" cy="18" r="1.8" fill="#ffffff" />
      <circle cx="62" cy="13" r="4.2" fill="#bae6fd" fillOpacity="0.8" stroke="#ffffff" strokeWidth="1" />
      <circle cx="34" cy="24" r="3.4" fill="#e0f2fe" fillOpacity="0.8" />
      <path d="M77 9L78.8 14L84 15.8L78.8 17.6L77 22.5L75.2 17.6L70 15.8L75.2 14L77 9Z" fill="#ffffff" />
      <path d="M36 10L37 12.8L39.8 13.8L37 14.8L36 17.6L35 14.8L32.2 13.8L35 12.8L36 10Z" fill="#e0f2fe" />
    </svg>
  );
}

export function StaffCrackWatermarkSvg() {
  return (
    <svg width="78" height="66" viewBox="0 0 78 66" fill="none" aria-hidden="true" className="staff-card-wm">
      <path
        d="M54 6L46 22L58 34L42 50L48 64M46 22L28 28L18 42M58 34L74 30M42 50L22 56"
        stroke="#7f1d1d"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeOpacity="0.4"
      />
    </svg>
  );
}

export function StaffClipboardWatermarkSvg() {
  return (
    <svg width="68" height="68" viewBox="0 0 68 68" fill="none" aria-hidden="true" className="staff-card-wm">
      <g transform="rotate(8 34 34)" opacity="0.22">
        <rect x="12" y="10" width="44" height="52" rx="7" fill="#94a3b8" />
        <rect x="24" y="4" width="20" height="10" rx="4" fill="#cbd5e1" />
        <path d="M20 26L24 30L31 22" stroke="#0f172a" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <line x1="35" y1="26" x2="48" y2="26" stroke="#0f172a" strokeWidth="3" strokeLinecap="round" />
        <line x1="20" y1="38" x2="48" y2="38" stroke="#0f172a" strokeWidth="3" strokeLinecap="round" />
        <line x1="20" y1="48" x2="40" y2="48" stroke="#0f172a" strokeWidth="3" strokeLinecap="round" />
      </g>
    </svg>
  );
}

/* ========================================================
   History & Movement Table High-Craft SVGs
   ======================================================== */

export function HistoryClipboardIconSvg({ size = 44 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 46 46" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="42" height="42" rx="14" fill="#e0ecff" stroke="#bfdbfe" strokeWidth="1.5" />
      <rect x="13" y="12" width="20" height="24" rx="4" fill="#ffffff" stroke="#1d4ed8" strokeWidth="2.2" />
      <rect x="18" y="9" width="10" height="5" rx="2.5" fill="#2563eb" />
      <circle cx="23" cy="24.5" r="5.5" stroke="#1d4ed8" strokeWidth="2" />
      <path d="M23 21.8V24.6L25 26" stroke="#1d4ed8" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function HistoryHeroCratesSvg() {
  return (
    <svg width="132" height="72" viewBox="0 0 132 72" fill="none" aria-hidden="true" className="hist-hero-crates">
      <ellipse cx="66" cy="65" rx="54" ry="5.5" fill="#93c5fd" fillOpacity="0.45" />
      {/* Back Blue Stack */}
      <IsometricCrate x={56} y={24} scale={0.98} p={CRATE_PALETTES.blue} />
      <IsometricCrate x={56} y={0} scale={0.98} p={CRATE_PALETTES.blue} />
      {/* Front Green Crate */}
      <IsometricCrate x={14} y={28} scale={0.98} p={CRATE_PALETTES.green} />
    </svg>
  );
}

export function MiniWarehouseBadgeSvg({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true" style={{ flexShrink: 0 }}>
      <path d="M2 8.5L10 3.5L18 8.5V17H2V8.5Z" fill="#dbeafe" stroke="#2563eb" strokeWidth="1.5" strokeLinejoin="round" />
      <rect x="6" y="10.5" width="8" height="6.5" rx="1" fill="#2563eb" />
      <rect x="7.8" y="13" width="1.8" height="4" fill="#93c5fd" />
      <rect x="10.4" y="13" width="1.8" height="4" fill="#93c5fd" />
    </svg>
  );
}

export function MiniPhotoPlaceholderSvg({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 22 22" fill="none" aria-hidden="true">
      <rect x="2.5" y="4" width="17" height="14" rx="2.5" stroke="#64748b" strokeWidth="1.6" />
      <circle cx="8" cy="9" r="1.6" fill="#64748b" />
      <path d="M3.5 16L8.2 11.8L11.5 14.6L14.6 11.8L18.5 16" stroke="#64748b" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function PageBadgeIconSvg({
  kind,
  size = 46,
}: {
  kind: 'diffs' | 'jobs' | 'settings' | 'driver';
  size?: number;
}) {
  if (kind === 'diffs') {
    return (
      <svg width={size} height={size} viewBox="0 0 46 46" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="42" height="42" rx="14" fill="#fef3c7" stroke="#fde68a" strokeWidth="1.5" />
        <path
          d="M21 11.8C21.9 10.2 24.1 10.2 25 11.8L35 29.4C35.9 31 34.8 33 33 33H13C11.2 33 10.1 31 11 29.4L21 11.8Z"
          fill="#f59e0b"
        />
        <rect x="21.5" y="17.8" width="3" height="8" rx="1.5" fill="#ffffff" />
        <circle cx="23" cy="29" r="1.8" fill="#ffffff" />
      </svg>
    );
  }
  if (kind === 'jobs' || kind === 'driver') {
    return (
      <svg width={size} height={size} viewBox="0 0 46 46" fill="none" aria-hidden="true">
        <rect x="2" y="2" width="42" height="42" rx="14" fill="#e0ecff" stroke="#bfdbfe" strokeWidth="1.5" />
        <rect x="8" y="14" width="18" height="14" rx="3" fill="#2563eb" />
        <path d="M26 17.5H32.5L37 22.5V28H26V17.5Z" fill="#60a5fa" />
        <path d="M28 19.5H31.8L34.5 22.6H28V19.5Z" fill="#eff6ff" />
        <circle cx="15" cy="30.5" r="3.6" fill="#1e3a8a" stroke="#ffffff" strokeWidth="1.5" />
        <circle cx="31.5" cy="30.5" r="3.6" fill="#1e3a8a" stroke="#ffffff" strokeWidth="1.5" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 46 46" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="42" height="42" rx="14" fill="#e0ecff" stroke="#bfdbfe" strokeWidth="1.5" />
      <path d="M10 21L23 12L36 21V34H10V21Z" fill="#ffffff" stroke="#1d4ed8" strokeWidth="2.2" strokeLinejoin="round" />
      <rect x="17" y="24" width="12" height="10" rx="1.5" fill="#2563eb" />
      <rect x="19.5" y="27.5" width="3" height="6.5" fill="#93c5fd" />
      <rect x="23.5" y="27.5" width="3" height="6.5" fill="#93c5fd" />
    </svg>
  );
}

export function DriverActionIconSvg({
  kind,
  size = 28,
}: {
  kind: 'pick' | 'deliver' | 'wait' | 'consumable';
  size?: number;
}) {
  if (kind === 'pick') {
    return <StaffBasketSolidSvg size={size} />;
  }
  if (kind === 'consumable') {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path
          d="M5 11.5L16 6L27 11.5V21.5L16 27L5 21.5V11.5Z"
          fill="rgba(255,255,255,0.22)"
          stroke="#ffffff"
          strokeWidth="2"
          strokeLinejoin="round"
        />
        <path d="M5 11.5L16 17L27 11.5" stroke="#ffffff" strokeWidth="2" strokeLinejoin="round" />
        <path d="M16 17V27" stroke="#ffffff" strokeWidth="2" />
        <path d="M10.5 8.75L21.5 14.25" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === 'deliver') {
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect x="3" y="9" width="16" height="12" rx="2.5" fill="#ffffff" />
        <path d="M19 12.5H24.5L28.5 17V21H19V12.5Z" fill="rgba(255,255,255,0.82)" />
        <circle cx="9.5" cy="23" r="3" fill="#0e7490" stroke="#ffffff" strokeWidth="1.8" />
        <circle cx="23.5" cy="23" r="3" fill="#0e7490" stroke="#ffffff" strokeWidth="1.8" />
      </svg>
    );
  }
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="8" y="5" width="16" height="2.8" rx="1.4" fill="#ffffff" />
      <rect x="8" y="24.2" width="16" height="2.8" rx="1.4" fill="#ffffff" />
      <path
        d="M10.5 7.8V11C10.5 13.2 12.6 15 15 16C12.6 17 10.5 18.8 10.5 21V24.2H21.5V21C21.5 18.8 19.4 17 17 16C19.4 15 21.5 13.2 21.5 11V7.8H10.5Z"
        fill="rgba(255,255,255,0.28)"
        stroke="#ffffff"
        strokeWidth="2"
        strokeLinejoin="round"
      />
    </svg>
  );
}
