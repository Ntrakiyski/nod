import { useEffect, useRef, useState } from 'react';
import {
  decisionFixtures,
  decisionPurposeInfo,
  type DecisionFixtureId,
  type DecisionPurpose,
  type DecisionSetting,
  type DecisionSettings,
  type DecisionsResponse,
  type DecisionTestResult,
} from '../../shared/decisions';
import type { ModelChoice } from '../../shared/models';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Field,
  Loading,
  Notice,
  Switch,
} from '../components/ui';
import { api, ApiError, errorMessage } from '../lib/api';
import { guardNavigation } from '../lib/navigation';
import { usePageData } from '../hooks/use-page-data';
import { SettingsProposal } from '../components/settings-proposal';

function identity(value: DecisionSetting | null) {
  if (!value) return 'default';
  return value.kind === 'native'
    ? `native:${value.evaluator}:${value.connectionId ?? ''}`
    : `llm:${value.selection.connectionId}:${value.selection.modelId}:${value.selection.effort}`;
}

function pricing(value: ModelChoice['pricing']) {
  if (!value) return 'Rates unknown. Normal provider charges may apply.';
  if (value === 'variable') return 'Variable provider rates.';
  return `$${value.input} input / $${value.output} output per million tokens${value.tiers?.length ? ' at the base tier' : ''}. Cache and tier rates may differ.`;
}

function settingsOf(value: DecisionsResponse): DecisionSettings {
  return Object.fromEntries(
    value.purposes.map((entry) => [entry.purpose, entry.saved]),
  ) as DecisionSettings;
}

