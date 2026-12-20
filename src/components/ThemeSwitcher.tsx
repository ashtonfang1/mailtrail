import { THEMES, type ThemeKey } from '../hooks/useTheme';

export function ThemeSwitcher({
  theme,
  onChoose,
  compact = false
}: {
  theme: ThemeKey;
  onChoose: (theme: ThemeKey) => void;
  compact?: boolean;
}) {
  return (
    <fieldset className={`theme-switcher ${compact ? 'is-compact' : ''}`}>
      <legend className="sr-only">Color theme</legend>
      {THEMES.map((option) => (
        <button
          key={option.key}
          type="button"
          className={`theme-option ${theme === option.key ? 'is-active' : ''}`}
          onClick={() => onChoose(option.key)}
          aria-pressed={theme === option.key}
          title={`${option.label} theme`}
        >
          <span className="theme-swatch" aria-hidden="true">
            {option.swatch.map((color) => (
              <span key={color} style={{ backgroundColor: color }} />
            ))}
          </span>
          <span className="theme-label">{option.label}</span>
        </button>
      ))}
    </fieldset>
  );
}
