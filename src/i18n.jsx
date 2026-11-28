import { createContext, Fragment, useContext } from 'react';
import { msg, isDiagnostic } from '../site/diagnostics.mjs';
import { chooseLanguage, formatMessage, languages, messages } from '../site/i18n.mjs';

const storageKey = 'lf-sim-language';
const I18n = createContext(null);

export { languages };

export function initialLocale() {
  let saved;
  try { saved = localStorage.getItem(storageKey); } catch { saved = undefined; }
  return chooseLanguage(navigator.languages?.length ? navigator.languages : [navigator.language], saved);
}

export function rememberLocale(locale) {
  try { localStorage.setItem(storageKey, locale); } catch { /* The page still works without storage. */ }
}

export function I18nProvider({ locale, children }) {
  const t = (code, params = {}) => formatMessage(locale, msg(code, params));
  const tm = diagnostic => isDiagnostic(diagnostic) ? formatMessage(locale, diagnostic) : String(diagnostic ?? '');
  const has = code => Object.hasOwn(messages.en, code);
  /** Renders a whole-sentence template and puts React nodes where its {slots} are, so word order stays per language. */
  const sentence = (code, nodes) => {
    const template = messages[locale]?.[code] ?? messages.en[code] ?? code;
    return template.split(/(\{[A-Za-z][A-Za-z0-9]*\})/).map((part, index) => {
      const match = /^\{([A-Za-z][A-Za-z0-9]*)\}$/.exec(part);
      return <Fragment key={index}>{match ? nodes[match[1]] ?? part : part}</Fragment>;
    });
  };
  return <I18n.Provider value={{ locale, t, tm, has, sentence }}>{children}</I18n.Provider>;
}

export function useI18n() {
  return useContext(I18n);
}
