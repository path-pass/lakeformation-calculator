import { useEffect, useMemo, useState } from 'react';
import { Accordion, Anchor, Button, Group, Loader, SegmentedControl, Skeleton, Table, Tabs, Text } from '@mantine/core';
import { recordIds } from '../../site/evidence.mjs';
import { isDiagnostic } from '../../site/diagnostics.mjs';
import { useI18n } from '../i18n.jsx';
import { requestWork, issuesOf } from '../work.js';
import { tableView } from '../model/table-view.js';
import { overview } from '../model/overview.js';
import { operationView, headlineCode, sourceRequest, sourceUnavailable } from '../model/operation-view.js';
import { operationSpec } from '../model/question.js';
import { Dot, EvidenceList, Issues, StatusBadge, StatusMark, Term, principalLabel, resourceLabel } from './common.jsx';

export function QuestionText({ question, snapshot }) {
  const { t, sentence } = useI18n();
  const name = id => <b>{id ? principalLabel(snapshot, id) : '…'}</b>;
  const res = id => <b>{id ? resourceLabel(snapshot, id) : t('app.slot.allResources')}</b>;
  if (question.kind === 'data') return sentence('app.ask.data', { principal: name(question.principalId), table: res(question.tableId) });
  if (question.kind === 'perms') return sentence('app.ask.perms', { principal: name(question.principalId), database: res(question.databaseId) });
  const spec = operationSpec[question.op.type] ?? operationSpec.custom;
  return sentence('app.ask.op.' + spec.template, {
    principal: name(question.principalId), operation: <b>{t('ui.ops.' + question.op.type)}</b>, target: res(question.op.targetId),
    columns: <b>{(question.op.columns ?? []).join(', ') || '*'}</b>, path: <b>{question.op.path}</b>,
    shareType: <b>{t('app.share.' + (question.op.shareType ?? 'LOCAL'))}</b>,
    grant: <b>{question.op.proposedGrant ? question.op.proposedGrant.records.grant.permissions.join(', ') : ''}</b>,
  });
}

function copyReasons(result, tm) {
  const lines = [];
  const seen = new Set();
  const visited = new WeakSet();
  (function collect(value) {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    if (typeof value.id === 'string' && isDiagnostic(value) && value.rule) {
      const line = `${value.id} ${tm(value)} ${recordIds(Array.isArray(value.records) ? value.records : []).join(', ')}`.trim();
      if (!seen.has(line)) { lines.push(line); seen.add(line); }
      return;
    }
    Object.values(value).forEach(collect);
  })(result);
  return navigator.clipboard.writeText(lines.join('\n'));
}

