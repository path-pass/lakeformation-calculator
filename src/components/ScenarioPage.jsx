import { useEffect, useState } from 'react';
import { ActionIcon, Badge, Button, Drawer, Group, MultiSelect, NavLink, Radio, SegmentedControl, Select, Stack, Table, Text, Textarea, TextInput } from '@mantine/core';
import { useI18n } from '../i18n.jsx';
import { issuesOf } from '../work.js';
import { uniqueId, formEditable } from '../model/grant-form.js';
import { blankRow, cellText, editRows, samplesFromEdits } from '../model/samples.js';
import { GrantDrawer } from './GrantDrawer.jsx';
import { Issues, principalLabel, resourceLabel, Term, useScrollLock } from './common.jsx';
import { QuestionText } from './AnswerPage.jsx';

/** Sections of the scenario editor. Sections with `form` get add/delete forms; the rest are edited as JSON. */
export const sections = [
  { id: 'grants', keys: ['grants', 'filters'], list: 'grants', form: 'grant' },
  { id: 'resources', keys: ['resources'], list: 'resources', form: 'resource' },
  { id: 'principals', keys: ['principals'], list: 'principals', form: 'principal' },
  { id: 'lfTags', keys: ['expressions', 'lfTags'], list: 'expressions', form: 'expression' },
  { id: 'filters', keys: ['filters'], list: 'filters', form: 'filter', more: true },
  { id: 'samples', keys: ['samples'], form: 'samples', more: true },
  { id: 'locations', keys: ['locations'], list: 'locations', more: true },
  { id: 'iam', keys: ['iam'], list: 'iam', more: true },
  { id: 'sharing', keys: ['shares', 'optIns', 'accounts'], list: 'shares', more: true },
  { id: 'rls', keys: ['rlsPolicies', 'rlsAttachments'], list: 'rlsPolicies', more: true },
  { id: 'completeness', keys: ['completeness'], more: true },
];

function countOf(section, snapshot) {
  if (section.id === 'samples') return Object.values(snapshot.samples ?? {}).reduce((sum, rows) => sum + (rows?.length ?? 0), 0);
  if (section.id === 'completeness') return Object.keys(snapshot.completeness ?? {}).length;
  return section.keys.reduce((sum, key) => sum + (Array.isArray(snapshot[key]) ? snapshot[key].length : 0), 0);
}

