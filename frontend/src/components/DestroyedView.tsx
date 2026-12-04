import React from 'react';
import { IconFlame } from './Icons';

interface DestroyedViewProps {
  reason: string;
  onClose?: () => void;
}

const REASON_COPY: Record<string, { title: string; detail: string }> = {
  peer_exit: {
    title: '对话已销毁',
    detail: '会话已结束，所有密钥与本地数据已清零。',
  },
  idle_timeout: {
    title: '超时已销毁',
    detail: '保留期内无新消息，对话与数据已自动清除。',
  },
  peer_disconnected: {
    title: '连接已断开',
    detail: '超出断线宽限，会话数据已清除。',
  },
  admin_revoked: {
    title: '对话已撤销',
    detail: '发起方已结束此会话并清除全部数据。',
  },
  handshake_failed: {
    title: '密钥校验失败',
    detail: '握手未通过，已中止连接并清零密钥。',
  },
  server_shutdown: {
    title: '服务已停止',
    detail: '内存会话已全部清除。',
  },
};

export const DestroyedView: React.FC<DestroyedViewProps> = ({ reason, onClose }) => {
  const info = REASON_COPY[reason] ?? {
    title: '对话已销毁',
    detail: '所有密钥与临时数据已清零。',
  };

  return (
    <div className="m3e-backdrop center-shell">
      <div className="center-card m3e-card-elevated">
        <div className="hero-emblem danger">
          <IconFlame size={26} />
        </div>
        <h1 className="display-title">{info.title}</h1>
        <p className="subtitle" style={{ marginBottom: onClose ? 22 : 0 }}>
          {info.detail}
        </p>

        {onClose && (
          <button
            type="button"
            className="m3e-btn m3e-btn-primary m3e-btn-lg"
            style={{ width: '100%' }}
            onClick={onClose}
          >
            关闭
          </button>
        )}
      </div>
    </div>
  );
};
