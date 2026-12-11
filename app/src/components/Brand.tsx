// The logo and the word mark "Midstream" (Outfit Medium).
//
// The logo green (#ACF80B) is very light: on the light background it has a
// contrast of only 1.2:1. Thus the light theme shows the mark in the deep
// green of the palette (midstream-icon-light.svg, 14:1), and the dark theme
// shows the green mark (midstream-icon-dark-…svg). CSS chooses the file, so
// the mark is correct before the theme script of React runs.
import { useTheme } from '../theme';

const ICON_DARK_THEME = `${import.meta.env.BASE_URL}midstream-icon-dark-midstream-icon-dark.svg`;
const ICON_LIGHT_THEME = `${import.meta.env.BASE_URL}midstream-icon-light.svg`;

export function Logo({ size = 32 }: { size?: number }) {
  return (
    <span className="inline-flex shrink-0" style={{ width: size, height: size }}>
      <img src={ICON_LIGHT_THEME} alt="" width={size} height={size} className="h-full w-full dark:hidden" />
      <img src={ICON_DARK_THEME} alt="" width={size} height={size} className="hidden h-full w-full dark:block" />
    </span>
  );
}

export function Wordmark({ className = '' }: { className?: string }) {
  return <span className={`font-brand font-medium tracking-tight ${className}`}>Midstream</span>;
}

/** Switches between the light and the dark theme. */
export function ThemeButton() {
  const { dark, setChoice } = useTheme();
  const label = dark ? 'Use the light theme' : 'Use the dark theme';
  return (
    <button
      type="button"
      className="flex h-8 w-8 items-center justify-center rounded-xl border border-moss-300 bg-white text-moss-700 hover:bg-moss-50"
      aria-label={label}
      title={label}
      onClick={() => setChoice(dark ? 'light' : 'dark')}
    >
      {dark ? (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
        </svg>
      )}
    </button>
  );
}