export function ScenarioPage({ scenario, question, section, setSection, writeGroup, writing, onBack }) {
  const { t } = useI18n();
  const { snapshot } = scenario;
  const active = sections.find(item => item.id === section) ?? sections[0];
  const [view, setView] = useState('form');
  const [drawer, setDrawer] = useState(false);
  const [issues, setIssues] = useState(undefined);
  useEffect(() => { setView(active.form ? 'form' : 'json'); setIssues(undefined); }, [active.id, active.form]);
  const busy = writing;

  /**
   * Every change goes through the worker, which validates the whole scenario before it is accepted.
   * `patch` receives the scenario the change starts from; the App drops the reply if the scenario changed meanwhile.
   */
  const commit = async (keys, patch) => {
    try {
      const applied = await writeGroup(keys, patch);
      setIssues(undefined);
      return !!applied;
    } catch (error) {
      setIssues(issuesOf(error));
      return false;
    }
  };
  const remove = (collection, id) => commit([collection], current => ({ [collection]: (current[collection] ?? []).filter(item => item.id !== id) }));
  const navLabel = item => <Group justify="space-between" wrap="nowrap" gap="xs"><span>{t('app.section.' + item.id)}</span><span className="nav-count">{countOf(item, snapshot)}</span></Group>;

  return (
    <div className="scenario-page">
      <div className="backbar">
        <span className="cq">{t('app.scenario.currentQuestion')} <QuestionText question={question} snapshot={snapshot} /></span>
        <Button variant="outline" onClick={onBack}>{t('app.scenario.back')}</Button>
      </div>
      <div className="editor">
        <nav className="side" aria-label={t('app.scenario.sections')}>
          {sections.filter(item => !item.more).map(item => (
            <NavLink key={item.id} active={item.id === active.id} label={navLabel(item)} onClick={() => setSection(item.id)} component="button" />
          ))}
          <Text size="xs" c="dimmed" px="sm" pt="md" pb={4}>{t('app.scenario.more')}</Text>
          {sections.filter(item => item.more).map(item => (
            <NavLink key={item.id} active={item.id === active.id} label={navLabel(item)} onClick={() => setSection(item.id)} component="button" />
          ))}
        </nav>
        <div className="mside">
          <Select aria-label={t('app.scenario.sections')} value={active.id} onChange={value => value && setSection(value)} allowDeselect={false}
            data={sections.map(item => ({ value: item.id, label: `${t('app.section.' + item.id)} (${countOf(item, snapshot)})` }))} />
        </div>
        <div className="main">
          <Group justify="space-between" mb="md" wrap="wrap">
            <h2 className="section-title">{t('app.section.' + active.id)}</h2>
            <Group gap="xs">
              {active.form && <SegmentedControl size="xs" value={view} onChange={setView} aria-label={t('app.scenario.view')}
                data={[{ value: 'form', label: t('app.scenario.form') }, { value: 'json', label: 'JSON' }]} />}
              {active.form && active.form !== 'samples' && view === 'form' && <Button onClick={() => setDrawer(true)}>{t('app.add.' + active.form)}</Button>}
            </Group>
          </Group>
          {issues && <Issues issues={issues} onClose={() => setIssues(undefined)} />}
          {view === 'json' || !active.form
            ? <JsonGroup snapshot={snapshot} keys={active.keys} onApply={patch => commit(active.keys, () => patch)} busy={busy} />
            : active.form === 'samples'
              ? <SamplesEditor snapshot={snapshot} onSave={(tableId, rows) => commit(['samples'], current => ({ samples: { ...(current.samples ?? {}), [tableId]: rows } }))} busy={busy} />
              : <RecordTable kind={active.form} snapshot={snapshot} onRemove={id => remove(active.list, id)} busy={busy} />}
        </div>
      </div>
      <div className="mbar"><Button variant="outline" fullWidth onClick={onBack}>{t('app.scenario.back')}</Button></div>

      <GrantDrawer opened={drawer && active.form === 'grant'} onClose={() => setDrawer(false)} snapshot={snapshot} busy={busy}
        submitIssues={issues && drawer ? <Issues issues={issues} /> : null}
        onSubmit={async ({ records }) => {
          const ok = await commit(['grants', 'filters'], current => ({
            grants: [...(current.grants ?? []), records.grant],
            ...(records.filter ? { filters: [...(current.filters ?? []), records.filter] } : {}),
          }));
          if (ok) setDrawer(false);
        }} />
      {['resource', 'principal', 'expression', 'filter'].includes(active.form) && (
        <RecordDrawer kind={active.form} opened={drawer} onClose={() => setDrawer(false)} snapshot={snapshot} busy={busy} issues={issues}
          onSubmit={async (collection, record) => {
            const ok = await commit([collection], current => ({ [collection]: [...(current[collection] ?? []), record] }));
            if (ok) setDrawer(false);
          }} />
      )}
    </div>
  );
}

