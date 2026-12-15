// The theme before the first paint (src/theme.ts). A file, not an inline
// script, so that the Content-Security-Policy needs no 'unsafe-inline'.
try {
  var t = localStorage.getItem('midstream-app:theme');
  if (t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches))
    document.documentElement.classList.add('dark');
} catch (e) {}
