import React, { useEffect } from 'react';
import { IconClose, IconDownload } from './Icons';

interface LightboxProps {
  src: string;
  name: string;
  onClose: () => void;
}

export const Lightbox: React.FC<LightboxProps> = ({ src, name, onClose }) => {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleDownload = () => {
    const a = document.createElement('a');
    a.href = src;
    a.download = name || 'encrypted-image';
    a.click();
  };

  return (
    <div className="lightbox-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="查看加密图片">
      <img
        src={src}
        alt={name}
        className="lightbox-img"
        onClick={(e) => e.stopPropagation()}
      />
      <div className="lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="m3e-btn m3e-btn-tonal m3e-btn-sm" onClick={handleDownload}>
          <IconDownload size={16} />
          保存到本地
        </button>
        <button type="button" className="m3e-btn m3e-btn-surface m3e-btn-sm" onClick={onClose}>
          <IconClose size={16} />
          关闭预览
        </button>
      </div>
    </div>
  );
};
