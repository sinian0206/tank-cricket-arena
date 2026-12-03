/**
 * @fileoverview Tri-state theme controller (`auto` -> `dark` -> `light`) with
 * `localStorage` persistence, `document.documentElement` attribute sync, and button UI labels.
 */

const THEME_STORAGE_KEY = 'tca_theme_pref_v1';
const THEME_MODES = ['auto', 'dark', 'light'];

const THEME_META = Object.freeze({
  auto: {
    text: '主题: 自动',
    title: '切换配色主题（当前：跟随系统，点击切至深色）',
    colorScheme: 'light dark',
  },
  dark: {
    text: '主题: 深色',
    title: '切换配色主题（当前：深色模式，点击切至浅色）',
    colorScheme: 'dark',
  },
  light: {
    text: '主题: 浅色',
    title: '切换配色主题（当前：浅色模式，点击切至自动）',
    colorScheme: 'light',
  },
});

/**
 * Normalizes any theme input to `'auto' | 'dark' | 'light'`.
 *
 * @param {unknown} mode
 * @returns {'auto' | 'dark' | 'light'}
 */
function normalizeThemeMode(mode) {
  if (mode === 'dark' || mode === 'light' || mode === 'auto') {
    return mode;
  }
  return 'auto';
}

function readStoredTheme() {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function') {
      return normalizeThemeMode(localStorage.getItem(THEME_STORAGE_KEY));
    }
  } catch {
    // Ignore storage access errors in restricted contexts.
  }
  return 'auto';
}

function persistTheme(mode) {
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      localStorage.setItem(THEME_STORAGE_KEY, mode);
    }
  } catch {
    // Ignore storage quota / privacy mode errors.
  }
}

/**
 * Applies theme mode to `document.documentElement` and updates the toggle button.
 *
 * @param {'auto' | 'dark' | 'light'} mode
 * @param {HTMLButtonElement | HTMLElement | null | undefined} buttonEl
 */
function applyThemeMode(mode, buttonEl) {
  const meta = THEME_META[mode] || THEME_META.auto;

  if (typeof document !== 'undefined' && document.documentElement) {
    const root = document.documentElement;
    if (root.dataset) {
      if (mode === 'auto') {
        delete root.dataset.theme;
      } else {
        root.dataset.theme = mode;
      }
    } else if (typeof root.setAttribute === 'function') {
      if (mode === 'auto') {
        root.removeAttribute?.('data-theme');
      } else {
        root.setAttribute('data-theme', mode);
      }
    }

    if (root.style) {
      root.style.colorScheme = meta.colorScheme;
    }

    if (typeof CustomEvent === 'function' && typeof root.dispatchEvent === 'function') {
      root.dispatchEvent(new CustomEvent('tca-theme-change', { detail: { mode } }));
    }
  }

  if (buttonEl) {
    buttonEl.textContent = meta.text;
    buttonEl.title = meta.title;
    if (buttonEl.dataset) {
      buttonEl.dataset.themeMode = mode;
    }
    buttonEl.setAttribute?.('aria-label', meta.title);
  }
}

/**
 * Initializes the tri-state theme toggle (`auto` -> `dark` -> `light`).
 *
 * @param {HTMLButtonElement | HTMLElement | null | undefined} [buttonEl]
 * @returns {{
 *   getTheme: () => 'auto' | 'dark' | 'light',
 *   setTheme: (mode: string) => 'auto' | 'dark' | 'light',
 *   cycleTheme: () => 'auto' | 'dark' | 'light'
 * }}
 */
export function initThemeToggle(buttonEl) {
  let currentTheme = readStoredTheme();
  applyThemeMode(currentTheme, buttonEl);

  function setTheme(mode) {
    currentTheme = normalizeThemeMode(mode);
    persistTheme(currentTheme);
    applyThemeMode(currentTheme, buttonEl);
    return currentTheme;
  }

  function cycleTheme() {
    const idx = THEME_MODES.indexOf(currentTheme);
    const nextMode = THEME_MODES[(idx + 1) % THEME_MODES.length];
    return setTheme(nextMode);
  }

  if (buttonEl && typeof buttonEl.addEventListener === 'function') {
    buttonEl.addEventListener('click', cycleTheme);
  }

  return {
    getTheme: () => currentTheme,
    setTheme,
    cycleTheme,
  };
}
