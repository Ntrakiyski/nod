import { useEffect, useState } from 'react';
import type { SettingsProposal as Proposal } from '../../shared/settings-proposals';
import type { Connection } from '../../shared/contracts';
import { usePageData } from '../hooks/use-page-data';
import { api, errorMessage } from '../lib/api';
import { Button, Field, Notice } from './ui';

export function SettingsProposal({
  surface,
  botId,
  disabled,
  onSaved,
  onDirtyChange,
}: {
  surface: 'policies' | 'decisions';
  botId?: string;
  disabled?: boolean;
  onSaved(): Promise<void>;
  onDirtyChange?(dirty: boolean): void;
}) {
  const accounts = usePageData<Connection[]>('/api/apps');
  const [text, setText] = useState('');
  const [connectionId, setConnectionId] = useState('');
  const [proposal, setProposal] = useState<Proposal>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [consumed, setConsumed] = useState(false);
  const dirty = Boolean(text || proposal) || busy;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  async function generate() {
    setBusy(true);
    setError('');
    setSaved(false);
    setConsumed(false);
    setProposal(undefined);
    try {
      setProposal(
        await api<Proposal>('/api/settings/proposals', {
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
  async function save() {
    if (!proposal || consumed) return;
    setBusy(true);
    setError('');
    setConsumed(true);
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
      setError(
        `${errorMessage(cause)} This draft remains visible; generate a new review before another save.`,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section
      className="settings-proposal"
      data-analytics-private
      aria-label="Plain-English settings"
    >
      <h2>
        {surface === 'policies'
          ? 'What must always stop or need my approval?'
          : 'When should Nod ask rather than assume?'}
      </h2>
      <p>
        Generate a draft, review each clause, then save explicitly. Model charges may apply. Manual
        controls remain available.
      </p>
      <fieldset disabled={busy || disabled}>
        <Field
          label={surface === 'policies' ? 'Boundaries and approval needs' : 'Decision behavior'}
        >
          <textarea
            className="input"
            rows={4}
            maxLength={8000}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setProposal(undefined);
              setSaved(false);
            }}
          />
        </Field>
        <Field label="Existing Outlook account (for email protection)">
          <select
            className="input"
            value={connectionId}
            onChange={(event) => {
              setConnectionId(event.target.value);
              setProposal(undefined);
            }}
          >
            <option value="">No account selected</option>
            {(accounts.data ?? [])
              .filter((account) => account.slug === 'outlook' && account.connectionId)
              .map((account) => (
                <option key={account.connectionId} value={account.connectionId}>
                  {account.name}
                  {account.accountEmail ? ` · ${account.accountEmail}` : ''}
                </option>
              ))}
          </select>
        </Field>
        {accounts.error && (
          <Notice>{accounts.error} No account will be connected automatically.</Notice>
        )}
        <div className="policy-actions">
          <Button disabled={!text.trim()} onClick={() => void generate()}>
            {busy ? 'Working…' : 'Generate proposal'}
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              setText('');
              setProposal(undefined);
              setError('');
            }}
          >
            Discard proposal
          </Button>
        </div>
      </fieldset>
      {disabled && <p>Save or discard manual edits before generating a separate proposal.</p>}
      {error && <Notice>{error}</Notice>}
      {saved && <Notice kind="success">Reviewed settings saved.</Notice>}
      {proposal && (
        <div aria-live="polite">
          <h3>
            Proposed {proposal.target} · {botId ? 'this bot only' : 'platform'}
          </h3>
          {proposal.target !== surface && (
            <Notice kind="info">
              This restriction belongs in Policies, not an evaluator. Saving changes Policies only.
            </Notice>
          )}
          <p>Not saved. Existing settings remain in force.</p>
          {proposal.clauses.map((clause, index) => (
            <section className="settings-clause" key={index}>
              <strong>
                {clause.status === 'enforced'
                  ? 'Enforced after save'
                  : clause.status === 'judgment-dependent'
                    ? 'Judgment-dependent'
                    : 'Unsupported — not protected'}
              </strong>
              <blockquote>{clause.text}</blockquote>
              <p>{clause.interpretation}</p>
            </section>
          ))}
          {proposal.questions.map((question, index) => (
            <Notice kind="info" key={index}>
              {question}
            </Notice>
          ))}
          <details>
            <summary>Exact settings to save</summary>
            <pre>{JSON.stringify(proposal.rules ?? proposal.settings, null, 2)}</pre>
          </details>
          <Button
            disabled={busy || disabled || !proposal.canSave || consumed}
            onClick={() => void save()}
          >
            Save reviewed {proposal.target}
          </Button>
        </div>
      )}
    </section>
  );
}
