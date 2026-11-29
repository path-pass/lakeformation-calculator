import { ActionIcon, Menu, SegmentedControl, UnstyledButton } from '@mantine/core';
import { useI18n, languages } from '../i18n.jsx';

const pages = ['scenario', 'ask', 'answer'];

function Logo() {
  return (
    <svg width="26" height="26" viewBox="0 0 26 26" aria-hidden="true">
      <rect width="26" height="26" rx="7" fill="#0c6e7f" />
      <rect x="6" y="7" width="4" height="4" rx="1" fill="#fff" /><rect x="11" y="7" width="4" height="4" rx="1" fill="#fff" />
      <rect x="16" y="7" width="4" height="4" rx="1" fill="#fff" opacity=".35" /><rect x="6" y="12" width="4" height="4" rx="1" fill="#fff" />
      <rect x="11" y="12" width="4" height="4" rx="1" fill="#fff" opacity=".35" /><rect x="16" y="12" width="4" height="4" rx="1" fill="#fff" opacity=".35" />
      <path d="M5 20c2.5-1.6 4.5-1.6 7 0s4.5 1.6 9 0" stroke="#9fe0e8" strokeWidth="1.6" fill="none" />
    </svg>
  );
}

/** Steps are buttons at every width; "Answer" is enabled only while an answer for the current scenario and question exists. */
export function TopBar({ page, onStep, canOpenAnswer, locale, onLocale, menu }) {
  const { t } = useI18n();
  const current = pages.indexOf(page);
  return (
    <header className="topbar">
      <div className="brand"><Logo /><span>Lake Formation <span className="brand-rest">{t('app.brandRest')}</span></span></div>
      <nav className="steps" aria-label={t('app.steps')}>
        {pages.map((name, index) => (
          <UnstyledButton key={name} className={`step${index === current ? ' on' : ''}${index < current ? ' done' : ''}`}
            aria-current={index === current ? 'step' : undefined} disabled={name === 'answer' && !canOpenAnswer}
            onClick={() => onStep(name)}>
            <span className="n" aria-hidden="true">{index + 1}</span>{t('app.step.' + name)}
          </UnstyledButton>
        ))}
      </nav>
      <div className="tools">
        <SegmentedControl size="xs" value={locale} onChange={onLocale} aria-label={t('app.language')}
          data={languages.map(({ code }) => ({ value: code, label: { 'zh-CN': '中', en: 'EN', ja: '日' }[code] }))} />
        <Menu position="bottom-end" width={250} shadow="md">
          <Menu.Target>
            <ActionIcon variant="default" size="lg" aria-label={t('app.menu.label')}>
              <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><circle cx="3" cy="8" r="1.5" fill="currentColor" /><circle cx="8" cy="8" r="1.5" fill="currentColor" /><circle cx="13" cy="8" r="1.5" fill="currentColor" /></svg>
            </ActionIcon>
          </Menu.Target>
          <Menu.Dropdown>
            <Menu.Label>{t('app.menu.scenario')}</Menu.Label>
            <Menu.Item onClick={menu.loadExample}>{t('app.menu.loadExample')}</Menu.Item>
            <Menu.Item onClick={menu.newBlank}>{t('app.menu.newBlank')}</Menu.Item>
            <Menu.Divider />
            <Menu.Label>{t('app.menu.json')}</Menu.Label>
            <Menu.Item onClick={menu.importJson}>{t('app.menu.importJson')}</Menu.Item>
            <Menu.Item onClick={menu.editJson}>{t('app.menu.editJson')}</Menu.Item>
            <Menu.Item onClick={menu.exportScenario}>{t('app.menu.exportScenario')}</Menu.Item>
            <Menu.Item onClick={menu.exportResult} disabled={!menu.canExportResult}>{t('app.menu.exportResult')}</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      </div>
      <nav className="msteps" aria-label={t('app.steps')}>
        {pages.map((name, index) => (
          <UnstyledButton key={name} className={`mstep${index === current ? ' on' : ''}`} aria-current={index === current ? 'step' : undefined}
            disabled={name === 'answer' && !canOpenAnswer} onClick={() => onStep(name)}>
            {index + 1} {t('app.step.' + name)}
          </UnstyledButton>
        ))}
      </nav>
    </header>
  );
}
