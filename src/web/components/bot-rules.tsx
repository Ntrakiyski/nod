import { useEffect, useState } from 'react';
import type { Connection } from '../../shared/contracts';
import {
  decisionPurposeInfo,
  type DecisionPurpose,
  type DecisionSetting,
  type DecisionsResponse,
} from '../../shared/decisions';
import type { PolicyRule, ScopedPolicySettings } from '../../shared/policies';
import type { SettingsProposal } from '../../shared/settings-proposals';
import { usePageData } from '../hooks/use-page-data';
import { api, ApiError, errorMessage } from '../lib/api';
import { LockKeyhole, Plus, X } from './icons';
import { Tooltip } from './tooltip';
import { Button, Loading, Notice } from './ui';

type Suggestion = { label: string; action: string; effect: 'ask' | 'deny' };

const suggestions: Suggestion[] = [
  { label: 'Ask me before anything', action: '*', effect: 'ask' },
  { label: 'Ask before using the browser', action: 'NOD_browser', effect: 'ask' },
  { label: 'Never run computer commands', action: 'CONNECTED_CLI', effect: 'deny' },
];

const purposeLabels: Record<DecisionPurpose, string> = {
  trust: 'Is this allowed?',
  read_only: 'Is it only reading?',
  approval_reply: 'Did I say yes?',
  access: 'Keep sign-in codes private',
};

const clauseWords = {
  enforced: 'Will be enforced',
  'judgment-dependent': 'Depends on judgment',
  unsupported: 'Can’t be enforced',
} as const;

/** Short plain-English label for a rule. */
export function ruleLabel(rule: PolicyRule) {
  if (rule.emailProtection) return 'Review every email before it’s sent';
  const known = suggestions.find(
    (entry) => entry.action === rule.match.action && entry.effect === rule.effect,
  );
  if (known && !rule.match.connectionId && !rule.match.tool && !rule.match.host) return known.label;
  if (rule.match.action === '*' && rule.effect === 'deny') return 'Never take any action';
  return rule.name;
}

const sameChip = (left: PolicyRule, right: PolicyRule) =>
  left.effect === right.effect && ruleLabel(left) === ruleLabel(right);

/** Tool-level rules generated together share a name; show them as one chip. */
function grouped(rules: PolicyRule[]) {
  return rules.filter((rule, index) => rules.findIndex((entry) => sameChip(entry, rule)) === index);
}

function identity(value: DecisionSetting | null | undefined) {
  if (!value) return 'default';
  return value.kind === 'native'
    ? `native:${value.evaluator}:${value.connectionId ?? ''}`
    : `llm:${value.selection.connectionId}:${value.selection.modelId}:${value.selection.effort}`;
}

function RuleChip({
  rule,
  locked,
  disabled,
  onRemove,
}: {
  rule: PolicyRule;
  locked?: boolean;
  disabled?: boolean;
  onRemove?(): void;
}) {
  const label = ruleLabel(rule);
  const kind = rule.effect === 'deny' ? 'Never' : 'Ask me first';
  const body = (
    <span className={`rule-chip rule-chip-${rule.effect}`} data-locked={locked || undefined}>
      <span className="rule-chip-kind">{kind}</span>
      <span className="rule-chip-label">{label}</span>
      {locked ? (
        <LockKeyhole size={12} aria-hidden="true" />
      ) : (
        <button
          type="button"
          className="rule-chip-remove"
          aria-label={`Remove rule ${label}`}
          disabled={disabled}
          onClick={onRemove}
        >
          <X size={12} aria-hidden="true" />
        </button>
      )}
    </span>
  );
  if (!locked) return body;
  return (
    <Tooltip content="From your global rules">
      <span tabIndex={0} aria-label={`${kind}: ${label}. From your global rules`}>
        {body}
      </span>
    </Tooltip>
  );
}

