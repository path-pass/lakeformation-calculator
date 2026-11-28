import '@mantine/core/styles.css';
import 'virtual:mantine-static.css';
import './app.css';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MantineProvider } from '@mantine/core';
import { theme } from './theme.js';
import { I18nProvider, initialLocale, rememberLocale, useI18n } from './i18n.jsx';
import { App } from './App.jsx';

function Title() {
  const { t } = useI18n();
  useEffect(() => { document.title = t('ui.title'); }, [t]);
  return null;
}

function Root() {
  const [locale, setLocale] = useState(initialLocale);
  useEffect(() => { document.documentElement.lang = locale; }, [locale]);
  const change = next => { setLocale(next); rememberLocale(next); };
  return (
    // Theme variables and breakpoint classes come from the build-time stylesheet, so no runtime <style> is injected.
    <MantineProvider theme={theme} withCssVariables={false} withGlobalClasses={false}>
      <I18nProvider locale={locale}>
        <Title />
        <App locale={locale} onLocale={change} />
      </I18nProvider>
    </MantineProvider>
  );
}

createRoot(document.getElementById('root')).render(<StrictMode><Root /></StrictMode>);