export function AnswerPage({ scenario, question, setQuestion, answer, onRetry, onAsk, onEditScenario, writeGroup }) {
  const { t, tm } = useI18n();
  const { snapshot } = scenario;
  const ready = answer.status === 'ready';
  const defaultTab = question.kind === 'op' ? 'op' : question.kind === 'perms' ? 'perms' : 'table';
  const [tab, setTab] = useState(defaultTab);
  const [copyState, setCopyState] = useState(undefined);
  useEffect(() => setTab(defaultTab), [defaultTab]);
  const result = ready ? answer.result : undefined;
  const ov = useMemo(() => result && overview(result, snapshot), [result, snapshot]);
  const spec = operationSpec[question.op.type] ?? operationSpec.custom;
  // The source table, and the identity the operation read it as, come from the calculated result.
  const source = useMemo(() => result && question.kind === 'op' && spec.columns ? sourceRequest(result) : null,
    [result, question.kind, spec.columns]);
  const hasSource = !!source;
  // When a new result has no source data view any more (for example the table now goes through IAM), the source
  // tab disappears; the answer then falls back to the operation, which says why.
  useEffect(() => {
    if (ready && tab === 'source' && !hasSource) setTab('op');
  }, [ready, tab, hasSource]);

  const copy = async () => {
    try { await copyReasons(result, tm); setCopyState('ok'); } catch { setCopyState('denied'); }
  };
  const openTable = tableId => setQuestion(previous => ({ ...previous, kind: 'data', tableId }));

  return (
    <div className="wrap answer">
      <div className="qline">
        <span className="q"><QuestionText question={question} snapshot={snapshot} /></span>
        <Button variant="subtle" size="compact-sm" onClick={onAsk}>{t('app.answer.change')}</Button>
      </div>
      <Tabs value={tab} onChange={setTab} keepMounted={false} className="answer-tabs">
        <Tabs.List>
          {question.kind === 'op' && <Tabs.Tab value="op">{t('app.answer.tab.op')}</Tabs.Tab>}
          {question.kind === 'op' && hasSource && <Tabs.Tab value="source">{t('app.answer.tab.source', { table: resourceLabel(snapshot, source.tableId) })}</Tabs.Tab>}
          {question.kind !== 'op' && <Tabs.Tab value="table">{t('app.answer.tab.table', { table: resourceLabel(snapshot, question.tableId) })}</Tabs.Tab>}
          <Tabs.Tab value="perms" rightSection={ready && ov ? <span className="cnt">{ov.shownCount}</span> : undefined}>
            {t('app.answer.tab.perms', { principal: principalLabel(snapshot, question.principalId) })}
          </Tabs.Tab>
          <div className="tab-actions">
            <Button variant="subtle" size="compact-sm" disabled={!ready} onClick={copy}>{t('app.answer.copy')}</Button>
          </div>
        </Tabs.List>
      </Tabs>
      {copyState && <Text size="sm" c={copyState === 'ok' ? 'teal.9' : 'red.8'} role="status" mb="sm">{t(copyState === 'ok' ? 'ui.copied' : 'ui.copyDenied')}</Text>}

      {answer.status === 'busy' && <Busy />}
      {answer.status === 'error' && (
        <div className="answer-error">
          <Issues issues={answer.issues} title={t('app.answer.failed')} />
          <Group mt="md"><Button onClick={onRetry}>{t('app.answer.retry')}</Button><Button variant="default" onClick={onAsk}>{t('app.answer.backToAsk')}</Button></Group>
        </div>
      )}
      {ready && (
        <div aria-live="polite">
          {tab === 'table' && <TableAnswer result={result} tableId={question.tableId} principalId={question.principalId}
            snapshot={snapshot} onEditScenario={onEditScenario} writeGroup={writeGroup} />}
          {tab === 'perms' && <Overview data={overview(result, snapshot, { databaseId: question.kind === 'perms' ? question.databaseId : '' })}
            snapshot={snapshot} principalId={question.principalId} onOpenTable={openTable} />}
          {tab === 'op' && <OperationAnswer result={result} question={question} snapshot={snapshot}
            source={source} onSource={() => setTab('source')} />}
          {tab === 'source' && source && <SourceView result={result} question={question} source={source} snapshot={snapshot}
            onEditScenario={onEditScenario} writeGroup={writeGroup} />}
        </div>
      )}
    </div>
  );
}

function Busy() {
  const { t } = useI18n();
  return (
    <div className="busy" role="status" aria-live="polite">
      <Group gap="sm"><Loader size="sm" /><div><h2 className="verdict-title">{t('app.answer.busyTitle')}</h2><Text c="dimmed">{t('app.answer.busyBody')}</Text></div></Group>
      <Skeleton height={150} mt="lg" radius="md" /><Skeleton height={44} mt="md" radius="md" /><Skeleton height={44} mt="sm" radius="md" />
    </div>
  );
}

function VerdictIcon({ outcome }) {
  const paths = {
    all: <path d="M5 11.5 9.5 16 17 7" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />,
    partial: <><circle cx="11" cy="11" r="8" fill="none" stroke="currentColor" strokeWidth="2" /><path d="M11 3a8 8 0 0 1 0 16z" fill="currentColor" /></>,
    none: <path d="M6 6l10 10M16 6 6 16" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />,
    unknown: <text x="11" y="16" textAnchor="middle" fontSize="15" fontWeight="700" fill="currentColor">?</text>,
  };
  return <div className={`verdict-icon v-${outcome}`} aria-hidden="true"><svg width="22" height="22" viewBox="0 0 22 22">{paths[outcome]}</svg></div>;
}

function names(list) {
  return list.map(item => item.name ?? item).join(', ');
}

