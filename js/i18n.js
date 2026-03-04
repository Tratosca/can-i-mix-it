/**
 * CAN I MIX IT? - Internationalization Module
 *
 * Best-practice web i18n:
 * - One JSON file per locale in /locales/
 * - Async loading with in-memory cache
 * - Dot-notation keys (e.g. "cards.spectrum")
 * - Fallback chain: current locale → default locale → raw key
 * - Interpolation via {placeholder} syntax
 */

const SUPPORTED_LOCALES = ['en', 'fr'];
const DEFAULT_LOCALE = 'en';
const STORAGE_KEY = 'cimi-lang';

/** @type {Record<string, object>} */
const cache = {};

/** @type {string} */
let currentLocale = DEFAULT_LOCALE;

/** @type {Array<() => void>} */
const listeners = [];

/**
 * Load a locale JSON file and cache it.
 * @param {string} locale
 * @returns {Promise<object>}
 */
async function loadLocale(locale) {
    if (cache[locale]) return cache[locale];
    const resp = await fetch(`locales/${locale}.json`);
    if (!resp.ok) throw new Error(`Failed to load locale: ${locale}`);
    cache[locale] = await resp.json();
    return cache[locale];
}

/**
 * Resolve a dot-notation key from a nested object.
 * @param {object} obj
 * @param {string} key - e.g. "cards.spectrum"
 * @returns {string|undefined}
 */
function resolve(obj, key) {
    const parts = key.split('.');
    let cur = obj;
    for (const p of parts) {
        if (cur == null || typeof cur !== 'object') return undefined;
        cur = cur[p];
    }
    return typeof cur === 'string' ? cur : undefined;
}

/**
 * Translate a key with optional interpolation.
 *
 * @param {string} key - Dot-notation key, e.g. "fields.upsampling"
 * @param {Record<string, string|number>} [params] - Interpolation values
 * @returns {string}
 *
 * @example
 * t('fields.upsamplingDetected', { ratio: 0.75 })
 * // → "Detected (ratio: 0.75)"
 */
export function t(key, params) {
    let val = resolve(cache[currentLocale], key)
           || resolve(cache[DEFAULT_LOCALE], key)
           || key;
    if (params) {
        for (const [k, v] of Object.entries(params)) {
            val = val.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
        }
    }
    return val;
}

/**
 * Get the current locale code.
 * @returns {string}
 */
export function getLocale() {
    return currentLocale;
}

/**
 * Get the list of supported locale codes.
 * @returns {string[]}
 */
export function getSupportedLocales() {
    return [...SUPPORTED_LOCALES];
}

/**
 * Switch to a different locale. Loads the JSON if not cached.
 * Notifies all registered listeners after switching.
 * @param {string} locale
 * @returns {Promise<void>}
 */
export async function setLocale(locale) {
    if (!SUPPORTED_LOCALES.includes(locale)) {
        console.warn(`Unsupported locale "${locale}", falling back to "${DEFAULT_LOCALE}"`);
        locale = DEFAULT_LOCALE;
    }
    await loadLocale(locale);
    currentLocale = locale;
    localStorage.setItem(STORAGE_KEY, locale);
    for (const fn of listeners) fn();
}

/**
 * Register a callback invoked whenever the locale changes.
 * @param {() => void} fn
 */
export function onLocaleChange(fn) {
    listeners.push(fn);
}

/**
 * Initialize i18n: load saved locale (or default) + fallback locale.
 * Must be called (and awaited) before any t() call.
 * @returns {Promise<void>}
 */
export async function initI18n() {
    const saved = localStorage.getItem(STORAGE_KEY);
    let locale;
    if (saved && SUPPORTED_LOCALES.includes(saved)) {
        locale = saved;
    } else {
        const browserLangs = navigator.languages?.length ? navigator.languages : [navigator.language];
        locale = browserLangs.map(l => l.split('-')[0]).find(l => SUPPORTED_LOCALES.includes(l)) ?? DEFAULT_LOCALE;
    }
    // Always load default locale as fallback
    await loadLocale(DEFAULT_LOCALE);
    if (locale !== DEFAULT_LOCALE) await loadLocale(locale);
    currentLocale = locale;
}