function PlainEnglish({
  surface,
  botId,
  placeholder,
  disabled,
  renderChanges,
  onSaved,
  onDirtyChange,
}: {
  surface: 'policies' | 'decisions';
  botId: string;
  placeholder: string;
  disabled?: boolean;
  renderChanges(proposal: SettingsProposal): React.ReactNode;
  onSaved(): Promise<void>;
  onDirtyChange?(dirty: boolean): void;
}) {
  const apps = usePageData<Connection[]>('/api/apps');
  const outlook = (apps.data ?? []).filter(
    (account) => account.slug === 'outlook' && account.connectionId,
  );
  const [text, setText] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [proposal, setProposal] = useState<SettingsProposal>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const dirty = Boolean(text.trim() || proposal) || busy;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  async function generate() {
    setBusy(true);
    setError('');
    setSaved(false);
    setProposal(undefined);
    try {
      setProposal(
        await api<SettingsProposal>('/api/settings/proposals', {
          method: 'POST',
          body: JSON.stringify({ surface, text, botId, connectionId: connectionId || undefined }),
        }),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  async function accept() {
    if (!proposal) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/settings/proposals/save', {
        method: 'POST',
        body: JSON.stringify({ id: proposal.id, proposal }),
      });
      setText('');
      setProposal(undefined);
      setSaved(true);
      await onSaved();
    } catch (cause) {
      setProposal(undefined);
      setError(`${errorMessage(cause)} Try adding it again.`);
    } finally {
      setBusy(false);
    }
  }
  const needsAccount = proposal?.questions.some((question) => question.includes('Outlook'));
  return (
    <div className="rules-compose" data-analytics-private>
      <textarea
        className="input"
        rows={3}
        maxLength={8000}
        value={text}
        placeholder={placeholder}
        aria-label={surface === 'policies' ? 'New rule in plain English' : 'How it should decide'}
        disabled={busy || disabled}
        onChange={(event) => {
          setText(event.target.value);
          setProposal(undefined);
          setSaved(false);
        }}
      />
      {(needsAccount || connectionId) && outlook.length > 0 && (
        <select
          className="input"
          aria-label="Outlook account"
          value={connectionId}
          disabled={busy || disabled}
          onChange={(event) => {
            setConnectionId(event.target.value);
            setProposal(undefined);
          }}
        >
          <option value="">Which Outlook account?</option>
          {outlook.map((account) => (
            <option key={account.connectionId} value={account.connectionId}>
              {account.accountEmail ?? account.name}
            </option>
          ))}
        </select>
      )}
      {!proposal && (
        <div className="rules-compose-actions">
          <Button
            size="sm"
            disabled={!text.trim() || busy || disabled}
            onClick={() => void generate()}
          >
            {busy ? 'Thinking…' : 'Add'}
          </Button>
        </div>
      )}
      {error && <Notice>{error}</Notice>}
      {saved && <p className="rules-saved">Saved.</p>}
      {proposal && (
        <div className="rules-proposal" aria-live="polite">
          {renderChanges(proposal)}
          <ul className="rules-clauses">
            {proposal.clauses.map((clause, index) => (
              <li key={index}>
                <span className={`rules-clause-status rules-clause-${clause.status}`}>
                  {clauseWords[clause.status]}
                </span>
                <span>{clause.text}</span>
              </li>
            ))}
          </ul>
          {proposal.questions.map((question, index) => (
            <p className="rules-question" key={index}>
              {question}
            </p>
          ))}
          <div className="rules-compose-actions">
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => setProposal(undefined)}
            >
              Discard
            </Button>
            <Button
              size="sm"
              disabled={busy || disabled || !proposal.canSave}
              onClick={() => void accept()}
            >
              {busy ? 'Saving…' : 'Accept'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}

export function BotPolicies({
  botId,
  onDirtyChange,
}: {
  botId: string;
  onDirtyChange?(dirty: boolean): void;
}) {
  const endpoint = `/api/bots/${botId}/policies`;
  const resource = usePageData<ScopedPolicySettings>(endpoint);
  const data = resource.data;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    onDirtyChange?.(busy || composing);
  }, [busy, composing, onDirtyChange]);
  async function reload() {
    const next = await api<ScopedPolicySettings>(endpoint);
    resource.update(() => next);
  }
  async function saveRules(rules: PolicyRule[]) {
    if (!data) return;
    setBusy(true);
    setMessage('');
    try {
      const next = await api<ScopedPolicySettings>(endpoint, {
        method: 'PUT',
        body: JSON.stringify({ revision: data.revision, rules }),
      });
      resource.update(() => next);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setMessage('These rules changed somewhere else. Here’s the latest — try again.');
        await reload().catch(() => undefined);
      } else setMessage(`Couldn’t save: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }
  const own = grouped(data?.rules.filter((rule) => rule.enabled) ?? []);
  const inherited = grouped(data?.inherited.filter((rule) => rule.enabled) ?? []);
  const missing = suggestions.filter(
    (entry) =>
      ![...own, ...inherited].some(
        (rule) => !rule.emailProtection && ruleLabel(rule) === entry.label,
      ),
  );
  return (
    <div className="bot-rules">
      <p className="panel-note">
        Rules this bot can never break. They can only limit what it does, never give it more.
      </p>
      {resource.error && !data && (
        <Notice>
          {resource.error}{' '}
          <Button size="sm" variant="ghost" onClick={() => void resource.refresh()}>
            Try again
          </Button>
        </Notice>
      )}
      {!data && !resource.error && <Loading label="Loading rules…" />}
      {data && (
        <div className="rule-chips" aria-label="Active rules" role="list">
          {inherited.map((rule) => (
            <span role="listitem" key={rule.id}>
              <RuleChip rule={rule} locked />
            </span>
          ))}
          {own.map((rule) => (
            <span role="listitem" key={rule.id}>
              <RuleChip
                rule={rule}
                disabled={busy}
                onRemove={() =>
                  void saveRules(
                    data.rules.filter((entry) => !(entry.enabled && sameChip(entry, rule))),
                  )
                }
              />
            </span>
          ))}
          {!own.length && !inherited.length && <span className="rules-empty">No rules yet.</span>}
          {missing.map((entry) => (
            <span role="listitem" key={entry.label}>
              <button
                type="button"
                className="rule-chip rule-chip-suggest"
                disabled={busy}
                aria-label={`Add rule ${entry.label}`}
                onClick={() => {
                  const existing = data.rules.find((rule) => ruleLabel(rule) === entry.label);
                  void saveRules(
                    existing
                      ? data.rules.map((rule) =>
                          rule.id === existing.id ? { ...rule, enabled: true } : rule,
                        )
                      : [
                          ...data.rules,
                          {
                            id: crypto.randomUUID(),
                            name: entry.label,
                            effect: entry.effect,
                            enabled: true,
                            botId,
                            match: { action: entry.action },
                          },
                        ],
                  );
                }}
              >
                <Plus size={12} aria-hidden="true" />
                {entry.label}
              </button>
            </span>
          ))}
        </div>
      )}
      {message && <p className="rules-question">{message}</p>}
      {data && (
        <PlainEnglish
          surface="policies"
          botId={botId}
          disabled={busy}
          placeholder="Add a rule in plain English, e.g. Never delete emails. Ask me before archiving mail from people I know."
          onDirtyChange={setComposing}
          onSaved={() => reload().catch(() => undefined)}
          renderChanges={(proposal) => {
            if (proposal.target !== 'policies')
              return <p className="panel-note">This changes how the bot decides, not its rules.</p>;
            const added = (proposal.rules ?? []).filter(
              (rule) => !data.rules.some((entry) => entry.id === rule.id),
            );
            const chips = grouped(added);
            return (
              <div className="rule-chips" aria-label="Proposed rules">
                {chips.map((rule) => (
                  <span className="rule-chip-new" key={rule.id}>
                    <RuleChip rule={rule} locked={false} disabled />
                  </span>
                ))}
                {!added.length && <span className="rules-empty">No new rules.</span>}
              </div>
            );
          }}
        />
      )}
    </div>
  );
}

export function BotDecisions({
  botId,
  onDirtyChange,
}: {
  botId: string;
  onDirtyChange?(dirty: boolean): void;
}) {
  const endpoint = `/api/bots/${botId}/decisions`;
  const resource = usePageData<DecisionsResponse>(endpoint);
  const data = resource.data;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    onDirtyChange?.(busy || composing);
  }, [busy, composing, onDirtyChange]);
  async function reload() {
    const next = await api<DecisionsResponse>(endpoint);
    resource.update(() => next);
  }
  async function choose(purpose: DecisionPurpose, setting: DecisionSetting | null) {
    if (!data) return;
    setBusy(true);
    setMessage('');
    const settings = Object.fromEntries(data.purposes.map((entry) => [entry.purpose, entry.saved]));
    settings[purpose] = setting;
    try {
      const next = await api<DecisionsResponse>(endpoint, {
        method: 'PUT',
        body: JSON.stringify({ revision: data.revision, settings }),
      });
      resource.update(() => next);
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setMessage('This changed somewhere else. Here’s the latest — try again.');
        await reload().catch(() => undefined);
      } else setMessage(`Couldn’t save: ${errorMessage(error)}`);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="bot-rules">
      <p className="panel-note">When this bot should stop and ask you instead of guessing.</p>
      {resource.error && !data && (
        <Notice>
          {resource.error}{' '}
          <Button size="sm" variant="ghost" onClick={() => void resource.refresh()}>
            Try again
          </Button>
        </Notice>
      )}
      {!data && !resource.error && <Loading label="Loading…" />}
      {data && (
        <ul className="decision-rows">
          {data.purposes.map((entry) => {
            const available = entry.choices.filter((choice) => choice.available);
            const custom = Boolean(entry.saved);
            const current = entry.choices.find(
              (choice) => identity(choice.setting) === identity(entry.saved),
            );
            const id = `bot-decision-${entry.purpose}`;
            return (
              <li key={entry.purpose} className="decision-row">
                <div className="decision-row-head">
                  <span id={id} title={decisionPurposeInfo[entry.purpose].description}>
                    {purposeLabels[entry.purpose]}
                  </span>
                  <div className="segmented" role="radiogroup" aria-labelledby={id}>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={!custom}
                      disabled={busy}
                      onClick={() => custom && void choose(entry.purpose, null)}
                    >
                      Nod’s default
                    </button>
                    <button
                      type="button"
                      role="radio"
                      aria-checked={custom}
                      disabled={busy || (!custom && !available.length)}
                      title={available.length ? undefined : 'Connect a model to choose your own'}
                      onClick={() => !custom && void choose(entry.purpose, available[0]!.setting)}
                    >
                      Custom
                    </button>
                  </div>
                </div>
                {custom ? (
                  <select
                    className="input decision-row-select"
                    aria-label={`Who decides: ${purposeLabels[entry.purpose]}`}
                    value={identity(entry.saved)}
                    disabled={busy}
                    onChange={(event) => {
                      const next = entry.choices.find(
                        (choice) => identity(choice.setting) === event.target.value,
                      );
                      if (next) void choose(entry.purpose, next.setting);
                    }}
                  >
                    {!current && <option value={identity(entry.saved)}>Not available now</option>}
                    {entry.choices.map((choice) => (
                      <option
                        key={choice.id}
                        value={identity(choice.setting)}
                        disabled={!choice.available}
                      >
                        {choice.name}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="decision-row-value">
                    {entry.source === 'platform'
                      ? `Same as your other bots · ${entry.effective}`
                      : entry.effective}
                  </span>
                )}
                {!entry.available && (
                  <span className="decision-row-warn">Not working right now — it won’t guess.</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {message && <p className="rules-question">{message}</p>}
      {data && (
        <PlainEnglish
          surface="decisions"
          botId={botId}
          disabled={busy}
          placeholder="Describe how it should decide, e.g. Ask me before anything involving money."
          onDirtyChange={setComposing}
          onSaved={() => reload().catch(() => undefined)}
          renderChanges={(proposal) => {
            if (proposal.target === 'policies') {
              const added = (proposal.rules ?? []).filter(
                (rule) => !rule.botId || rule.botId === botId,
              );
              return (
                <p className="panel-note">
                  This becomes a rule under Policies
                  {added.length ? `: ${added.map(ruleLabel).slice(-3).join(', ')}` : ''}.
                </p>
              );
            }
            const changed = data.purposes.filter(
              (entry) => identity(proposal.settings?.[entry.purpose]) !== identity(entry.saved),
            );
            return (
              <ul className="rules-clauses">
                {changed.map((entry) => {
                  const next = proposal.settings?.[entry.purpose];
                  return (
                    <li key={entry.purpose}>
                      <strong>{purposeLabels[entry.purpose]}</strong>
                      <span>
                        →{' '}
                        {next
                          ? (entry.choices.find(
                              (choice) => identity(choice.setting) === identity(next),
                            )?.name ?? 'Custom')
                          : 'Nod’s default'}
                      </span>
                    </li>
                  );
                })}
              </ul>
            );
          }}
        />
      )}
    </div>
  );
}