function CauseActions({ causes, onEditScenario, onMarkComplete }) {
  const { t } = useI18n();
  if (!causes.some(cause => cause !== 'other')) return null;
  return (
    <Group gap="xs" mt="sm" wrap="wrap">
      {causes.includes('grantsIncomplete') && <Button size="compact-md" variant="default" onClick={() => onEditScenario('grants')}>{t('app.data.addGrant')}</Button>}
      {causes.includes('grantsIncomplete') && onMarkComplete && <Button size="compact-md" variant="default" onClick={onMarkComplete}>{t('app.data.markComplete')}</Button>}
      {causes.includes('sampleMissing') && <Button size="compact-md" variant="default" onClick={() => onEditScenario('samples')}>{t('app.data.fillSample')}</Button>}
    </Group>
  );
}

export function TableAnswer({ result, tableId, principalId, snapshot, onEditScenario, writeGroup, actorNote }) {
  const { t, locale } = useI18n();
  const view = tableView(result, tableId, snapshot);
  const [issues, setIssues] = useState(undefined);
  if (!view) return <Text c="dimmed">{t('app.data.noTable')}</Text>;
  const principal = principalLabel(snapshot, principalId);
  const markComplete = writeGroup ? async () => {
    try {
      await writeGroup(['completeness'], current => ({ completeness: { ...(current.completeness ?? {}), grants: 'complete' } }));
    } catch (error) { setIssues(issuesOf(error)); }
  } : undefined;
  const summary = [];
  if (view.counts.total) summary.push(t('app.data.sum.visible', { visible: view.counts.visible, total: view.counts.total }));
  for (const column of view.limited) {
    summary.push(column.scope.kind === 'someRowsUnknown' && !column.scope.predicate
      ? t('app.data.sum.rowsUnknown', { column: column.name })
      : t(column.scope.kind === 'someRowsUnknown' ? 'app.data.sum.limitedUnknown' : 'app.data.sum.limited', { column: column.name, predicate: column.predicate }));
  }
  if (view.hidden.length) summary.push(t('app.data.sum.hidden', { columns: names(view.hidden) }));
  if (view.unknown.length) summary.push(t('app.data.sum.unknown', { columns: names(view.unknown) }));
  const titleCode = 'app.data.title.' + view.outcome + (view.anyUnknown && view.outcome === 'partial' ? 'Uncertain' : '');
  return (
    <section aria-labelledby="verdict-title">
      {actorNote}
      <div className="verdict">
        <VerdictIcon outcome={view.outcome === 'partial' ? 'partial' : view.outcome} />
        <div>
          <h2 id="verdict-title" className="verdict-title">{t(titleCode)}</h2>
          <p className="verdict-body">{summary.join(locale === 'en' ? ' ' : '')}</p>
          <CauseActions causes={view.causes} onEditScenario={onEditScenario} onMarkComplete={markComplete} />
          {issues && <Issues issues={issues} onClose={() => setIssues(undefined)} />}
        </div>
      </div>
      <DataGrid view={view} principal={principal} />
      <Reasons view={view} snapshot={snapshot} onEditScenario={onEditScenario} onMarkComplete={markComplete} />
      <div className="facts">
        <div><div className="k">{t('app.data.fact.describe')}</div><div className="v"><Dot status={view.facts.describe} />{t('app.yes.' + view.facts.describe)}</div></div>
        <div><div className="k"><Term term="grantable">{t('app.data.fact.grantable')}</Term></div><div className="v"><Dot status={view.facts.grantable} />{t('app.yes.' + view.facts.grantable)}</div></div>
        <div><div className="k">{t('app.data.fact.metadataColumns')}</div><div className="v mono">{view.facts.metadataColumns.join(', ') || '—'}</div></div>
      </div>
    </section>
  );
}

function columnHeader(column, t) {
  const scope = column.scope;
  if (scope.kind === 'allRows') return <span className="cs s-allow">{t('app.grid.allRows')}</span>;
  if (scope.kind === 'someRows') return <span className="cs s-partial">{t('app.grid.someRows')} <code>{scope.predicate}</code></span>;
  if (scope.kind === 'someRowsUnknown') return <span className="cs s-partial">{t('app.grid.someRowsUnknown')}{scope.predicate && <> <code>{scope.predicate}</code></>}</span>;
  if (scope.kind === 'hidden') return <span className="cs s-deny">{t('app.grid.hidden')}</span>;
  return <span className="cs s-unknown">{t('app.grid.unknown')}</span>;
}

