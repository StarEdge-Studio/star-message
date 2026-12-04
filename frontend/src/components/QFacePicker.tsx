import React, { useEffect, useRef } from 'react';
import { QFACE_LIST, type QFaceDef } from '../qface/registry';
import { FloatingScrollbar } from './FloatingScrollbar';

interface QFacePickerProps {
  open: boolean;
  onSelect: (face: QFaceDef) => void;
  onClose: () => void;
}

export const QFacePicker: React.FC<QFacePickerProps> = ({ open, onSelect, onClose }) => {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (panelRef.current && target && !panelRef.current.contains(target)) {
        // Ignore clicks on the toggle button itself (handled by button's onClick).
        if (target instanceof Element && target.closest('[data-qface-toggle="1"]')) return;
        onClose();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div ref={panelRef} className="qface-picker scroll-area-shell" role="dialog" aria-label="表情面板">
      <div ref={scrollRef} className="qface-picker-scroll custom-scroll-hide">
        <div className="qface-picker-grid">
          {QFACE_LIST.map((face) => (
            <button
              key={face.id}
              type="button"
              className="qface-cell"
              title={`${face.name}  /${face.code}`}
              aria-label={`${face.name} /${face.code}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onSelect(face)}
            >
              <img src={face.url} alt={face.name} loading="lazy" className="qface-cell-img" />
              <span className="qface-cell-name">{face.name}</span>
            </button>
          ))}
        </div>
      </div>
      <FloatingScrollbar scrollRef={scrollRef} />
    </div>
  );
};
