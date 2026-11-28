import { useEffect, useState } from 'react';
import { Alert, Button, Chip, Drawer, Group, MultiSelect, Radio, SegmentedControl, Select, Stack, Switch, Text, Textarea } from '@mantine/core';
import { useI18n } from '../i18n.jsx';
import {
  allowedPermissions, applyFix, candidates, draftIssues, draftRecords, emptyDraft, existingFilter, grantableBlocked, hasLimits,
  limitsAllowed, resourceKinds, tagResourceTypes,
} from '../model/grant-form.js';
import { resourceLabel, Term, useScrollLock } from './common.jsx';

/**
 * The grant form, used to add a grant to the scenario and to describe a proposed grant for GrantPermissions.
 * Invalid combinations stay in the draft, are explained next to the fields, and block submission.
 */
export function GrantDrawer({ opened, onClose, snapshot, mode = 'scenario', initial, onSubmit, onSaveToScenario, busy, submitIssues }) {
  const { t } = useI18n();
  const [draft, setDraft] = useState(() => initial ?? emptyDraft(snapshot.principals?.[0]?.id ?? ''));
  useEffect(() => {
    if (opened) setDraft(initial ?? emptyDraft(snapshot.principals?.[0]?.id ?? ''));
  }, [opened]); // eslint-disable-line react-hooks/exhaustive-deps
  useScrollLock(opened);
  const update = patch => setDraft(previous => ({ ...previous, ...patch }));
  const { issues, warnings } = draftIssues(draft, snapshot);
  const issueFor = field => issues.find(issue => issue.field === field);
  const warningFor = field => warnings.find(issue => issue.field === field);
  const permissions = allowedPermissions(draft, snapshot);
  const table = draft.kind === 'table' && (snapshot.resources ?? []).find(item => item.id === draft.resourceId);
  const columns = (table?.columns ?? []).map(column => column.name);
  const limitIssue = issueFor('limits');
  const limitsOpen = limitsAllowed(draft) || hasLimits(draft);
  const filters = (snapshot.filters ?? []).filter(item => item.tableId === draft.resourceId);
  const chosenFilter = existingFilter(draft, snapshot);
  const filterColumns = chosenFilter?.columns?.include ? t('app.grant.scopeInclude', { columns: chosenFilter.columns.include.join(', ') })
    : chosenFilter?.columns?.exclude ? t('app.grant.scopeExclude', { columns: chosenFilter.columns.exclude.join(', ') }) : t('app.grant.columnsAll');
  const blocked = grantableBlocked(draft, snapshot);
  const fixButtons = issue => issue?.fixes?.map(fix => (
    <Button key={fix} ml="xs" size="compact-xs" variant="default" onClick={() => setDraft(applyFix(draft, fix, snapshot))}>{t('app.grant.fix.' + fix)}</Button>
  ));

  const options = draft.kind === 'tagPolicy'
    ? (snapshot.expressions ?? []).map(item => ({ value: item.id, label: item.name ?? item.id }))
    : candidates(draft.kind, snapshot).map(item => ({ value: item.id, label: resourceLabel(snapshot, item.id) }));

  const fixLabel = fix => t('app.grant.fix.' + fix);
  const issueText = issue => issue && t(issue.code, issue.params);
  const submit = save => {
    if (issues.length) return;
    const records = draftRecords(draft, snapshot);
    (save ? onSaveToScenario : onSubmit)({ draft, records });
  };

  return (
    <Drawer opened={opened} onClose={onClose} position="right" size={480} lockScroll={false}
      title={t(mode === 'propose' ? 'app.grant.titlePropose' : 'app.grant.title')} classNames={{ body: 'drawer-body' }}>
      <Stack gap="lg">
        <Select label={t(mode === 'propose' ? 'app.grant.recipient' : 'app.grant.principal')} allowDeselect={false}
          data={(snapshot.principals ?? []).map(item => ({ value: item.id, label: item.name ?? item.id }))}
          value={draft.principalId || null} onChange={value => update({ principalId: value })} error={issueText(issueFor('principalId'))} />

        <div>
          <Text fw={600} size="sm" mb={6}>{t('app.grant.resource')}</Text>
          <SegmentedControl fullWidth size="xs" value={draft.kind} aria-label={t('app.grant.resourceKind')}
            onChange={kind => update({ kind, resourceId: '', expressionId: '' })}
            data={resourceKinds.map(kind => ({ value: kind, label: t('app.grant.kind.' + kind) }))} />
          <Select mt="xs" aria-label={t('app.grant.resource')} placeholder={t('app.grant.chooseResource')} data={options} allowDeselect={false}
            value={(draft.kind === 'tagPolicy' ? draft.expressionId : draft.resourceId) || null}
            onChange={value => update(draft.kind === 'tagPolicy' ? { expressionId: value } : { resourceId: value, columns: [], filterId: '' })}
            error={issueText(issueFor('resource'))} />
          {draft.kind === 'tagPolicy' && (
            <SegmentedControl mt="xs" fullWidth size="xs" value={draft.tagResourceType ?? 'table'} aria-label={t('app.grant.tagResourceType')}
              onChange={tagResourceType => update({ tagResourceType })}
              data={tagResourceTypes.map(value => ({ value, label: t('app.grant.tagMatches.' + value) }))} />
          )}
        </div>

        <div>
          <Text fw={600} size="sm" mb={6}>{t('app.grant.permissions')}</Text>
          <Chip.Group multiple value={draft.permissions} onChange={value => update({ permissions: value })}>
            <Group gap={6} role="group" aria-label={t('app.grant.permissions')}>
              {[...new Set([...permissions, ...draft.permissions])].map(permission => (
                <Chip key={permission} value={permission} size="sm" color={permissions.includes(permission) ? undefined : 'red'}>{permission}</Chip>
              ))}
            </Group>
          </Chip.Group>
          {issueFor('permissions') && <Text c="red.8" size="sm" mt={6}>{issueText(issueFor('permissions'))}
            {issueFor('permissions').fixes?.map(fix => <Button key={fix} ml="xs" size="compact-xs" variant="default" onClick={() => setDraft(applyFix(draft, fix, snapshot))}>{fixLabel(fix)}</Button>)}
          </Text>}
        </div>

        <div className={`limits${limitIssue ? ' limits-bad' : ''}${limitsOpen ? '' : ' limits-off'}`}>
          {!limitsOpen && <Text size="sm" c="dimmed">{t('app.grant.limitsOnlySelect')}</Text>}
          {limitIssue && (
            <Alert color="red" variant="light" role="alert" mb="sm">
              <Text size="sm">{issueText(limitIssue)}</Text>
              <Group gap="xs" mt="xs">{limitIssue.fixes.map(fix => <Button key={fix} size="compact-sm" variant="default" onClick={() => setDraft(applyFix(draft, fix, snapshot))}>{fixLabel(fix)}</Button>)}</Group>
            </Alert>
          )}
          {limitsOpen && (
            <Stack gap="md" className="limits-fields">
              <Radio.Group label={t('app.grant.columns')} value={draft.columnsMode} onChange={value => update({ columnsMode: value })}
                description={draft.rowsMode === 'existing' ? t('app.grant.columnsFromFilter') : undefined}>
                <Stack gap={6} mt={6}>
                  <Radio value="all" label={t('app.grant.columnsAll')} />
                  {/* An existing data filter brings its own columns, so the grant cannot add column limits of its own. */}
                  <Radio value="include" label={t('app.grant.columnsInclude')} disabled={draft.rowsMode === 'existing' && draft.columnsMode !== 'include'} />
                  <Radio value="exclude" label={t('app.grant.columnsExclude')} disabled={draft.rowsMode === 'existing' && draft.columnsMode !== 'exclude'} />
                </Stack>
              </Radio.Group>
              {draft.columnsMode !== 'all' && (
                <MultiSelect aria-label={t('app.grant.columnsPick')} placeholder={t('app.grant.columnsPick')} data={columns}
                  value={draft.columns} onChange={value => update({ columns: value })} error={issueText(issueFor('columns'))} />
              )}
              <Radio.Group label={<>{t('app.grant.rows')} <Term term="dataFilter" icon /></>} value={draft.rowsMode} onChange={value => update({ rowsMode: value })}>
                <Stack gap={6} mt={6}>
                  <Radio value="all" label={t('app.grant.rowsAll')} />
                  <Radio value="filter" label={t('app.grant.rowsFilter')} />
                  {filters.length > 0 && <Radio value="existing" label={t('app.grant.rowsExisting')} />}
                </Stack>
              </Radio.Group>
              {draft.rowsMode === 'filter' && (
                <Textarea aria-label={t('app.grant.predicate')} placeholder="region = 'US'" value={draft.predicate} autosize minRows={1}
                  onChange={event => update({ predicate: event.currentTarget.value })} classNames={{ input: 'code-input' }}
                  description={t(mode === 'propose' ? 'app.grant.predicateHintPropose' : 'app.grant.predicateHint')} error={issueText(issueFor('predicate'))} />
              )}
              {draft.rowsMode === 'existing' && (
                <Select aria-label={t('app.grant.filterPick')} data={filters.map(item => ({ value: item.id, label: `${item.id} · ${item.predicate ?? ''}` }))}
                  value={draft.filterId || null} onChange={value => update({ filterId: value })} error={issueText(issueFor('filterId'))} />
              )}
              {chosenFilter && (
                <Text size="sm" className="filter-scope">{t('app.grant.filterScope', { columns: filterColumns, rows: chosenFilter.predicate ?? t('app.grant.rowsAll') })}</Text>
              )}
              {issueFor('filterColumns') && (
                <Text c="red.8" size="sm" role="alert">{issueText(issueFor('filterColumns'))}{fixButtons(issueFor('filterColumns'))}</Text>
              )}
            </Stack>
          )}
        </div>

        <div>
          <Group gap={6}>
            <Switch label={t('app.grant.grantable')} checked={draft.grantable} disabled={blocked && !draft.grantable}
              onChange={event => update({ grantable: event.currentTarget.checked })} />
            <Term term="grantable" icon />
          </Group>
          {issueFor('grantable') && <Text c="red.8" size="sm" mt={6}>{issueText(issueFor('grantable'))}
            <Button ml="xs" size="compact-xs" variant="default" onClick={() => setDraft(applyFix(draft, 'noGrantable', snapshot))}>{fixLabel('noGrantable')}</Button></Text>}
          {warningFor('grantable') && <Text c="orange.9" size="sm" mt={6}>{t(warningFor('grantable').code)}</Text>}
        </div>

        {submitIssues}
      </Stack>
      <Group className="drawer-footer" justify="flex-end" gap="sm">
        {issues.length > 0 && <Text size="sm" c="red.8" mr="auto" aria-live="polite">{t('app.grant.blocked', { count: issues.length })}</Text>}
        <Button variant="default" onClick={onClose}>{t('app.cancel')}</Button>
        {mode === 'propose' && onSaveToScenario && <Button variant="default" disabled={issues.length > 0} onClick={() => submit(true)}>{t('app.grant.saveToScenario')}</Button>}
        <Button disabled={issues.length > 0} loading={busy} onClick={() => submit(false)}>{t(mode === 'propose' ? 'app.grant.usePropose' : 'app.grant.add')}</Button>
      </Group>
    </Drawer>
  );
}
