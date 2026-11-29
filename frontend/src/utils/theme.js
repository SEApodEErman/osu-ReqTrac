export const SYSTEM_THEME_QUERY = '(prefers-color-scheme: light)';

// Vite also inlines this resolver into the first-paint script.
export function resolveTheme(preference, prefersLight) {
  if (preference === 'light' || preference === 'dark') return preference;
  return prefersLight ? 'light' : 'dark';
}
