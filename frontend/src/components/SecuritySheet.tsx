import React, { useRef } from 'react';
import type { ParticipantRole, SessionCryptoStats } from '../crypto/session';
import type { RoomConfig } from '../net/client';
import { M3E_THEMES, type ThemeId } from '../theme/palettes';
import {
  IconBell,
  IconCheck,
  IconClose,
  IconEyeOff,
  IconFlame,
  IconImage,
  IconKey,
  IconPalette,
  IconRefresh,
  IconShield,
  IconWave,
} from './Icons';
import { FloatingScrollbar } from './FloatingScrollbar';
import { ThemePicker } from './ThemePicker';

interface SecuritySheetProps {
  role: ParticipantRole;
  stats: SessionCryptoStats;
  config: RoomConfig;
  themeId: ThemeId;
  sasVerified: boolean;
  onToggleSasVerified: () => void;
  chaffEnabled: boolean;
  chaffCount: number;
  onToggleChaff: () => void;
  stripExif: boolean;
  onToggleStripExif: () => void;
  privacyShield: boolean;
  onTogglePrivacyShield: () => void;
  notificationsEnabled: boolean;
  onToggleNotifications: () => void;
  onManualRatchet: () => void;
  onSelectTheme?: (id: ThemeId) => void;
  onRandomTheme?: () => void;
  onRequestExit: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

export const SecuritySheet: React.FC<SecuritySheetProps> = (props) => {
  const railScrollRef = useRef<HTMLDivElement | null>(null);
  const content = <SecuritySheetContent {...props} />;

  return (
    <>
      <aside className="inspector-rail scroll-area-shell" aria-label="会话设置">
        <div ref={railScrollRef} className="inspector-rail-scroll custom-scroll-hide">
          {content}
        </div>
        <FloatingScrollbar scrollRef={railScrollRef} />
      </aside>

      {props.mobileOpen && (
        <div
          className="sheet-backdrop"
          onClick={props.onCloseMobile}
          role="dialog"
          aria-modal="true"
          aria-label="会话设置"
        >
          <div className="mobile-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-handle" />
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <strong style={{ fontSize: '0.98rem' }}>会话设置</strong>
              <button
                type="button"
                className="m3e-icon-btn"
                onClick={props.onCloseMobile}
                aria-label="关闭面板"
              >
                <IconClose size={18} />
              </button>
            </div>
            {content}
          </div>
        </div>
      )}
    </>
  );
};

const SecuritySheetContent: React.FC<SecuritySheetProps> = ({
  role,
  stats,
  config,
  themeId,
  sasVerified,
  onToggleSasVerified,
  chaffEnabled,
  chaffCount,
  onToggleChaff,
  stripExif,
  onToggleStripExif,
  privacyShield,
  onTogglePrivacyShield,
  notificationsEnabled,
  onToggleNotifications,
  onManualRatchet,
  onSelectTheme,
  onRandomTheme,
  onRequestExit,
}) => {
  const currentTheme = M3E_THEMES[themeId] ?? M3E_THEMES.sage;

  return (
    <>
      {/* Compact Cipher Suite Tag */}
      <div className="m3e-subcard" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <span className="m3e-pill m3e-pill-primary">
            <IconShield size={13} />
            ML-KEM-1024 · X25519
          </span>
          <span className="mono" style={{ fontSize: '0.72rem', color: 'var(--md-on-surface-variant)' }}>
            {config.disconnectGraceSeconds === 0 ? '零宽限' : `${config.disconnectGraceSeconds}s 宽限`}
          </span>
        </div>
        <div className="mono" style={{ fontSize: '0.73rem', color: 'var(--md-on-surface-variant)' }}>
          XChaCha20-Poly1305 · PQ-Ratchet
        </div>
      </div>

      {/* SAS Fingerprint */}
      {stats.sas && (
        <div
          className="m3e-subcard"
          style={{
            background: sasVerified ? 'var(--md-primary-container)' : 'var(--md-surface-container)',
            color: sasVerified ? 'var(--md-on-primary-container)' : 'var(--md-on-surface)',
            display: 'flex',
            flexDirection: 'column',
            gap: 9,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
            <span style={{ fontSize: '0.82rem', fontWeight: 650 }}>安全码</span>
            {sasVerified && (
              <span
                className="m3e-pill m3e-pill-primary"
                style={{ background: 'var(--md-primary)', color: 'var(--md-on-primary)' }}
              >
                <IconCheck size={12} /> 已核对
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span className="sas-emojis" aria-label="安全码表情">
              {stats.sas.emojis.join(' ')}
            </span>
            <span className="mono" style={{ fontSize: '0.94rem', fontWeight: 700, letterSpacing: '0.06em' }}>
              {stats.sas.hexCode}
            </span>
          </div>
          <button
            type="button"
            className={`m3e-btn m3e-btn-sm ${sasVerified ? 'm3e-btn-surface' : 'm3e-btn-primary'}`}
            onClick={onToggleSasVerified}
          >
            <IconCheck size={14} />
            {sasVerified ? '取消标记' : '已核对一致'}
          </button>
        </div>
      )}

      {/* Telemetry & Manual Ratchet */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="telemetry-grid">
          <div className="telemetry-tile">
            <div className="telemetry-label">密钥纪元</div>
            <div className="telemetry-value mono">
              E{stats.sendEpoch} / E{stats.recvEpoch}
            </div>
          </div>
          <div className="telemetry-tile">
            <div className="telemetry-label">密钥轮换</div>
            <div className="telemetry-value mono">{stats.ratchetRotations} 次</div>
          </div>
          <div className="telemetry-tile">
            <div className="telemetry-label">密文帧</div>
            <div className="telemetry-value mono">
              ↑{stats.sendTotalCount} ↓{stats.recvTotalCount}
            </div>
          </div>
          <div className="telemetry-tile">
            <div className="telemetry-label">哑流量</div>
            <div className="telemetry-value mono">{chaffCount} 包</div>
          </div>
        </div>

        <button
          type="button"
          className="m3e-btn m3e-btn-tonal m3e-btn-sm"
          disabled={!stats.established}
          onClick={onManualRatchet}
        >
          <IconKey size={14} />
          轮换密钥
        </button>
      </div>

      {/* Concise Toggles */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        <div className="m3e-switch-row">
          <span style={{ fontSize: '0.85rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <IconWave size={15} />
            哑流量掩护
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={chaffEnabled}
            className={`m3e-switch ${chaffEnabled ? 'checked' : ''}`}
            onClick={onToggleChaff}
          />
        </div>

        <div className="m3e-switch-row">
          <span style={{ fontSize: '0.85rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <IconImage size={15} />
            图片去 EXIF
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={stripExif}
            className={`m3e-switch ${stripExif ? 'checked' : ''}`}
            onClick={onToggleStripExif}
          />
        </div>

        <div className="m3e-switch-row">
          <span style={{ fontSize: '0.85rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <IconBell size={15} />
            新消息通知
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={notificationsEnabled}
            className={`m3e-switch ${notificationsEnabled ? 'checked' : ''}`}
            onClick={onToggleNotifications}
          />
        </div>

        <div className="m3e-switch-row">
          <span style={{ fontSize: '0.85rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 7 }}>
            <IconEyeOff size={15} />
            切屏模糊
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={privacyShield}
            className={`m3e-switch ${privacyShield ? 'checked' : ''}`}
            onClick={onTogglePrivacyShield}
          />
        </div>
      </div>

      {/* Gradient Theme Picker (Admin live edit) */}
      {role === 'admin' && onSelectTheme && onRandomTheme ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
          <div className="field-label">
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconPalette size={14} />
              主题色
            </span>
            <button type="button" className="m3e-btn m3e-btn-surface m3e-btn-sm" onClick={onRandomTheme}>
              <IconRefresh size={13} />
              随机
            </button>
          </div>
          <ThemePicker value={themeId} onChange={onSelectTheme} columns={2} />
        </div>
      ) : (
        <div className="m3e-subcard" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontSize: '0.82rem', color: 'var(--md-on-surface-variant)' }}>当前主题</span>
          <span
            className="m3e-pill"
            style={{ backgroundImage: currentTheme.gradient, color: '#fff' }}
          >
            {currentTheme.name}
          </span>
        </div>
      )}

      <button
        type="button"
        className="m3e-btn m3e-btn-danger-solid"
        style={{ width: '100%', marginTop: 4 }}
        onClick={onRequestExit}
      >
        <IconFlame size={17} />
        退出并销毁
      </button>
    </>
  );
};
