import { useState } from 'react';
import { Alert, Button, Group, MultiSelect, SegmentedControl, Select, Text, Textarea, TextInput, UnstyledButton } from '@mantine/core';
import { useI18n } from '../i18n.jsx';
import { defaultQuestion, operationGroups, operationSpec, reviseQuestion, shareTypes, targetColumns } from '../model/question.js';
import { savedProposalDraft } from '../model/grant-form.js';
import { Issues, resourceLabel, principalLabel } from './common.jsx';
import { issuesOf } from '../work.js';
import { GrantDrawer } from './GrantDrawer.jsx';

const tableTypes = ['table', 'view'];

function usePrincipalOptions(snapshot) {
  const { t, has } = useI18n();
  return (snapshot.principals ?? []).map(item => ({
    value: item.id, label: item.name ?? item.id,
    description: has('ui.type.' + item.type) ? t('ui.type.' + item.type) : item.type,
  }));
}

function resourceOptions(snapshot, types, t, has) {
  const resources = snapshot.resources ?? [];
  const groups = new Map();
  for (const item of resources.filter(entry => types.includes(entry.type))) {
    const parent = resources.find(entry => entry.id === item.parentId);
    const group = parent ? parent.name ?? parent.id : (has('ui.type.' + item.type) ? t('ui.type.' + item.type) : item.type);
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push({ value: item.id, label: resourceLabel(snapshot, item.id) });
  }
  return [...groups].map(([group, items]) => ({ group, items }));
}

/** A slot whose saved value no longer exists keeps showing it, marked as deleted, instead of silently switching. */
function withMissing(options, id, problem, t) {
  if (!id || !problem || problem.problem !== 'deleted') return options;
  return [{ group: t('app.ask.deletedGroup'), items: [{ value: id, label: t('app.ask.deleted', { name: id }), disabled: true }] }, ...options];
}

const renderOption = ({ option }) => (
  <div className="opt"><span>{option.label}</span>{option.description && <span className="opt-desc">{option.description}</span>}</div>
);

// Where in the scenario editor a deleted record can be restored.
const restoreSection = { principals: 'principals', resources: 'resources', expressions: 'lfTags', filters: 'filters' };

