import { isDiagnostic } from './diagnostics.mjs';
import ui from './messages-ui.mjs';
import grants from './messages-grants.mjs';
import operations from './messages-operations.mjs';
import rows from './messages-rows.mjs';
import app from './messages-app.mjs';

export const languages = [
  { code: 'zh-CN', label: '简体中文' },
  { code: 'en', label: 'English' },
  { code: 'ja', label: '日本語' },
];

const groups = [ui, grants, operations, rows, app];
export const messages = Object.fromEntries(languages.map(({ code }, index) => [
  code, Object.fromEntries(groups.flatMap(group => Object.entries(group).map(([key, strings]) => [key, strings[index]]))),
]));

export function chooseLanguage(preferences = [], saved) {
  if (Object.hasOwn(messages, saved)) return saved;
  for (const preference of preferences) {
    const base = preference?.toLowerCase().split(/[-_]/)[0];
    if (base === 'zh') return 'zh-CN';
    if (base === 'ja' || base === 'en') return base;
  }
  return 'en';
}

export function formatMessage(locale, { code, params }) {
  const dictionary = Object.hasOwn(messages, locale) ? messages[locale] : messages.en;
  const template = Object.hasOwn(dictionary, code) ? dictionary[code] : dictionary['ui.error.unexpected'];
  return template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (placeholder, key) => {
    const value = params[key];
    if (isDiagnostic(value)) return formatMessage(locale, value);
    return value == null ? placeholder : String(value);
  });
}