function DataGrid({ view, principal, title }) {
  const { t } = useI18n();
  const cellText = cell => {
    if (cell.status === 'allow') return cell.collected ? <span>{cell.value === null ? 'NULL' : String(cell.value)}</span> : <span className="nc">{t('app.grid.visibleNotCollected')}</span>;
    if (cell.status === 'deny') return t(cell.hiddenBy === 'row' ? 'app.grid.rowFiltered' : 'app.grid.hidden');
    return <>{'? ' + t('app.grid.unknown')}{!cell.collected && <span className="nc"> · {t('app.grid.notCollected')}</span>}</>;
  };
  return (
    <div className="grid-card">
      <header>
        <h3>{title ?? t('app.grid.title', { principal, table: view.resource.name })}</h3>
        <div className="legend" aria-hidden="true">
          <span><i className="lg lg-v" />{t('app.grid.legend.visible')}</span>
          <span><i className="lg lg-h" />{t('app.grid.legend.hidden')}</span>
          <span><i className="lg lg-u" />{t('app.grid.legend.unknown')}</span>
        </div>
      </header>
      <div className="grid-scroll">
        <table className="vis">
          <caption className="visually-hidden">{t('app.grid.title', { principal, table: view.resource.name })}</caption>
          <thead>
            <tr>
              <th scope="col" className="rowh">{t('app.grid.row')}</th>
              {view.columns.map(column => (
                <th scope="col" key={column.name} className={column.status === 'deny' ? 'col-deny' : undefined}>
                  <span className="cn"><Dot status={column.scope.kind === 'someRows' || column.scope.kind === 'someRowsUnknown' ? 'partial' : column.status} />{column.name}</span>
                  {columnHeader(column, t)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.rows.map(row => (
              <tr key={row.index}>
                <th scope="row" className="rowh">{row.index + 1}</th>
                {row.cells.map(cell => <td key={cell.column} className={`c-${cell.status}`}>{cellText(cell)}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <footer>{view.rows.length ? t('app.grid.synthetic') : t('app.grid.noSamples')}</footer>
    </div>
  );
}

function reasonTitle(group, t) {
  const columns = group.columns.join(t('app.listSep'));
  if (group.status === 'deny') return t('app.reason.hidden', { columns });
  if (group.status === 'unknown') return t('app.reason.unknown', { columns });
  if (group.scope.kind === 'allRows') return t('app.reason.allRows', { columns });
  if (group.scope.kind === 'someRowsUnknown') return t('app.reason.someRowsUnknown', { columns });
  return t('app.reason.someRows', { columns, predicate: group.predicate });
}

function Reasons({ view, snapshot, onEditScenario, onMarkComplete }) {
  const { t } = useI18n();
  return (
    <section className="why" aria-labelledby="why-title">
      <h3 id="why-title">{t('app.reason.title')}</h3>
      <Accordion multiple variant="separated" chevronPosition="right" defaultValue={view.reasons.filter(group => group.status !== 'allow' || group.scope.kind !== 'allRows').slice(0, 1).map(group => group.columns.join())}>
        {view.reasons.map(group => (
          <Accordion.Item key={group.columns.join()} value={group.columns.join()}>
            <Accordion.Control icon={<Dot status={group.status === 'allow' && group.scope.kind !== 'allRows' ? 'partial' : group.status} />}>
              <span className="reason-title">{reasonTitle(group, t)}</span>
              {group.records.length > 0 && <span className="reason-records">{group.records.map(record => <code className="rec" key={record.id}>{record.id}</code>)}</span>}
            </Accordion.Control>
            <Accordion.Panel>
              <EvidenceList evidence={group.evidence} />
              <CauseActions causes={group.causes} onEditScenario={onEditScenario} onMarkComplete={onMarkComplete} />
            </Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion>
    </section>
  );
}

export function Overview({ data, snapshot, principalId, onOpenTable }) {
  const { t, has } = useI18n();
  const [scope, setScope] = useState('withPermissions');
  const groups = data[scope];
  const typeLabel = type => has('ui.type.' + type) ? t('ui.type.' + type) : type;
  const row = entry => {
    const isTable = ['table', 'view'].includes(entry.resource.type);
    return (
      <Table.Tr key={entry.resource.id}>
        <Table.Td>
          {isTable ? <Anchor component="button" type="button" fw={600} onClick={() => onOpenTable(entry.resource.id)}>{entry.resource.name ?? entry.resource.id}</Anchor>
            : <b>{entry.resource.name ?? entry.resource.id}</b>} <span className="type">{typeLabel(entry.resource.type)}</span>
        </Table.Td>
        <Table.Td>
          <Group gap={4} wrap="wrap">
            {entry.permissions.length ? entry.permissions.map(permission => (
              <StatusBadge key={permission.name} status={permission.partial ? 'partial' : permission.status}
                label={permission.partial ? t('app.perms.partialSelect', { name: permission.name }) : `${permission.name} · ${t('app.status.' + permission.status)}`} />
            )) : <StatusBadge status={entry.overall} label={t('app.perms.none.' + entry.overall)} />}
          </Group>
        </Table.Td>
        <Table.Td>{entry.scope ? t(entry.scope.rowLimited ? 'app.perms.scopeRows' : 'app.perms.scope', { visible: entry.scope.visible, total: entry.scope.total }) : '—'}</Table.Td>
      </Table.Tr>
    );
  };
  const groupRows = (title, entries) => entries.length ? [
    <Table.Tr key={'h-' + title} className="grp"><Table.Td colSpan={3}>{title}</Table.Td></Table.Tr>, ...entries.map(row),
  ] : [];
  const rows = [
    ...groupRows(t('app.perms.group.catalogs'), groups.catalogs),
    ...groups.databases.flatMap(section => groupRows(t('app.perms.group.databases', { parent: section.parentName ?? '—' }), section.entries)),
    ...groups.tables.flatMap(section => groupRows(t('app.perms.group.tables', { parent: section.parentName ?? '—' }), section.entries)),
    ...groupRows(t('app.perms.group.others'), groups.others),
  ];
  return (
    <section aria-label={t('app.answer.tab.perms', { principal: principalLabel(snapshot, principalId) })}>
      <SegmentedControl mb="md" value={scope} onChange={setScope} aria-label={t('app.perms.filter')}
        data={[{ value: 'withPermissions', label: t('app.perms.withPermissions') }, { value: 'all', label: t('app.perms.all') }]} />
      <Table className="res-table" verticalSpacing="sm" withTableBorder>
        <Table.Thead><Table.Tr><Table.Th>{t('app.perms.col.object')}</Table.Th><Table.Th>{t('app.perms.col.permissions')}</Table.Th><Table.Th>{t('app.perms.col.data')}</Table.Th></Table.Tr></Table.Thead>
        <Table.Tbody>{rows.length ? rows : <Table.Tr><Table.Td colSpan={3}>{t('app.perms.empty')}</Table.Td></Table.Tr>}</Table.Tbody>
      </Table>
      {scope === 'withPermissions' && data.hidden.total > 0 && (
        <Text size="sm" c="dimmed" mt="sm">{t('app.perms.hidden', { total: data.hidden.total, unknown: data.hidden.unknown, deny: data.hidden.deny })}</Text>
      )}
    </section>
  );
}

function StepRow({ step, snapshot, open }) {
  const { t, has } = useI18n();
  const [expanded, setExpanded] = useState(open);
  const separator = step.id.indexOf(':');
  const base = separator === -1 ? step.id : step.id.slice(0, separator);
  const label = has('ui.step.' + base) ? t('ui.step.' + base) : t('ui.step.generic', { id: step.id });
  return (
    <li className={`tl s-${step.status}`}>
      <StatusMark status={step.status} />
      <div className="tl-main">
        <button type="button" className="tl-toggle" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {label}{separator !== -1 && <span className="svc"> · {step.id.slice(separator + 1)}</span>}
        </button>
        {expanded && <div className="tl-detail">
          {step.steps.length ? <ol className="timeline nested">{step.steps.map(child => <StepRow key={child.id} step={child} snapshot={snapshot} open={child.status !== 'allow'} />)}</ol>
            : <EvidenceList evidence={step.evidence} />}
        </div>}
      </div>
      <span className="who">{step.actor ? principalLabel(snapshot, step.actor) : ''}</span>
    </li>
  );
}

function OperationAnswer({ result, question, snapshot, source, onSource }) {
  const { t } = useI18n();
  const view = operationView(result, question, snapshot);
  if (!view) return null;
  const target = view.targetId ?? question.op.targetId;
  const params = {
    target: target ? resourceLabel(snapshot, target) : '', api: view.type, count: view.list?.items.length ?? 0,
    columns: view.metadata?.columns.length ?? 0, path: question.op.path,
  };
  const outcome = { allow: 'all', deny: 'none', unknown: 'unknown', notApplicable: 'unknown' }[view.status];
  const readPartial = view.resultRead && view.status === 'allow' && view.resultRead.status !== 'allow';
  const sourceSummary = source && source.actor === question.principalId ? tableView(result, source.tableId, snapshot) : undefined;
  return (
    <section aria-labelledby="op-title">
      <div className="verdict">
        <VerdictIcon outcome={readPartial ? 'partial' : outcome} />
        <div>
          <h2 id="op-title" className="verdict-title">{t(headlineCode(view), params)}</h2>
          <p className="verdict-body">{t('app.op.counts', { total: view.steps.length, allow: view.counts.allow, deny: view.counts.deny, unknown: view.counts.unknown })}</p>
        </div>
      </div>
      {view.resultRead && (
        <div className="summary2">
          <div className="srow"><Dot status={view.status} /><div><b>{t('app.op.exec')}</b></div><StatusBadge status={view.status} /></div>
          <div className="srow"><Dot status={view.resultRead.status} /><div><b>{t('app.op.read')}</b> <span className="api">· athena:GetQueryResults</span></div><StatusBadge status={view.resultRead.status} /></div>
        </div>
      )}
      {source && (
        <div className="see">
          {sourceSummary && sourceSummary.limited.length
            ? <span>{sourceLine(sourceSummary.limited[0], resourceLabel(snapshot, source.tableId), t)}</span>
            : <span>{t('app.op.sourceAs', { principal: principalLabel(snapshot, source.actor), table: resourceLabel(snapshot, source.tableId) })}</span>}
          <Button variant="subtle" size="compact-sm" onClick={onSource}>{t('app.op.sourceOpen')}</Button>
        </div>
      )}
      {question.kind === 'op' && operationSpec[question.op.type]?.columns && <SourceUnavailable result={result} view={view} snapshot={snapshot} />}
      {view.list && (
        <div className="outbox">
          <h4>{t('app.op.listTitle')}</h4>
          {view.list.requestDenied ? <Text>{t('app.op.listDenied')}</Text> : view.list.items.length ? (
            <Table verticalSpacing={6}><Table.Tbody>{view.list.items.map(item => (
              <Table.Tr key={item.id}><Table.Td>{item.name}</Table.Td><Table.Td><StatusBadge status={item.status} /></Table.Td></Table.Tr>
            ))}</Table.Tbody></Table>
          ) : <Text c="dimmed">{t(view.list.emptyCode)}</Text>}
          {view.list.unresolved.length > 0 && <UnresolvedItems items={view.list.unresolved} />}
        </div>
      )}
      {view.metadata && (
        <div className="outbox">
          <h4>{t('app.op.metadataTitle')}</h4>
          <div className="kv">
            <span className="k">{t('app.op.metadataColumns')}</span><span className="mono">{view.metadata.columns.join(', ') || '—'}</span>
            {view.metadata.omitted.length > 0 && <><span className="k">{t('app.op.metadataOmitted')}</span><span className="mono">{view.metadata.omitted.join(', ')}</span></>}
          </div>
        </div>
      )}
      {(view.credential || view.vending || view.viewRange || Object.keys(view.otherOutputs).length > 0) && (
        <div className="outbox">
          <h4>{t('app.op.outputTitle')}</h4>
          {view.credential && <p>{t('app.op.credential', { level: String(view.credential) })}</p>}
          {view.viewRange && <p><StatusBadge status={view.viewRange.status} label={t('ui.step.viewRange') + ' · ' + t('app.status.' + view.viewRange.status)} /></p>}
          {view.viewRange?.table && <DataGrid view={view.viewRange.table} title={t('app.op.viewRangeTitle', { view: resourceLabel(snapshot, view.targetId) })} />}
          <pre className="json">{JSON.stringify({ ...(view.vending ? { vending: view.vending } : {}), ...view.otherOutputs }, null, 2)}</pre>
        </div>
      )}
      <div className="timeline-card">
        <h4>{t('app.op.steps')}</h4>
        <ol className="timeline">
          {view.steps.map(step => <StepRow key={step.id} step={step} snapshot={snapshot} open={step.status !== 'allow'} />)}
          {view.resultRead && <StepRow step={{ id: 'resultRead', status: view.resultRead.status, evidence: view.resultRead.evidence, steps: [] }} snapshot={snapshot} open={view.resultRead.status !== 'allow'} />}
        </ol>
      </div>
    </section>
  );
}

/** The operation's one-line summary of a limited source column, with the certainty the calculation gave it. */
function sourceLine(column, table, t) {
  if (column.scope.kind === 'someRowsUnknown') {
    return column.scope.predicate
      ? t('app.op.sourceLimitedUncertain', { table, column: column.name, predicate: column.scope.predicate })
      : t('app.op.sourceRowsUncertain', { table, column: column.name });
  }
  return t('app.op.sourceLimited', { table, column: column.name, predicate: column.predicate });
}

/**
 * Why the source goes through IAM, from the registration evidence the calculation records for the table:
 * not registered with Lake Formation, or hybrid access mode without an opt-in. Otherwise only the path is named.
 */
function iamReasonCode(result) {
  const table = result.resources?.find(item => item.resource.id === result.operation.targetId);
  const codes = new Set((table?.hybrid?.evidence ?? []).map(item => item?.code));
  if (codes.has('fact.registrationUnregistered')) return 'app.op.sourceIamUnregistered';
  if (codes.has('fact.registrationHybrid')) return 'app.op.sourceIamHybrid';
  return 'app.op.sourceIam';
}

/** Why the source table's data view is not offered, in the calculation's terms. */
function SourceUnavailable({ result, view, snapshot }) {
  const { t, tm } = useI18n();
  const why = sourceUnavailable(result);
  if (!why) return null;
  const table = resourceLabel(snapshot, result.operation.targetId ?? result.query?.operation?.targetId);
  const step = view.steps.find(item => item.id === 'source');
  return (
    <div className="see">
      {why.kind === 'identity' && <span>{t('app.op.sourceActorUnknown')}{why.reason && <> {tm(why.reason)}</>}</span>}
      {why.kind === 'target' && <span>{t('app.op.sourceTargetUnresolved', { table })}</span>}
      {why.kind === 'iam' && <span>{t(iamReasonCode(result), { table })}</span>}
      {why.kind === 'accessUnknown' && <span>{t('app.op.sourceAccessUnknown', { table })}</span>}
      {['iam', 'accessUnknown'].includes(why.kind) && step && <StatusBadge status={step.status} label={t('ui.step.source') + ' · ' + t('app.status.' + step.status)} />}
    </div>
  );
}

/** List items the calculation could not decide, each with the evidence that left it open. */
function UnresolvedItems({ items }) {
  const { t } = useI18n();
  return (
    <div className="unresolved">
      <h5>{t('app.op.listUnresolvedTitle', { count: items.length })}</h5>
      <Accordion multiple variant="separated" chevronPosition="right">
        {items.map(item => (
          <Accordion.Item key={item.id} value={item.id}>
            <Accordion.Control icon={<Dot status={item.status} />}><span className="mono">{item.name}</span></Accordion.Control>
            <Accordion.Panel><EvidenceList evidence={item.evidence} /></Accordion.Panel>
          </Accordion.Item>
        ))}
      </Accordion>
    </div>
  );
}

/**
 * The source table's visible data for the identity the operation used for it. The identity and table come
 * from the calculated result, and the request keeps the original context (attributes, observations).
 */
function SourceView({ result, question, source, snapshot, onEditScenario, writeGroup }) {
  const { t } = useI18n();
  const same = source.actor === question.principalId;
  const [state, setState] = useState(same ? { status: 'ready', result } : { status: 'busy' });
  useEffect(() => {
    if (same) { setState({ status: 'ready', result }); return undefined; }
    const controller = new AbortController();
    setState({ status: 'busy' });
    requestWork('simulate', { snapshot, query: source.query }, controller.signal)
      .then(value => setState({ status: 'ready', result: value.result }), error => !controller.signal.aborted && setState({ status: 'error', issues: issuesOf(error) }));
    return () => controller.abort();
  }, [same, source, result, snapshot]);
  const note = <Text className="actor-note" size="sm" mb="md">{t('app.op.sourceAsNote', { principal: principalLabel(snapshot, source.actor) })}</Text>;
  if (state.status === 'busy') return <Busy />;
  if (state.status === 'error') return <Issues issues={state.issues} />;
  return <TableAnswer result={state.result} tableId={source.tableId} principalId={source.actor} snapshot={snapshot}
    onEditScenario={onEditScenario} writeGroup={writeGroup} actorNote={note} />;
}
