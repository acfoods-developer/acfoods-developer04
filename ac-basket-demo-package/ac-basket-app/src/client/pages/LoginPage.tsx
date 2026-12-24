import React, { useState } from 'react';
import type { SystemSettingsDto, UserPublic } from '@shared/types';
import { api } from '../lib/api';
import {
  LoginBackdropArtSvg,
  LoginFeatureIconSvg,
  LoginHeroCratesQrSvg,
  LoginWarehouseFooterSvg,
} from '../components/Illustrations';

export function LoginPage({
  onLogin,
}: {
  onLogin: (user: UserPublic, settings: SystemSettingsDto) => void;
}) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');
    setBusy(true);
    try {
      const res = await api.login(username.trim(), password);
      onLogin(res.user, res.settings);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login-screen">
      <LoginBackdropArtSvg />

      <div className="login-card">
        <div className="login-card-body">
          <div className="login-brand-block">
            <img src="/ac-logo.png" alt="A&C Foods Supply" className="login-company-logo" />
            <div className="login-brand-sub">A&amp;C FOODS SUPPLY</div>
          </div>

          <div className="login-hero-art">
            <LoginHeroCratesQrSvg />
          </div>

          <h1 className="login-title">ระบบเบิกตะกร้าและวัสดุ</h1>
          <p className="login-subtitle">บริหารการเบิก • วัสดุหมุนเวียน • วัสดุสิ้นเปลือง • ติดตามคลังสินค้า</p>

          <form className="login-form" onSubmit={(e) => void submit(e)}>
            <div className="login-input-wrap">
              <span className="login-input-icon" aria-hidden="true">
                <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M12 12a4.5 4.5 0 1 0-4.5-4.5A4.5 4.5 0 0 0 12 12Zm0 2c-4.4 0-8 2.2-8 5v1h16v-1c0-2.8-3.6-5-8-5Z" />
                </svg>
              </span>
              <input
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                autoComplete="username"
                autoCapitalize="none"
                placeholder="กรอกชื่อผู้ใช้ (Username)"
                aria-label="ชื่อผู้ใช้"
              />
            </div>

            <div className="login-input-wrap">
              <span className="login-input-icon" style={{ color: '#1e3a8a' }} aria-hidden="true">
                <svg width="19" height="19" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M17 9h-1V7a4 4 0 0 0-8 0v2H7a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2Zm-7-2a2 2 0 1 1 4 0v2h-4V7Zm3 8.7V18h-2v-2.3a1.8 1.8 0 1 1 2 0Z" />
                </svg>
              </span>
              <input
                type={showPin ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="กรอกรหัส PIN"
                aria-label="รหัส PIN หรือรหัสผ่าน"
              />
              <button
                type="button"
                className="login-eye-btn"
                onClick={() => setShowPin((v) => !v)}
                aria-label={showPin ? 'ซ่อนรหัส PIN' : 'แสดงรหัส PIN'}
                title={showPin ? 'ซ่อนรหัส PIN' : 'แสดงรหัส PIN'}
              >
                {showPin ? (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                ) : (
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M17.94 17.94A10.9 10.9 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 5.06-5.94M9.9 4.24A10.4 10.4 0 0 1 12 4c6.5 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <path d="M1 1l22 22" strokeLinecap="round" />
                  </svg>
                )}
              </button>
            </div>

            {error && <div className="alert">{error}</div>}

            <button className="login-submit-btn" type="submit" disabled={busy}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                <path d="M12.65 10A6 6 0 1 0 11 16.9V18h2v2h3v2h4v-3.17l-4.46-4.46A5.97 5.97 0 0 0 12.65 10ZM7 12a2 2 0 1 1 2-2 2 2 0 0 1-2 2Z" />
              </svg>
              <span>{busy ? 'กำลังเข้าสู่ระบบ...' : 'เข้าสู่ระบบ'}</span>
            </button>
          </form>

          <div className="login-features">
            <div className="login-feature-tile">
              <LoginFeatureIconSvg kind="track" />
              <span>ติดตามวัสดุ</span>
            </div>
            <div className="login-feature-tile">
              <LoginFeatureIconSvg kind="transfer" />
              <span>รับ–ส่ง วัสดุ</span>
            </div>
            <div className="login-feature-tile">
              <LoginFeatureIconSvg kind="stock" />
              <span>ตรวจนับสต็อก</span>
            </div>
            <div className="login-feature-tile">
              <LoginFeatureIconSvg kind="report" />
              <span>รายงาน</span>
            </div>
          </div>
        </div>

        <div className="login-footer-banner">
          <LoginWarehouseFooterSvg />
          <div className="login-footer-text">
            <strong>A&amp;C FOODS SUPPLY</strong>
            <span>Material &amp; Supply Management System</span>
          </div>
        </div>
      </div>
    </div>
  );
}
