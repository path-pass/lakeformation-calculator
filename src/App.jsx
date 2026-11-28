import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button, Group, Modal, Text, Textarea } from '@mantine/core';
import { demoSnapshot } from '../site/demo.mjs';
import { DiagnosticError, msg } from '../site/diagnostics.mjs';
import { useI18n } from './i18n.jsx';
import { requestWork, issuesOf, download, applyGroup } from './work.js';
import { buildRequest, clearMissing, defaultQuestion, dropObservations, questionProblems, resultKey, rowObservationFields } from './model/question.js';
import { createScenarioWriter } from './model/scenario-writes.js';
import { TopBar } from './components/TopBar.jsx';
import { AskPage } from './components/AskPage.jsx';
import { AnswerPage } from './components/AnswerPage.jsx';
import { ScenarioPage } from './components/ScenarioPage.jsx';
import { Issues, useScrollLock } from './components/common.jsx';

const blankSnapshot = () => ({ schemaVersion: 1, resources: [], principals: [], grants: [] });

export function App({ locale, onLocale }) {
  const { t } = useI18n();
  // `source` says where the scenario came from (the built-in example, a blank one, or a file); `name` is only shown.
  // Behaviour tied to the built-in example, such as its shortcuts, depends on `source` and never on a file name.
  const [scenario, setScenario] = useState(() => ({ snapshot: structuredClone(demoSnapshot), version: 1, source: 'example', name: '', edited: false }));
  // The latest scenario, also between a state update and the next render, so pending writes can check its version.
  const latest = useRef(scenario);
  const [writing, setWriting] = useState(false);
  const [question, setQuestion] = useState(defaultQuestion);
  const [page, setPage] = useState('ask');
  const [scenarioSection, setScenarioSection] = useState('grants');
  const [answer, setAnswer] = useState({ status: 'idle' });
  const [jsonOpen, setJsonOpen] = useState(false);
  const [replace, setReplace] = useState(undefined);
  const [notice, setNotice] = useState(undefined);
  const work = useRef(undefined);
  const fileInput = useRef(null);
  useScrollLock(!!replace);

  const key = resultKey(scenario.version, question);
  const problems = useMemo(() => questionProblems(question, scenario.snapshot), [question, scenario.snapshot]);
  const canAnswer = problems.length === 0;
  // A result counts only for the scenario version and question that produced it.
  const current = answer.key === key ? answer : { status: 'idle' };
  const ready = current.status === 'ready';

  const run = useCallback(() => {
    work.current?.abort();
    if (!canAnswer) return;
    const controller = new AbortController();
    work.current = controller;
    setAnswer({ status: 'busy', key });
    let request;
    try { request = buildRequest(question, scenario.snapshot); } catch (error) {
      setAnswer({ status: 'error', key, issues: issuesOf(error) });
      return;
    }
    requestWork('simulate', request, controller.signal).then(value => {
      if (!controller.signal.aborted) setAnswer({ status: 'ready', key, result: value.result, download: value.download });
    }, error => {
      if (!controller.signal.aborted) setAnswer({ status: 'error', key, issues: issuesOf(error) });
    });
  }, [canAnswer, key, question, scenario.snapshot]);

  // On the answer page every change of scenario or question recomputes; old results are never shown meanwhile.
  useEffect(() => {
    if (page === 'answer' && answer.key !== key) run();
  }, [page, key, answer.key, run]);

  const go = target => {
    if (target === 'answer' && !canAnswer) return;
    setPage(target);
    window.scrollTo?.(0, 0);
  };

  /** An edit keeps the origin and marks the scenario edited; a replacement passes its new origin. */
  const updateScenario = (snapshot, origin) => {
    const previous = latest.current;
    latest.current = origin
      ? { snapshot, version: previous.version + 1, source: origin.source, name: origin.name ?? '', edited: false }
      : { ...previous, snapshot, version: previous.version + 1, edited: true };
    setScenario(latest.current);
  };

  // Every edit of the scenario goes through this writer: the worker validates it against the version it was made
  // from, a second edit waits until the first is done, and a reply for an outdated version is dropped.
  // A dropped reply is reported at the top of the page, which also covers the case where the page changed meanwhile.
  const stale = useMemo(() => new DiagnosticError(msg('app.write.stale')), []);
  const writer = useMemo(() => createScenarioWriter({
    current: () => latest.current,
    commit: snapshot => updateScenario(snapshot),
    pending: new DiagnosticError(msg('app.write.pending')),
    stale,
  }), []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Resolves to the applied snapshot, or undefined when the reply was dropped; validation errors reject. */
  const writeScenario = useCallback(async (make, apply, signal) => {
    setWriting(true);
    try {
      return await writer.write(make, apply, signal);
    } catch (error) {
      if (signal?.aborted) return undefined; // Cancelled by the user: nothing applies and nothing to report.
      if (error !== stale) throw error;
      setNotice({ issues: issuesOf(error) });
      return undefined;
    } finally {
      setWriting(writer.pending());
    }
  }, [writer, stale]);
  /** Apply a patch, computed from the scenario the edit starts from, to some snapshot keys. */
  // Changing sample rows also ends the per-row observations of the request: they were made for the old rows.
  const writeGroup = useCallback((keys, patch) => writeScenario(snapshot => applyGroup(snapshot, keys, patch(snapshot)), snapshot => {
    updateScenario(snapshot);
    if (keys.includes('samples')) setQuestion(previous => dropObservations(previous, rowObservationFields));
  }), [writeScenario]); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Every replacement of the whole scenario (example, blank, file import, whole JSON) goes through here.
   * `make` is the new snapshot, or a function that produces it through the worker: that one takes the write lock
   * and applies only to the version it started from. A snapshot at hand applies at once, and a write still
   * pending then ends as stale. The question always loses its observations, which belonged to the old scenario.
   */
  const replaceScenario = (make, { origin, question, page: nextPage, signal }) => {
    const apply = snapshot => {
      updateScenario(snapshot, origin);
      setQuestion(previous => question(previous, snapshot));
      if (nextPage) setPage(nextPage);
    };
    if (typeof make !== 'function') {
      writer.abandon();
      setWriting(false);
      apply(make);
      return Promise.resolve(make);
    }
    return writeScenario(make, apply, signal);
  };
  // Another scenario keeps only the selections whose ids it has; "deleted" is only for edits.
  const anotherScenario = (previous, snapshot) => clearMissing(previous, snapshot);

  const askReplace = action => (scenario.edited ? setReplace(() => action) : action());

  const menu = {
    loadExample: () => askReplace(() => replaceScenario(structuredClone(demoSnapshot), { origin: { source: 'example' }, question: () => defaultQuestion(), page: 'ask' })),
    newBlank: () => askReplace(() => replaceScenario(blankSnapshot(), { origin: { source: 'blank' }, question: anotherScenario, page: 'ask' })),
    importJson: () => askReplace(() => fileInput.current?.click()),
    editJson: () => setJsonOpen(true),
    exportScenario: () => download('lake-formation-scenario.json', new Blob([JSON.stringify(scenario.snapshot, null, 2) + '\n'], { type: 'application/json' })),
    exportResult: () => ready && current.download && download('lake-formation-result.json', current.download),
    canExportResult: ready && !!current.download,
  };

  const importFile = async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    // The worker checks the size limit and validates the whole scenario.
    try {
      if (await replaceScenario(() => requestWork('parse', { file }), { origin: { source: 'file', name: file.name }, question: anotherScenario, page: 'ask' })) setNotice(undefined);
    } catch (error) {
      setNotice({ issues: issuesOf(error) });
    }
  };

  return (
    <>
      <a className="skip-link" href="#main">{t('app.skip')}</a>
      <TopBar page={page} onStep={go} canOpenAnswer={ready} locale={locale} onLocale={onLocale} menu={menu} />
      <input ref={fileInput} type="file" accept=".json,application/json" hidden onChange={importFile} />
      <main id="main" tabIndex={-1}>
        {notice && <div className="wrap"><Issues issues={notice.issues} onClose={() => setNotice(undefined)} /></div>}
        {page === 'ask' && (
          <AskPage scenario={scenario} question={question} setQuestion={setQuestion} problems={problems}
            onAnswer={() => go('answer')} onEditScenario={section => { if (section) setScenarioSection(section); go('scenario'); }}
            onLoadExample={menu.loadExample} writeGroup={writeGroup} writing={writing} />
        )}
        {page === 'answer' && (
          <AnswerPage scenario={scenario} question={question} setQuestion={setQuestion} answer={current}
            onRetry={run} onAsk={() => go('ask')} onEditScenario={section => { if (section) setScenarioSection(section); go('scenario'); }}
            writeGroup={writeGroup} writing={writing} />
        )}
        {page === 'scenario' && (
          <ScenarioPage scenario={scenario} question={question} section={scenarioSection} setSection={setScenarioSection}
            writeGroup={writeGroup} writing={writing} onBack={() => go('ask')} />
        )}
      </main>
      <JsonModal opened={jsonOpen} snapshot={scenario.snapshot} onClose={() => setJsonOpen(false)} writing={writing}
        onApply={async (text, signal) => {
          // An edited whole scenario keeps the selections (deleted ones show as deleted) but not the old observations.
          // Closing the dialog aborts the request, so a cancelled application never applies.
          if (await replaceScenario((current, abort) => requestWork('parse', { text }, abort), { question: previous => dropObservations(previous), signal })) setJsonOpen(false);
        }} />
      <Modal opened={!!replace} onClose={() => setReplace(undefined)} title={t('app.replace.title')} lockScroll={false}>
        <Text>{t('app.replace.body')}</Text>
        <Group justify="flex-end" mt="md">
          <Button variant="default" onClick={menu.exportScenario}>{t('app.menu.exportScenario')}</Button>
          <Button variant="default" onClick={() => setReplace(undefined)}>{t('app.cancel')}</Button>
          <Button color="red" onClick={() => { const action = replace; setReplace(undefined); action(); }}>{t('app.replace.confirm')}</Button>
        </Group>
      </Modal>
    </>
  );
}

function JsonModal({ opened, snapshot, onClose, onApply, writing }) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const [issues, setIssues] = useState(undefined);
  const pending = useRef(undefined);
  useScrollLock(opened);
  useEffect(() => {
    if (opened) { setText(JSON.stringify(snapshot, null, 2)); setIssues(undefined); }
  }, [opened, snapshot]);
  // Every way of closing the dialog (Cancel, Esc, the close button, the overlay) cancels a pending application.
  useEffect(() => { if (!opened) pending.current?.abort(); }, [opened]);
  const apply = async () => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    try {
      await onApply(text, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setIssues(issuesOf(error));
    }
  };
  return (
    <Modal opened={opened} onClose={onClose} title={t('app.json.title')} size="xl" lockScroll={false}>
      <Textarea aria-label={t('app.json.label')} value={text} onChange={event => setText(event.currentTarget.value)}
        autosize minRows={16} maxRows={28} spellCheck={false} classNames={{ input: 'code-input' }} />
      {issues && <Issues issues={issues} />}
      <Group justify="flex-end" mt="md">
        <Button variant="default" onClick={onClose}>{t('app.cancel')}</Button>
        <Button onClick={apply} loading={writing}>{t('app.json.apply')}</Button>
      </Group>
    </Modal>
  );
}
