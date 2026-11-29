import { useEffect, useId, useRef, useState } from 'react';
import { ActionIcon, Alert, Anchor, Badge, Button, Group, Popover, Text, UnstyledButton } from '@mantine/core';
import { useI18n } from '../i18n.jsx';
import { docLinks, evidenceStatus, normalStatus } from '../model/evidence.js';

const tone = status => status === 'partial' ? 'partial' : normalStatus(status);

export function StatusBadge({ status, label, size = 'sm' }) {
  const { t } = useI18n();
  const value = tone(status);
  return <Badge className={`status-badge s-${value}`} variant="light" size={size} radius="xl">{label ?? t('app.status.' + value)}</Badge>;
}

export function StatusMark({ status }) {
  const { t } = useI18n();
  if (status === undefined) return <span className="status-mark s-note" aria-hidden="true">•</span>;
  const value = normalStatus(status);
  const symbol = { allow: '✓', deny: '✕', unknown: '?', notApplicable: '–' }[value];
  return <span className={`status-mark s-${value}`} role="img" aria-label={t('app.status.' + value)}>{symbol}</span>;
}

export function Dot({ status }) {
  return <span className={`dot s-${tone(status)}`} aria-hidden="true" />;
}

export function Issues({ issues, onClose, title }) {
  const { t, tm } = useI18n();
  return (
    <Alert className="issues" color="red" variant="light" role="alert" withCloseButton={!!onClose} onClose={onClose}
      closeButtonLabel={t('app.close')} title={title}>
      {issues.length === 1 ? tm(issues[0]) : <ul>{issues.map((issue, index) => <li key={index}>{tm(issue)}</li>)}</ul>}
    </Alert>
  );
}

export const termLinks = {
  dataFilter: 'https://docs.aws.amazon.com/lake-formation/latest/dg/data-filtering.html',
  lfTag: 'https://docs.aws.amazon.com/lake-formation/latest/dg/tag-based-access-control.html',
  grantable: 'https://docs.aws.amazon.com/lake-formation/latest/dg/granting-catalog-permissions.html',
};

/**
 * A term with a short definition. The trigger is its own button and the definition is a separate
 * non-modal popover (Mantine sets aria-expanded/aria-controls); Esc closes it and returns focus.
 * While it is open, Esc belongs to it alone: Mantine drawers and modals skip key events whose target carries
 * data-mantine-stop-propagation, so an enclosing drawer stays open with its draft. It closes as soon as focus
 * leaves both its button and the definition, so Esc in the next field belongs to the drawer again.
 */
export function Term({ term, children, icon = false }) {
  const { t } = useI18n();
  const [opened, setOpened] = useState(false);
  const id = useId();
  const trigger = useRef(null);
  const dropdown = useRef(null);
  const label = t(`app.term.${term}.name`);
  const own = opened ? 'true' : undefined;
  const close = event => {
    if (event.key !== 'Escape' || !opened) return;
    setOpened(false);
    trigger.current?.focus();
  };
  const leave = event => {
    const next = event.relatedTarget;
    if (next && (trigger.current?.contains(next) || dropdown.current?.contains(next))) return;
    if (next) setOpened(false);
  };
  const props = { ref: trigger, 'data-mantine-stop-propagation': own, onKeyDown: close, onBlur: leave, onClick: () => setOpened(value => !value) };
  return (
    <Popover opened={opened} onChange={setOpened} withArrow shadow="md" width={320} position="bottom-start" withinPortal={false}
      trapFocus={false} returnFocus closeOnEscape id={id}>
      <Popover.Target>
        {icon
          ? <ActionIcon variant="subtle" color="gray" size="sm" radius="xl" className="help-icon" aria-label={t('app.term.what', { term: label })} {...props}>?</ActionIcon>
          : <UnstyledButton className="term" {...props}>{children ?? label}</UnstyledButton>}
      </Popover.Target>
      <Popover.Dropdown ref={dropdown} className="term-pop" role="dialog" aria-label={label} data-mantine-stop-propagation="true" onBlur={leave}>
        <Text size="sm">{t(`app.term.${term}.def`)}</Text>
        {termLinks[term] && <Anchor href={termLinks[term]} target="_blank" rel="noopener noreferrer" size="sm" mt={6} display="inline-block"
          data-mantine-stop-propagation="true">{t('app.awsDocs')}</Anchor>}
      </Popover.Dropdown>
    </Popover>
  );
}

/** The diagnostics behind a decision, as plain sentences with rule numbers, records and AWS links. */
export function EvidenceList({ evidence, max = 40 }) {
  const { t, tm } = useI18n();
  const [all, setAll] = useState(false);
  if (!evidence?.length) return null;
  const shown = all ? evidence : evidence.slice(0, max);
  return (
    <div>
      <ul className="evidence">
        {shown.map((item, index) => (
          <li key={item.id ?? index}>
            <StatusMark status={evidenceStatus(item) ?? (item?.kind === 'missingEvidence' ? 'unknown' : undefined)} />
            <div>
              <div>{tm(item)}</div>
              {(item.records?.length > 0 || docLinks([item]).length > 0) && (
                <Group gap={6} mt={4} wrap="wrap">
                  {(item.records ?? []).map(record => <code className="rec" key={record}>{record}</code>)}
                  {docLinks([item]).map(link => <Anchor key={link.url} href={link.url} target="_blank" rel="noopener noreferrer" size="xs">{t('app.awsDocs')}</Anchor>)}
                </Group>
              )}
            </div>
            {item.rule && <span className="rule">{item.rule}</span>}
          </li>
        ))}
      </ul>
      {evidence.length > max && !all && <Button variant="subtle" size="xs" onClick={() => setAll(true)}>{t('app.showAll', { count: evidence.length })}</Button>}
    </div>
  );
}

export function resourceLabel(snapshot, id) {
  const item = (snapshot.resources ?? []).find(entry => entry.id === id);
  if (!item) return id;
  const parent = (snapshot.resources ?? []).find(entry => entry.id === item.parentId);
  return ['table', 'view'].includes(item.type) && parent?.type === 'database' ? `${parent.name}.${item.name}` : item.name ?? item.id;
}

export function principalLabel(snapshot, id) {
  const item = (snapshot.principals ?? []).find(entry => entry.id === id);
  return item?.name ?? id;
}

/**
 * Mantine's own scroll lock injects a <style> element, which the page CSP blocks, so drawers and modals
 * run with lockScroll={false} and this hook toggles a class from the static stylesheet instead.
 */
let locks = 0;
export function useScrollLock(active) {
  useEffect(() => {
    if (!active) return undefined;
    locks++;
    document.documentElement.classList.add('scroll-locked');
    return () => {
      locks--;
      if (!locks) document.documentElement.classList.remove('scroll-locked');
    };
  }, [active]);
}
