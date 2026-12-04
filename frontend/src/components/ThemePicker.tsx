import React from 'react';
import { THEME_LIST, type ThemeId } from '../theme/palettes';
import { IconCheck } from './Icons';

interface ThemePickerProps {
  value: ThemeId;
  onChange: (id: ThemeId) => void;
  columns?: 2 | 3;
}

export const ThemePicker: React.FC<ThemePickerProps> = ({ value, onChange, columns = 3 }) => {
  return (
    <div
      className="swatch-grid"
      style={columns === 2 ? { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' } : undefined}
    >
      {THEME_LIST.map((preset) => {
        const selected = value === preset.id;
        return (
          <button
            key={preset.id}
            type="button"
            className={`swatch-gradient-btn ${selected ? 'selected' : ''}`}
            style={{ backgroundImage: preset.gradient }}
            onClick={() => onChange(preset.id)}
            aria-pressed={selected}
          >
            {selected && (
              <span className="swatch-check" aria-hidden="true">
                <IconCheck size={12} />
              </span>
            )}
            <span className="swatch-gradient-name">{preset.name}</span>
          </button>
        );
      })}
    </div>
  );
};
