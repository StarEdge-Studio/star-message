import React from 'react';
import { type ColorMode, type ThemeId } from '../theme/palettes';
import { BrandLogo } from './BrandLogo';
import { IconLock, IconMoon, IconSun } from './Icons';

interface InviteLandingProps {
  themeId: ThemeId;
  colorMode: ColorMode;
  onToggleColorMode: () => void;
  joining: boolean;
  error: string | null;
  onConfirmJoin: () => void;
}

export const InviteLanding: React.FC<InviteLandingProps> = ({
  colorMode,
  onToggleColorMode,
  joining,
  error,
  onConfirmJoin,
}) => {
  return (
    <div className="m3e-backdrop center-shell">
      <div style={{ position: 'fixed', top: 16, right: 16 }}>
        <button
          type="button"
          className="m3e-icon-btn"
          onClick={onToggleColorMode}
          aria-label="切换明暗主题"
        >
          {colorMode === 'dark' ? <IconSun size={18} /> : <IconMoon size={18} />}
        </button>
      </div>

      <div className="center-card m3e-card-elevated">
        <div style={{ marginBottom: 18 }}>
          <BrandLogo size={52} />
        </div>

        <h1 className="display-title">加入临时对话</h1>
        <p className="subtitle" style={{ marginBottom: 22 }}>
          链接仅允许打开一次，确认加入后立即失效。
        </p>

        {error && (
          <div
            className="m3e-subcard"
            style={{
              background: 'var(--md-error-container)',
              color: 'var(--md-on-error-container)',
              marginBottom: 16,
              fontSize: '0.88rem',
              fontWeight: 550,
            }}
          >
            {error}
          </div>
        )}

        <button
          type="button"
          className="m3e-btn m3e-btn-primary m3e-btn-lg"
          style={{ width: '100%' }}
          disabled={joining}
          onClick={onConfirmJoin}
        >
          <IconLock size={18} />
          {joining ? '正在连接…' : '加入对话'}
        </button>
      </div>
    </div>
  );
};
