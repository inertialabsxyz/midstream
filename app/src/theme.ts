// Light and dark theme. The choice is in localStorage. "system" follows the
// setting of the computer. A script in index.html sets the class before the
// first paint, so that the page does not flash in the wrong theme.
import { useEffect, useState } from 'react';

export type ThemeChoice = 'system' | 'light' | 'dark';

const KEY = 'midstream-app:theme';
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

export function readTheme(): ThemeChoice {
  const v = localStorage.getItem(KEY);
  return v === 'light' || v === 'dark' ? v : 'system';
}

const isDark = (c: ThemeChoice) => c === 'dark' || (c === 'system' && media().matches);

function apply(c: ThemeChoice): void {
  document.documentElement.classList.toggle('dark', isDark(c));
}

/** The theme choice, and a function to change it. Follows the computer while the choice is "system". */
export function useTheme(): { choice: ThemeChoice; dark: boolean; setChoice: (c: ThemeChoice) => void } {
  const [choice, setChoiceState] = useState(readTheme);
  const [dark, setDark] = useState(() => isDark(choice));
  useEffect(() => {
    apply(choice);
    setDark(isDark(choice));
    if (choice !== 'system') return;
    const m = media();
    const on = () => {
      apply('system');
      setDark(m.matches);
    };
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, [choice]);
  // Other components (and other tabs) that use this hook follow the change.
  useEffect(() => {
    const on = () => setChoiceState(readTheme());
    window.addEventListener('midstream-theme', on);
    window.addEventListener('storage', on);
    return () => {
      window.removeEventListener('midstream-theme', on);
      window.removeEventListener('storage', on);
    };
  }, []);
  const setChoice = (c: ThemeChoice) => {
    if (c === 'system') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, c);
    setChoiceState(c);
    window.dispatchEvent(new Event('midstream-theme'));
  };
  return { choice, dark, setChoice };
}
