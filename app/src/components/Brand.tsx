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
/** The source code of midstream. */
export const REPOSITORY_URL = 'https://github.com/inertialabsxyz/midstream';

/** A link to the GitHub repository, with the GitHub mark. It opens in a new tab. */
export function GitHubLink() {
  const label = 'Source code on GitHub';
  return (
    <a
      href={REPOSITORY_URL}
      target="_blank"
      rel="noopener noreferrer"
      className="flex h-8 w-8 items-center justify-center rounded-xl border border-moss-300 bg-white text-moss-700 hover:bg-moss-50"
      aria-label={label}
      title={label}
    >
      <svg viewBox="0 0 16 16" width="16" height="16" fill="currentColor" aria-hidden>
        <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z" />
      </svg>
    </a>
  );
}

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