export function AskPage({ scenario, question, setQuestion, problems, onAnswer, onEditScenario, onLoadExample, writeGroup, writing }) {
  const { t, has, sentence } = useI18n();
  const { snapshot } = scenario;
  const [moreOpen, setMoreOpen] = useState(false);
  const [grantOpen, setGrantOpen] = useState(false);
  const [saveIssues, setSaveIssues] = useState(undefined);
  const principals = usePrincipalOptions(snapshot);
  const problemOf = slot => problems.find(item => item.slot === slot);
  // Slot edits go through reviseQuestion, which drops observations that belonged to the previous request.
  const set = patch => setQuestion(previous => reviseQuestion(previous, { ...previous, ...patch }));
  const setOp = patch => setQuestion(previous => reviseQuestion(previous, { ...previous, op: { ...previous.op, ...patch } }));
  const counts = {
    principals: snapshot.principals?.length ?? 0,
    tables: (snapshot.resources ?? []).filter(item => tableTypes.includes(item.type)).length,
    grants: snapshot.grants?.length ?? 0,
  };
  const blank = counts.principals === 0 || counts.tables === 0;
  const spec = operationSpec[question.op.type] ?? operationSpec.custom;

  const slotSelect = (slot, props) => {
    const problem = problemOf(slot);
    return (
      <Select className={`slot${problem ? ' slot-bad' : ''}`} aria-label={t('app.slot.' + slot)} placeholder={t('app.slot.choose.' + slot)}
        searchable={false} allowDeselect={false} comboboxProps={{ width: 'max-content', position: 'bottom-start' }}
        error={problem ? true : undefined} renderOption={renderOption} {...props} />
    );
  };

  const principalSlot = slotSelect('principal', {
    data: withMissing(principals.length ? [{ group: t('app.slot.principal'), items: principals }] : [], question.principalId, problemOf('principal'), t),
    value: question.principalId || null, onChange: value => set({ principalId: value }),
  });
  const tableSlot = slotSelect('table', {
    data: withMissing(resourceOptions(snapshot, tableTypes, t, has), question.tableId, problemOf('table'), t),
    value: question.tableId || null, onChange: value => set({ tableId: value }),
  });
  const databaseSlot = slotSelect('database', {
    data: [{ value: '', label: t('app.slot.allResources') }, ...resourceOptions(snapshot, ['database'], t, has).flatMap(group => group.items)],
    value: question.databaseId ?? '', onChange: value => set({ databaseId: value ?? '' }),
  });
  const operationSlot = slotSelect('operation', {
    data: operationGroups.map(group => ({
      group: t('app.op.group.' + group.id),
      items: group.ops.map(type => ({ value: type, label: t('ui.ops.' + type), description: t('app.op.hint.' + (operationSpec[type]?.template ?? 'custom')) })),
    })),
    value: question.op.type,
    onChange: value => {
      setOp({ type: value, targetId: '', columns: [], proposedGrant: undefined });
      if (operationSpec[value]?.json) setMoreOpen(true);
    },
    comboboxProps: { width: 560, position: 'bottom-start' },
    maxDropdownHeight: 460,
  });
  const targetSlot = spec.target && slotSelect('target', {
    data: withMissing([...(spec.optionalTarget ? [{ group: '', items: [{ value: '', label: t('app.slot.anyCatalog') }] }] : []),
      ...resourceOptions(snapshot, spec.target, t, has)], question.op.targetId, problemOf('target'), t),
    value: question.op.targetId ?? '', onChange: value => setOp({ targetId: value ?? '', columns: [] }),
  });
  const columnsSlot = spec.columns && (
    <MultiSelect className="slot slot-multi" aria-label={t('app.slot.columns')} placeholder={t('app.slot.choose.columns')}
      data={targetColumns(snapshot, question.op.targetId)} value={question.op.columns ?? []} onChange={value => setOp({ columns: value })} clearable={false}
      comboboxProps={{ width: 'max-content', position: 'bottom-start' }} />
  );
  const pathSlot = spec.path && (
    <TextInput className={`slot slot-text${problemOf('path') ? ' slot-bad' : ''}`} aria-label={t('app.slot.path')} placeholder="s3://bucket/path"
      value={question.op.path} onChange={event => setOp({ path: event.currentTarget.value })} />
  );
  const shareSlot = spec.shareType && slotSelect('shareType', {
    data: shareTypes.map(value => ({ value, label: t('app.share.' + value) })),
    value: question.op.shareType ?? 'LOCAL', onChange: value => setOp({ shareType: value }),
  });
  const grantBroken = ['proposedGrant', 'recipient', 'grantResource', 'grantExpression', 'grantFilter'].some(slot => problemOf(slot));
  const grantSlot = spec.proposedGrant && (
    <UnstyledButton className={`slot slot-button${grantBroken ? ' slot-bad' : ''}`} aria-haspopup="dialog" onClick={() => setGrantOpen(true)}>
      {question.op.proposedGrant
        ? t('app.ask.grantSummary', {
          permissions: question.op.proposedGrant.records.grant.permissions.join(', '),
          resource: question.op.proposedGrant.draft.kind === 'tagPolicy'
            ? question.op.proposedGrant.draft.expressionId : resourceLabel(snapshot, question.op.proposedGrant.draft.resourceId),
          recipient: principalLabel(snapshot, question.op.proposedGrant.draft.principalId),
        })
        : t('app.slot.choose.proposedGrant')}
    </UnstyledButton>
  );

  const templateCode = question.kind === 'op' ? 'app.ask.op.' + spec.template : 'app.ask.' + question.kind;
  const deleted = problems.filter(item => item.problem === 'deleted');

  const examples = [
    { label: t('app.ask.example.products'), question: { kind: 'data', principalId: 'analyst', tableId: 'products' } },
    { label: t('app.ask.example.auditor'), question: { kind: 'perms', principalId: 'auditor', databaseId: 'retail' } },
    { label: t('app.ask.example.athena'), question: { kind: 'op', principalId: 'analyst' } },
  ];
  // Only the unedited built-in example offers its shortcuts; a file is never taken for it, whatever its name.
  const exampleReady = scenario.source === 'example' && !scenario.edited;

  return (
    <div className="wrap ask">
      <div className="scenario-bar">
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="2" fill="none" stroke="currentColor" strokeWidth="1.4" /><path d="M2 6h12" stroke="currentColor" strokeWidth="1.4" /></svg>
        <b>{scenario.source === 'example' ? t('app.scenario.example') : scenario.source === 'blank' ? t('app.scenario.blank') : scenario.name}{scenario.edited ? t('app.scenario.editedSuffix') : ''}</b>
        <span className="tag">{t('app.count.principals', { count: counts.principals })}</span>
        <span className="tag">{t('app.count.tables', { count: counts.tables })}</span>
        <span className="tag">{t('app.count.grants', { count: counts.grants })}</span>
        <Button variant="subtle" size="compact-sm" onClick={() => onEditScenario()}>{t('app.scenario.edit')}</Button>
      </div>

      <h1 className="ask-title">{t('app.ask.title')}</h1>
      <SegmentedControl className="kind" value={question.kind} onChange={kind => set({ kind })} aria-label={t('app.ask.kindLabel')}
        data={['data', 'perms', 'op'].map(kind => ({ value: kind, label: t('app.kind.' + kind) }))} />

      <fieldset className="sentence">
        <legend className="visually-hidden">{t('app.ask.legend')}</legend>
        {question.kind === 'data' && sentence(templateCode, { principal: principalSlot, table: tableSlot })}
        {question.kind === 'perms' && sentence(templateCode, { principal: principalSlot, database: databaseSlot })}
        {question.kind === 'op' && sentence(templateCode, {
          principal: principalSlot, operation: operationSlot, target: targetSlot, columns: columnsSlot,
          path: pathSlot, shareType: shareSlot, grant: grantSlot,
        })}
      </fieldset>

      {deleted.map(item => (
        <Alert key={item.slot} color="red" variant="light" className="inline-alert" role="alert">
          <Group gap="sm" wrap="wrap">
            <b>{t('app.ask.deletedAlert', { name: item.id })}</b>
            <Text size="sm">{t('app.ask.deletedHint.' + item.slot)}</Text>
            {(item.slot === 'recipient' || item.slot.startsWith('grant')) && <Button size="compact-sm" variant="default" onClick={() => setGrantOpen(true)}>{t('app.ask.editGrant')}</Button>}
            <Button size="compact-sm" variant="default" onClick={() => onEditScenario(restoreSection[item.collection])}>{t('app.ask.restoreInScenario')}</Button>
          </Group>
        </Alert>
      ))}

      {blank && (
        <div className="empty-card">
          <h2>{t('app.ask.emptyTitle')}</h2>
          <Group gap="sm" wrap="wrap">
            {counts.principals === 0 && <Button onClick={() => onEditScenario('principals')}>{t('app.ask.addPrincipal')}</Button>}
            {counts.tables === 0 && <Button variant={counts.principals === 0 ? 'default' : 'filled'} onClick={() => onEditScenario('resources')}>{t('app.ask.addTable')}</Button>}
            <Button variant="subtle" onClick={onLoadExample}>{t('app.ask.useExample')}</Button>
          </Group>
        </div>
      )}

      <div className="go">
        <Button size="lg" onClick={onAnswer} disabled={problems.length > 0}>{t('app.ask.go')}</Button>
      </div>

      {question.kind === 'op' && problemOf('apiName') && <Text size="sm" c="red.8" mt="sm" role="status">{t('app.ask.apiNameMissing')}</Text>}
      {question.kind === 'op' && (
        <div className="more">
          <UnstyledButton className="more-toggle" aria-expanded={moreOpen} onClick={() => setMoreOpen(value => !value)}>
            {moreOpen ? '▾ ' : '▸ '}{t('app.ask.more')}
          </UnstyledButton>
          {moreOpen && (
            <Textarea mt="sm" label={t('app.ask.moreJson')} value={question.op.requestJson} spellCheck={false}
              onChange={event => setOp({ requestJson: event.currentTarget.value })} autosize minRows={5} maxRows={16} classNames={{ input: 'code-input' }} />
          )}
        </div>
      )}

      {exampleReady && (
        <div className="examples">
          <Text c="dimmed" size="sm">{t('app.ask.tryOther')}</Text>
          <Group gap="xs" mt="xs" wrap="wrap">
            {examples.map(example => (
              <Button key={example.label} variant="default" radius="xl" size="compact-md" className="chip"
                onClick={() => setQuestion(previous => {
                  // A shortcut is a slot edit too: observations of the previous request go. The Athena shortcut
                  // brings the example's own request, whose observation belongs to the unedited example scenario.
                  const revised = reviseQuestion(previous, { ...previous, ...example.question });
                  return example.question.kind === 'op' ? { ...revised, op: defaultQuestion().op } : revised;
                })}>
                {example.label}
              </Button>
            ))}
          </Group>
        </div>
      )}

      <GrantDrawer opened={grantOpen} onClose={() => setGrantOpen(false)} snapshot={snapshot} mode="propose"
        initial={question.op.proposedGrant?.draft}
        onSubmit={proposed => { setOp({ proposedGrant: proposed }); setGrantOpen(false); }}
        busy={writing}
        onSaveToScenario={async ({ draft, records }) => {
          // Saving writes the grant (and its new filter) to the scenario; the question then refers to the saved filter.
          try {
            const applied = await writeGroup(['grants', 'filters'], current => ({
              grants: [...(current.grants ?? []), records.grant],
              filters: [...(current.filters ?? []), ...(records.filter ? [records.filter] : [])],
            }));
            if (!applied) return;
            const savedDraft = records.filter ? savedProposalDraft(draft, records.filter) : draft;
            setOp({ proposedGrant: { draft: savedDraft, records: { grant: records.grant } } });
            setGrantOpen(false);
            setSaveIssues(undefined);
          } catch (error) { setSaveIssues(issuesOf(error)); }
        }}
        submitIssues={saveIssues ? <Issues issues={saveIssues} /> : null} />
    </div>
  );
}