function JsonGroup({ snapshot, keys, onApply, busy }) {
  const { t } = useI18n();
  const current = () => JSON.stringify(Object.fromEntries(keys.map(key => [key, snapshot[key] ?? (['samples', 'completeness'].includes(key) ? {} : [])])), null, 2);
  const [text, setText] = useState(current);
  useEffect(() => setText(current()), [snapshot, keys.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const [error, setError] = useState(undefined);
  const apply = () => {
    let patch;
    try { patch = JSON.parse(text); } catch { setError(t('input.jsonSyntax')); return; }
    setError(undefined);
    onApply(patch);
  };
  return (
    <Stack gap="sm">
      <Textarea aria-label={t('app.scenario.jsonLabel', { keys: keys.join(', ') })} value={text} onChange={event => setText(event.currentTarget.value)}
        autosize minRows={12} maxRows={30} spellCheck={false} classNames={{ input: 'code-input' }} error={error} />
      <Group><Button onClick={apply} loading={busy}>{t('app.scenario.applyJson')}</Button></Group>
    </Stack>
  );
}

function grantResource(grant, snapshot, t) {
  const selector = grant.selector ?? {};
  if (selector.type === 'named') return resourceLabel(snapshot, selector.resourceId);
  if (selector.type === 'allTables') return t('app.grant.allTablesIn', { database: resourceLabel(snapshot, selector.databaseId) });
  if (selector.type === 'tagPolicy') {
    return t(selector.resourceType === 'database' ? 'app.grant.tagPolicyOfDatabase' : 'app.grant.tagPolicyOf', { expression: selector.expressionId ?? 'LF-Tag' });
  }
  if (selector.type === 'anyTable') return t('app.grant.anyTableIn', { catalog: resourceLabel(snapshot, selector.catalogId) });
  return selector.type ?? '—';
}

function grantScope(grant, t) {
  if (grant.filterId) return t('app.grant.scopeFilter', { filter: grant.filterId });
  if (grant.columns?.include) return t('app.grant.scopeInclude', { columns: grant.columns.include.join(', ') });
  if (grant.columns?.exclude) return t('app.grant.scopeExclude', { columns: grant.columns.exclude.join(', ') });
  return '—';
}

function RecordTable({ kind, snapshot, onRemove, busy }) {
  const { t, has } = useI18n();
  const typeLabel = type => has('ui.type.' + type) ? t('ui.type.' + type) : type;
  // While a change is being validated, further deletes wait; they would otherwise start from an outdated scenario.
  const del = (id, name) => (
    <ActionIcon variant="subtle" color="red" aria-label={t('app.scenario.delete', { name })} onClick={() => onRemove(id)} disabled={busy}>
      <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" /></svg>
    </ActionIcon>
  );
  const configs = {
    grant: {
      head: ['app.col.grantee', 'app.col.resource', 'app.col.permissions', 'app.col.scope', ''],
      rows: (snapshot.grants ?? []).map(grant => [grant.id, principalLabel(snapshot, grant.principalId), grantResource(grant, snapshot, t),
        <Group gap={4} key="p">{(grant.permissions ?? []).map(permission => <Badge key={permission} variant="light" color="gray" radius="xl">{permission}</Badge>)}</Group>,
        <>{grantScope(grant, t)}{!formEditable(grant) && <Badge ml={6} variant="outline" color="gray" size="xs">{t('app.scenario.jsonOnly')}</Badge>}</>]),
    },
    resource: {
      head: ['app.col.name', 'app.col.type', 'app.col.parent', 'app.col.columns', ''],
      rows: (snapshot.resources ?? []).map(item => [item.id, item.name ?? item.id, typeLabel(item.type), item.parentId ? resourceLabel(snapshot, item.parentId) : '—',
        (item.columns ?? []).map(column => column.name).join(', ') || '—']),
    },
    principal: {
      head: ['app.col.name', 'app.col.type', 'app.col.account', ''],
      rows: (snapshot.principals ?? []).map(item => [item.id, item.name ?? item.id, typeLabel(item.type), item.account ?? '—']),
    },
    expression: {
      head: ['app.col.name', 'app.col.expression', ''],
      rows: (snapshot.expressions ?? []).map(item => [item.id, item.name ?? item.id,
        <code key="e">{Object.entries(item.expression ?? {}).map(([key, values]) => `${key}=${[].concat(values).join('|')}`).join(' AND ')}</code>]),
    },
    filter: {
      head: ['app.col.name', 'app.col.table', 'app.col.scope', ''],
      rows: (snapshot.filters ?? []).map(item => [item.id, item.id, resourceLabel(snapshot, item.tableId),
        <code key="f">{[item.columns?.include && 'include ' + item.columns.include.join(','), item.columns?.exclude && 'exclude ' + item.columns.exclude.join(','), item.predicate].filter(Boolean).join(' · ') || '—'}</code>]),
    },
  }[kind];
  // At narrow widths the table scrolls inside its own box instead of widening the page.
  return (
    <div className="grid-scroll">
    <Table className="res-table" withTableBorder verticalSpacing="sm">
      <Table.Thead><Table.Tr>{configs.head.map((code, index) => <Table.Th key={index}>{code ? t(code) : <span className="visually-hidden">{t('app.col.actions')}</span>}</Table.Th>)}</Table.Tr></Table.Thead>
      <Table.Tbody>
        {configs.rows.length ? configs.rows.map(([id, ...cells]) => (
          <Table.Tr key={id}>{cells.map((cell, index) => <Table.Td key={index}>{cell}</Table.Td>)}<Table.Td>{del(id, typeof cells[0] === 'string' ? cells[0] : id)}</Table.Td></Table.Tr>
        )) : <Table.Tr><Table.Td colSpan={configs.head.length}>{t('app.scenario.empty')}</Table.Td></Table.Tr>}
      </Table.Tbody>
    </Table>
    </div>
  );
}

const principalTypes = ['iamRole', 'iamUser', 'iamSession', 'identityCenter', 'saml', 'group', 'account'];

function parseTags(text) {
  const tags = {};
  for (const part of text.split(',').map(item => item.trim()).filter(Boolean)) {
    const [key, value] = part.split('=').map(item => item?.trim());
    if (key && value) tags[key] = value.includes('|') ? value.split('|').map(item => item.trim()).filter(Boolean) : value;
  }
  return tags;
}

/** Add forms for resources, identities, LF-Tag expressions and data filters. IDs are generated from names. */
function RecordDrawer({ kind, opened, onClose, snapshot, onSubmit, busy, issues }) {
  const { t } = useI18n();
  const resources = snapshot.resources ?? [];
  const blank = { type: kind === 'resource' ? (resources.some(item => item.type === 'database') ? 'table' : resources.some(item => item.type === 'catalog') ? 'database' : 'catalog') : 'iamRole',
    name: '', parentId: '', account: '111122223333', region: 'ap-northeast-1', columns: [{ name: '', type: 'string' }], tags: '',
    catalogId: '', expression: [{ key: '', values: '' }], tableId: '', columnsMode: 'all', pick: [], predicate: '' };
  useScrollLock(opened);
  const [form, setForm] = useState(blank);
  const [error, setError] = useState(undefined);
  useEffect(() => { if (opened) { setForm(blank); setError(undefined); } }, [opened, kind]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = patch => setForm(previous => ({ ...previous, ...patch }));
  const parentTypes = { database: ['catalog'], table: ['database'], view: ['database'] }[form.type];
  const parent = resources.find(item => item.id === form.parentId);
  const filterTable = resources.find(item => item.id === form.tableId);

  const build = () => {
    if (kind !== 'filter' && !form.name.trim()) return [undefined, t('app.form.required', { field: t('app.col.name') })];
    if (kind === 'resource') {
      if (parentTypes && !parent) return [undefined, t('app.form.required', { field: t('app.col.parent') })];
      const record = { id: uniqueId(form.name, snapshot), name: form.name.trim(), type: form.type,
        account: parent?.account ?? form.account.trim(), region: parent?.region ?? form.region.trim() };
      if (parent) record.parentId = parent.id;
      if (form.type === 'table' || form.type === 'view') {
        const catalog = resources.find(item => item.id === parent.parentId);
        if (catalog?.type === 'catalog') record.catalogId = catalog.id;
        record.columns = form.columns.filter(column => column.name.trim()).map(column => ({ name: column.name.trim(), type: column.type.trim() || 'string' }));
      }
      const tags = parseTags(form.tags);
      if (Object.keys(tags).length) record.tags = tags;
      return [['resources', record]];
    }
    if (kind === 'principal') {
      const account = form.account.trim();
      const record = { id: uniqueId(form.name, snapshot), name: form.name.trim(), type: form.type, account };
      if (form.type === 'iamRole') record.arn = `arn:aws:iam::${account}:role/${form.name.trim()}`;
      if (form.type === 'iamUser') record.arn = `arn:aws:iam::${account}:user/${form.name.trim()}`;
      return [['principals', record]];
    }
    if (kind === 'expression') {
      const catalog = resources.find(item => item.id === form.catalogId);
      if (!catalog) return [undefined, t('app.form.required', { field: t('app.col.catalog') })];
      const expression = Object.fromEntries(form.expression.filter(row => row.key.trim() && row.values.trim())
        .map(row => [row.key.trim(), row.values.split(',').map(value => value.trim()).filter(Boolean)]));
      if (!Object.keys(expression).length) return [undefined, t('app.form.required', { field: t('app.col.expression') })];
      return [['expressions', { id: uniqueId(form.name, snapshot), name: form.name.trim(), account: catalog.account, region: catalog.region, catalogId: catalog.id, expression }]];
    }
    if (!filterTable) return [undefined, t('app.form.required', { field: t('app.col.table') })];
    const record = { id: uniqueId(form.name || `f-${filterTable.name}`, snapshot), tableId: filterTable.id };
    if (form.columnsMode !== 'all') record.columns = { [form.columnsMode]: form.pick };
    if (form.predicate.trim()) record.predicate = form.predicate.trim();
    return [['filters', record]];
  };
  const submit = () => {
    const [value, message] = build();
    if (!value) { setError(message); return; }
    setError(undefined);
    onSubmit(...value);
  };
  const options = types => resources.filter(item => types.includes(item.type)).map(item => ({ value: item.id, label: resourceLabel(snapshot, item.id) }));

  return (
    <Drawer opened={opened} onClose={onClose} position="right" size={460} lockScroll={false} title={t('app.add.' + kind)} classNames={{ body: 'drawer-body' }}>
      <Stack gap="md">
        {kind === 'resource' && <Select label={t('app.col.type')} allowDeselect={false} value={form.type} onChange={value => update({ type: value, parentId: '' })}
          data={['catalog', 'database', 'table', 'view'].map(value => ({ value, label: t('ui.type.' + value) }))} />}
        {kind === 'principal' && <Select label={t('app.col.type')} allowDeselect={false} value={form.type} onChange={value => update({ type: value })}
          data={principalTypes.map(value => ({ value, label: t('ui.type.' + value) }))} />}
        {kind !== 'filter' && <TextInput label={t('app.col.name')} value={form.name} onChange={event => update({ name: event.currentTarget.value })} data-autofocus />}
        {kind === 'resource' && parentTypes && <Select label={t('app.col.parent')} data={options(parentTypes)} value={form.parentId || null} onChange={value => update({ parentId: value })} />}
        {(kind === 'principal' || (kind === 'resource' && !parentTypes)) && (
          <Group grow><TextInput label={t('app.col.account')} value={form.account} onChange={event => update({ account: event.currentTarget.value })} />
            {kind === 'resource' && <TextInput label={t('app.col.region')} value={form.region} onChange={event => update({ region: event.currentTarget.value })} />}</Group>
        )}
        {kind === 'resource' && ['table', 'view'].includes(form.type) && (
          <div>
            <Text fw={600} size="sm" mb={6}>{t('app.col.columns')}</Text>
            <Stack gap={6}>
              {form.columns.map((column, index) => (
                <Group key={index} gap={6} wrap="nowrap">
                  <TextInput aria-label={t('app.form.columnName', { n: index + 1 })} placeholder="id" value={column.name} className="grow"
                    onChange={event => update({ columns: form.columns.map((item, i) => i === index ? { ...item, name: event.currentTarget.value } : item) })} />
                  <TextInput aria-label={t('app.form.columnType', { n: index + 1 })} placeholder="string" value={column.type} w={130}
                    onChange={event => update({ columns: form.columns.map((item, i) => i === index ? { ...item, type: event.currentTarget.value } : item) })} />
                </Group>
              ))}
              <Button variant="subtle" size="compact-sm" onClick={() => update({ columns: [...form.columns, { name: '', type: 'string' }] })}>{t('app.form.addColumn')}</Button>
            </Stack>
          </div>
        )}
        {kind === 'resource' && <TextInput label={<>{t('app.form.tags')} <Term term="lfTag" icon /></>} placeholder="department=sales, area=us|ca" value={form.tags} onChange={event => update({ tags: event.currentTarget.value })} />}
        {kind === 'expression' && (
          <>
            <Select label={t('app.col.catalog')} data={options(['catalog'])} value={form.catalogId || null} onChange={value => update({ catalogId: value })} />
            <div>
              <Text fw={600} size="sm" mb={6}>{t('app.col.expression')} <Term term="lfTag" icon /></Text>
              <Stack gap={6}>
                {form.expression.map((row, index) => (
                  <Group key={index} gap={6} wrap="nowrap">
                    <TextInput aria-label={t('app.form.tagKey', { n: index + 1 })} placeholder="department" value={row.key} w={150}
                      onChange={event => update({ expression: form.expression.map((item, i) => i === index ? { ...item, key: event.currentTarget.value } : item) })} />
                    <TextInput aria-label={t('app.form.tagValues', { n: index + 1 })} placeholder="sales, marketing" value={row.values} className="grow"
                      onChange={event => update({ expression: form.expression.map((item, i) => i === index ? { ...item, values: event.currentTarget.value } : item) })} />
                  </Group>
                ))}
                <Button variant="subtle" size="compact-sm" onClick={() => update({ expression: [...form.expression, { key: '', values: '' }] })}>{t('app.form.addTag')}</Button>
              </Stack>
            </div>
          </>
        )}
        {kind === 'filter' && (
          <>
            <TextInput label={t('app.col.name')} placeholder={t('app.form.generated')} value={form.name} onChange={event => update({ name: event.currentTarget.value })} />
            <Select label={t('app.col.table')} data={options(['table', 'view'])} value={form.tableId || null} onChange={value => update({ tableId: value, pick: [] })} />
            <Radio.Group label={t('app.grant.columns')} value={form.columnsMode} onChange={value => update({ columnsMode: value })}>
              <Group mt={6}><Radio value="all" label={t('app.grant.columnsAll')} /><Radio value="include" label={t('app.grant.columnsInclude')} /><Radio value="exclude" label={t('app.grant.columnsExclude')} /></Group>
            </Radio.Group>
            {form.columnsMode !== 'all' && <MultiSelect aria-label={t('app.grant.columnsPick')} data={(filterTable?.columns ?? []).map(column => column.name)} value={form.pick} onChange={value => update({ pick: value })} />}
            <Textarea label={t('app.grant.rowsFilter')} placeholder="region = 'US'" value={form.predicate} autosize minRows={1} classNames={{ input: 'code-input' }} onChange={event => update({ predicate: event.currentTarget.value })} />
          </>
        )}
        {error && <Text c="red.8" size="sm" role="alert">{error}</Text>}
        {issues && opened && <Issues issues={issues} />}
      </Stack>
      <Group className="drawer-footer" justify="flex-end" gap="sm">
        <Button variant="default" onClick={onClose}>{t('app.cancel')}</Button>
        <Button onClick={submit} loading={busy}>{t('app.add.' + kind)}</Button>
      </Group>
    </Drawer>
  );
}

/**
 * Sample rows per table. Cells that are not edited keep their original JSON value; edited cells are read as
 * text (blank: not collected, NULL: SQL NULL, "…": that exact string). See src/model/samples.js.
 */
function SamplesEditor({ snapshot, onSave, busy }) {
  const { t } = useI18n();
  const tables = (snapshot.resources ?? []).filter(item => ['table', 'view'].includes(item.type) && item.columns?.length);
  const [tableId, setTableId] = useState(tables[0]?.id ?? '');
  const table = tables.find(item => item.id === tableId);
  const columns = (table?.columns ?? []).map(column => column.name);
  const [rows, setRows] = useState(() => editRows(snapshot.samples?.[tableId]));
  useEffect(() => setRows(editRows(snapshot.samples?.[tableId])), [tableId, snapshot]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!tables.length) return <Text c="dimmed">{t('app.samples.noTables')}</Text>;
  const edit = (index, name, text) => setRows(rows.map((row, i) => i === index ? { ...row, edits: { ...row.edits, [name]: text } } : row));
  return (
    <Stack gap="sm">
      <Select label={t('app.col.table')} data={tables.map(item => ({ value: item.id, label: resourceLabel(snapshot, item.id) }))} value={tableId} onChange={value => value && setTableId(value)} allowDeselect={false} w={280} />
      <Text size="sm" c="dimmed">{t('app.samples.hint')}</Text>
      <div className="grid-scroll">
        <Table withTableBorder className="samples-table">
          <Table.Thead><Table.Tr><Table.Th>#</Table.Th>{columns.map(name => <Table.Th key={name}><code>{name}</code></Table.Th>)}<Table.Th /></Table.Tr></Table.Thead>
          <Table.Tbody>
            {rows.map((row, index) => (
              <Table.Tr key={index}>
                <Table.Td>{index + 1}</Table.Td>
                {columns.map(name => (
                  <Table.Td key={name}><TextInput size="xs" aria-label={t('app.samples.cell', { row: index + 1, column: name })} value={cellText(row, name)}
                    placeholder={t('app.grid.notCollected')} classNames={{ input: 'code-input' }}
                    onChange={event => edit(index, name, event.currentTarget.value)} /></Table.Td>
                ))}
                <Table.Td><ActionIcon variant="subtle" color="red" aria-label={t('app.samples.removeRow', { row: index + 1 })} onClick={() => setRows(rows.filter((_, i) => i !== index))}>✕</ActionIcon></Table.Td>
              </Table.Tr>
            ))}
          </Table.Tbody>
        </Table>
      </div>
      <Group>
        <Button variant="default" onClick={() => setRows([...rows, blankRow()])}>{t('app.samples.addRow')}</Button>
        <Button onClick={() => onSave(tableId, samplesFromEdits(rows))} loading={busy}>{t('app.samples.save')}</Button>
      </Group>
    </Stack>
  );
}