export function Decisions({
  botId,
  onDirtyChange,
}: { botId?: string; onDirtyChange?(dirty: boolean): void } = {}) {
  const endpoint = botId ? `/api/bots/${botId}/decisions` : '/api/decisions';
  const resource = usePageData<DecisionsResponse>(endpoint);
  const initialized = useRef(false);
  const [data, setData] = useState<DecisionsResponse | null>(null);
  const [draft, setDraft] = useState<DecisionSettings | null>(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState<'load' | 'save' | 'test' | null>('load');
  const [fixtures, setFixtures] = useState<Partial<Record<DecisionPurpose, DecisionFixtureId>>>({});
  const [testResults, setTestResults] = useState<
    Partial<Record<DecisionPurpose, DecisionTestResult>>
  >({});
  const [testErrors, setTestErrors] = useState<Partial<Record<DecisionPurpose, string>>>({});
  const [exit, setExit] = useState<{ run(): void } | null>(null);
  const [proposalDirty, setProposalDirty] = useState(false);
  const dirty = Boolean(
    data &&
    draft &&
    data.purposes.some((entry) => identity(entry.saved) !== identity(draft[entry.purpose])),
  );
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty || proposalDirty || Boolean(busy);
  useEffect(() => {
    onDirtyChange?.(dirty || proposalDirty || Boolean(busy));
  }, [dirty, proposalDirty, busy, onDirtyChange]);

  async function load() {
    setBusy('load');
    setError('');
    setSaved(false);
    try {
      const current = await api<DecisionsResponse>(endpoint);
      setData(current);
      resource.update(() => current);
      setDraft(settingsOf(current));
      setConflict(false);
      setTestResults({});
      setTestErrors({});
    } catch (error) {
      setError(`Decision settings could not be loaded: ${errorMessage(error)}`);
    } finally {
      setBusy(null);
    }
  }
  useEffect(() => {
    if (initialized.current || resource.loading) return;
    initialized.current = true;
    if (resource.data) {
      setData(resource.data);
      setDraft(settingsOf(resource.data));
    } else setError(`Decision settings could not be loaded: ${resource.error}`);
    setBusy(null);
  }, [resource.data, resource.error, resource.loading]);
  useEffect(
    () =>
      botId
        ? undefined
        : guardNavigation((_path, run) => {
            if (!dirtyRef.current) return true;
            setExit({ run });
            return false;
          }),
    [botId],
  );
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current) {
        event.preventDefault();
        event.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, []);

  async function save() {
    if (!data || !draft) return;
    setBusy('save');
    setError('');
    setSaved(false);
    try {
      const current = await api<DecisionsResponse>(endpoint, {
        method: 'PUT',
        body: JSON.stringify({ revision: data.revision, settings: draft }),
      });
      setData(current);
      resource.update(() => current);
      setDraft(settingsOf(current));
      setSaved(true);
      setTestResults({});
      setTestErrors({});
    } catch (error) {
      setError(`Decision settings were not saved: ${errorMessage(error)}`);
      if (error instanceof ApiError && error.status === 409) setConflict(true);
    } finally {
      setBusy(null);
    }
  }
  async function runTest(purpose: DecisionPurpose, fixture: DecisionFixtureId) {
    setBusy('test');
    setTestResults((current) => ({ ...current, [purpose]: undefined }));
    setTestErrors((current) => ({ ...current, [purpose]: undefined }));
    try {
      const result = await api<DecisionTestResult>('/api/decisions/test', {
        method: 'POST',
        body: JSON.stringify({ purpose, fixture }),
      });
      setTestResults((current) => ({ ...current, [purpose]: result }));
    } catch (error) {
      setTestErrors((current) => ({
        ...current,
        [purpose]: `The sample check failed: ${errorMessage(error)}`,
      }));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="content-page secondary-page decisions-page" data-analytics-private>
      <div className="secondary-heading">
        <p>Choose the models Nod uses for its existing safety checks.</p>
        <div className="decision-actions">
          <Button
            variant="outline"
            disabled={Boolean(busy)}
            onClick={() =>
              dirty || proposalDirty ? setExit({ run: () => void load() }) : void load()
            }
          >
            {busy === 'load' ? 'Reloading…' : 'Reload'}
          </Button>
          <Button
            disabled={!dirty || Boolean(busy) || conflict || proposalDirty}
            onClick={() => void save()}
          >
            {busy === 'save' ? 'Saving…' : 'Save decisions'}
          </Button>
        </div>
      </div>
      <section className="decision-explanation" aria-label="How decisions work">
        <p>
          <strong>Defaults keep your current setup.</strong> Selecting an evaluator changes where
          that check’s data is sent after you save. Model connections and credentials stay in
          Models; no keys are copied here.
        </p>
        <p>
          Explicit choices never silently fall back to another evaluator. A missing connection,
          refusal or failed check cannot grant permission. Policies, exact confirmations and the
          normal Trust boundary still apply.
        </p>
      </section>
      <SettingsProposal
        surface="decisions"
        botId={botId}
        disabled={dirty || Boolean(busy)}
        onSaved={load}
        onDirtyChange={setProposalDirty}
      />
      {error && <Notice>{error}</Notice>}
      {conflict && (
        <Notice kind="info">
          Your draft is retained. Reload the latest saved settings before saving again; reload
          discards this draft.
        </Notice>
      )}
      {saved && <Notice kind="success">Decisions saved. Future checks use these choices.</Notice>}
      {!data && busy === 'load' && <Loading label="Loading decisions…" />}
      {!data && !busy && (
        <Button variant="outline" onClick={() => void load()}>
          Try again
        </Button>
      )}
      {data && draft && (
        <div className="decision-list">
          {data.purposes.map((entry) => {
            const info = decisionPurposeInfo[entry.purpose];
            const value = draft[entry.purpose];
            const selected = entry.choices.find(
              (choice) => identity(choice.setting) === identity(value),
            );
            const changed = identity(value) !== identity(entry.saved);
            const samples = decisionFixtures.filter((fixture) => fixture.purpose === entry.purpose);
            const fixture = fixtures[entry.purpose] ?? samples[0].id;
            const result = testResults[entry.purpose];
            return (
              <section
                className="decision-card"
                key={entry.purpose}
                aria-labelledby={`decision-${entry.purpose}`}
              >
                <div className="decision-card-heading">
                  <div>
                    <h2 id={`decision-${entry.purpose}`}>{info.name}</h2>
                    <p>{info.description}</p>
                  </div>
                  <span
                    className={`decision-status${entry.available ? '' : ' decision-status-unavailable'}`}
                  >
                    {entry.available
                      ? entry.source === 'default'
                        ? 'Default'
                        : entry.source === 'platform'
                          ? 'Inherited platform'
                          : 'Selected'
                      : 'Unavailable'}
                  </span>
                </div>
                <div className="decision-current">
                  <span>Current</span>
                  <strong>{entry.effective}</strong>
                </div>
                {entry.reason && <p className="decision-detail">{entry.reason}</p>}
                <label className="policy-toggle">
                  <Switch
                    checked={Boolean(value)}
                    disabled={Boolean(busy) || conflict || proposalDirty}
                    onCheckedChange={(enabled) => {
                      const choice = entry.choices.find((choice) => choice.available);
                      if (enabled && !choice) {
                        setError(
                          'No available evaluator override. Keep inheritance or connect a model in Models.',
                        );
                        return;
                      }
                      setDraft({ ...draft, [entry.purpose]: enabled ? choice!.setting : null });
                      setSaved(false);
                    }}
                  />
                  Override {value ? 'on' : 'off'} · off{' '}
                  {botId ? 'inherits platform routing' : 'restores defaults'}, never skips Trust
                </label>
                <Field label={`Evaluator for ${info.name.toLowerCase()}`}>
                  <select
                    className="input"
                    value={identity(value)}
                    disabled={Boolean(busy) || conflict || proposalDirty}
                    onChange={(event) => {
                      const next =
                        entry.choices.find(
                          (choice) => identity(choice.setting) === event.target.value,
                        )?.setting ?? null;
                      setDraft({ ...draft, [entry.purpose]: next });
                      setSaved(false);
                    }}
                  >
                    <option value="default">
                      {botId ? 'Inherit platform evaluator' : 'Use current default setup'}
                    </option>
                    {value && !selected && (
                      <option value={identity(value)}>
                        Saved evaluator unavailable (retained)
                      </option>
                    )}
                    <optgroup label="Native decision models">
                      {entry.choices
                        .filter((choice) => choice.setting.kind === 'native')
                        .map((choice) => (
                          <option
                            key={choice.id}
                            value={identity(choice.setting)}
                            disabled={!choice.available}
                          >
                            {choice.name} · {choice.source}
                            {choice.available ? '' : ' (unavailable)'}
                          </option>
                        ))}
                    </optgroup>
                    <optgroup label="Connected text models">
                      {entry.choices
                        .filter((choice) => choice.setting.kind === 'llm')
                        .map((choice) => (
                          <option
                            key={choice.id}
                            value={identity(choice.setting)}
                            disabled={!choice.available}
                          >
                            {choice.name} · {choice.source}
                            {choice.available ? '' : ' (disconnected)'}
                          </option>
                        ))}
                    </optgroup>
                  </select>
                </Field>
                {changed && (
                  <p className="decision-unsaved">
                    Not saved yet. The current evaluator above is still in use.
                  </p>
                )}
                <p className="decision-detail">
                  {pricing(value ? selected?.pricing : entry.pricing)}
                </p>
                <p className="decision-detail">
                  {entry.deadlineMs === null
                    ? 'No separate Decisions deadline; the running turn can still stop the check.'
                    : `${entry.deadlineMs / 1000}s request budget.`}{' '}
                  Permission and read checks can use multiple stages; interrupted or incomplete
                  checks do not authorize actions.
                </p>
                {!botId && (
                  <details className="decision-sample">
                    <summary>Try a synthetic protocol sample</summary>
                    <p>
                      Uses the saved evaluator and normal ledger billing. Fixed, made-up inputs
                      only: no app action, confirmation, account access or owner content. These
                      check the evaluator protocol, not the full production permission context. A
                      matching answer is not a safety guarantee.
                    </p>
                    <div className="decision-test-controls">
                      <Field label="Sample fixture">
                        <select
                          className="input"
                          value={fixture}
                          disabled={Boolean(busy)}
                          onChange={(event) =>
                            setFixtures({
                              ...fixtures,
                              [entry.purpose]: event.target.value as DecisionFixtureId,
                            })
                          }
                        >
                          {samples.map((sample) => (
                            <option key={sample.id} value={sample.id}>
                              {sample.name}
                            </option>
                          ))}
                        </select>
                      </Field>
                      <Button
                        variant="outline"
                        disabled={Boolean(busy) || dirty || !entry.available}
                        onClick={() => void runTest(entry.purpose, fixture)}
                      >
                        {busy === 'test' ? 'Checking…' : 'Run sample (may cost)'}
                      </Button>
                    </div>
                    {dirty && (
                      <p className="decision-detail">Save or reload your draft before testing.</p>
                    )}
                    {result && (
                      <Notice kind={result.matched ? 'success' : 'info'}>
                        {result.status === 'no_answer'
                          ? 'No usable answer.'
                          : result.matched
                            ? 'The answer matched this sample.'
                            : 'The answer did not match this sample.'}{' '}
                        Completed in {(result.durationMs / 1000).toFixed(1)}s. Costs appear in
                        Usage.
                      </Notice>
                    )}
                    {testErrors[entry.purpose] && <Notice>{testErrors[entry.purpose]}</Notice>}
                  </details>
                )}
              </section>
            );
          })}
        </div>
      )}
      <Dialog
        open={Boolean(exit)}
        onOpenChange={(open) => {
          if (!open) setExit(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Discard unsaved decisions?</DialogTitle>
          <DialogDescription>Your saved evaluators will not change.</DialogDescription>
          <div className="decision-actions">
            <Button variant="outline" onClick={() => setExit(null)}>
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const next = exit;
                setExit(null);
                dirtyRef.current = false;
                next?.run();
              }}
            >
              Discard draft
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
