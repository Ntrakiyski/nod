import { useEffect, useRef, useState } from 'react';
import type { Bot } from '../../shared/bots';
import type { AppState, Connection } from '../../shared/contracts';
import {
  policyDescriptorSchema,
  policyMatchSchema,
  policySettingsSchema,
  type PolicyDescriptor,
  type PolicyResult,
  type PolicyRule,
  type PolicySettings,
  type ScopedPolicySettings,
} from '../../shared/policies';
import { Plus } from '../components/icons';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Field,
  Input,
  Loading,
  Notice,
  Switch,
} from '../components/ui';
import { usePageData } from '../hooks/use-page-data';
import { api, ApiError, errorMessage, post } from '../lib/api';
import { guardNavigation } from '../lib/navigation';
import { SettingsProposal } from '../components/settings-proposal';
import { outlookEmailAdapter } from '../../shared/email';

const effects = { allow: 'Normal Trust', ask: 'Ask every time', deny: 'Deny' } as const;
const templates = [
  { name: 'Ask for all actions', action: '*', effect: 'ask' },
  { name: 'Normal Trust for all actions', action: '*', effect: 'allow' },
  { name: 'Deny connected CLI', action: 'CONNECTED_CLI', effect: 'deny' },
  { name: 'Ask for browser checks', action: 'NOD_browser', effect: 'ask' },
  { name: 'Exact action', action: '', effect: 'ask' },
] as const;

function normalizedDescriptor(value: PolicyDescriptor): PolicyDescriptor {
  return { ...value, host: value.host?.trim().toLowerCase().replace(/\.$/, '') || undefined };
}

function normalizedSettings(value: PolicySettings): PolicySettings {
  return {
    revision: value.revision,
    rules: value.rules.map((rule) => ({ ...rule, match: normalizedDescriptor(rule.match) })),
  };
}

function ScopeFields({
  value,
  onChange,
  connections,
}: {
  value: PolicyDescriptor;
  onChange(value: PolicyDescriptor): void;
  connections: Connection[];
}) {
  const selected = connections.find((connection) => connection.connectionId === value.connectionId);
  const paths = selected?.accessPaths ?? [];
  return (
    <div className="policy-grid">
      <Field label="Connection">
        <select
          className="input"
          value={value.connectionId ?? ''}
          onChange={(event) =>
            onChange({ ...value, connectionId: event.target.value || undefined, pathId: undefined })
          }
        >
          <option value="">Any connection</option>
          {value.connectionId && !selected && (
            <option value={value.connectionId}>Unavailable connection (retained)</option>
          )}
          {connections.map((connection) => (
            <option key={connection.connectionId} value={connection.connectionId}>
              {connection.name}
              {connection.accountName ? ` · ${connection.accountName}` : ''}
              {connection.status !== 'connected' ? ' (disconnected)' : ''}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Access path">
        <select
          className="input"
          value={value.pathId ?? ''}
          disabled={!value.connectionId}
          onChange={(event) => onChange({ ...value, pathId: event.target.value || undefined })}
        >
          <option value="">Any access path</option>
          {value.pathId && !paths.some((path) => path.id === value.pathId) && (
            <option value={value.pathId}>Unavailable path (retained)</option>
          )}
          {paths.map((path, index) => (
            <option key={path.id} value={path.id}>
              {path.kind.toUpperCase()} · {index + 1}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Tool name" hint="Optional exact tool name; not a description of what it does.">
        <Input
          value={value.tool ?? ''}
          maxLength={200}
          onChange={(event) => onChange({ ...value, tool: event.target.value || undefined })}
          placeholder="Any tool"
        />
      </Field>
      <Field
        label="Website host"
        hint="Optional exact host, without a URL, port, path or wildcard. Case and a final dot are normalized."
      >
        <Input
          value={value.host ?? ''}
          maxLength={253}
          onChange={(event) => onChange({ ...value, host: event.target.value || undefined })}
          onBlur={() => onChange(normalizedDescriptor(value))}
          placeholder="example.com"
          autoCapitalize="none"
          spellCheck={false}
        />
      </Field>
    </div>
  );
}

function BotScope({
  value,
  bots,
  onChange,
  preview = false,
}: {
  value?: string;
  bots: Bot[];
  onChange(value: string | undefined): void;
  preview?: boolean;
}) {
  return (
    <Field label={preview ? 'Test in' : 'Applies to'}>
      <select
        className="input"
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value || undefined)}
      >
        <option value="">
          {preview ? 'Main chat (global rules only)' : 'Everywhere (main chat and all bots)'}
        </option>
        {value && !bots.some((bot) => bot.id === value) && (
          <option value={value}>Unavailable bot (retained)</option>
        )}
        {bots.map((bot) => (
          <option key={bot.id} value={bot.id}>
            {bot.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function Policies({
  botId,
  onDirtyChange,
}: { botId?: string; onDirtyChange?(dirty: boolean): void } = {}) {
  const endpoint = botId ? `/api/bots/${botId}/policies` : '/api/policies';
  const settings = usePageData<PolicySettings | ScopedPolicySettings>(endpoint);
  const inventory = usePageData<AppState>('/api/state');
  const bots = inventory.data?.bots ?? [];
  const apps = usePageData<Connection[]>('/api/apps');
  const [draft, setDraft] = useState<PolicySettings | null>(null);
  const [baseline, setBaseline] = useState<PolicySettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [saveError, setSaveError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [saved, setSaved] = useState(false);
  const [template, setTemplate] = useState(0);
  const [emailAccount, setEmailAccount] = useState('');
  const [test, setTest] = useState<PolicyDescriptor>({ action: 'NOD_browser' });
  const [testBot, setTestBot] = useState<string>();
  const [preview, setPreview] = useState<PolicyResult & { executes: false }>();
  const [previewError, setPreviewError] = useState('');
  const [previewing, setPreviewing] = useState(false);
  const [exit, setExit] = useState<{ run(): void }>();
  const [proposalDirty, setProposalDirty] = useState(false);
  const dirty = Boolean(draft && JSON.stringify(draft) !== JSON.stringify(baseline));
  const busy = saving || reloading;
  const current = useRef({ dirty: dirty || proposalDirty, busy });
  current.current = { dirty: dirty || proposalDirty, busy };
  useEffect(() => {
    onDirtyChange?.(dirty || proposalDirty || busy);
  }, [dirty, proposalDirty, busy, onDirtyChange]);
  const previewVersion = useRef(0);
  const connections = (apps.data ?? []).filter((connection) => connection.connectionId);
  useEffect(() => {
    if (!draft && settings.data) {
      setDraft(settings.data);
      setBaseline(settings.data);
    }
  }, [settings.data, draft]);
  useEffect(
    () =>
      botId
        ? undefined
        : guardNavigation((_path, proceed) => {
            if (!current.current.dirty && !current.current.busy) return true;
            setExit({ run: proceed });
            return false;
          }),
    [botId],
  );
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (current.current.dirty || current.current.busy) event.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, []);
  useEffect(() => {
    previewVersion.current++;
    setPreview(undefined);
    setPreviewError('');
  }, [draft, test, testBot]);
  function change(next: PolicySettings) {
    setDraft(next);
    setSaved(false);
    setSaveError('');
  }
  function edit(rule: PolicyRule) {
    if (draft)
      change({
        ...draft,
        rules: draft.rules.map((entry) => (entry.id === rule.id ? rule : entry)),
      });
  }
  async function reload() {
    setReloading(true);
    try {
      const next = await api<PolicySettings | ScopedPolicySettings>(endpoint);
      settings.update(() => next);
      setDraft(next);
      setBaseline(next);
      setConflict(false);
      setSaveError('');
      setSaved(false);
    } catch (error) {
      setSaveError(`Policies could not be reloaded: ${errorMessage(error)}`);
    } finally {
      setReloading(false);
    }
  }
  async function save() {
    if (!draft) return;
    const valid = policySettingsSchema.safeParse(normalizedSettings(draft));
    if (!valid.success) {
      setSaveError(`Policies could not be saved: ${valid.error.issues[0]?.message}`);
      return;
    }
    setSaving(true);
    setSaveError('');
    try {
      const next = await api<PolicySettings | ScopedPolicySettings>(endpoint, {
        method: 'PUT',
        body: JSON.stringify(valid.data),
      });
      settings.update(() => next);
      setDraft(next);
      setBaseline(next);
      setConflict(false);
      setSaved(true);
    } catch (error) {
      setConflict(error instanceof ApiError && error.status === 409);
      setSaveError(`Policies could not be saved: ${errorMessage(error)}`);
    } finally {
      setSaving(false);
    }
  }
  async function runPreview() {
    if (!draft) return;
    const valid = policySettingsSchema.safeParse(normalizedSettings(draft));
    const descriptor = policyDescriptorSchema.safeParse(normalizedDescriptor(test));
    const host = policyMatchSchema.shape.host.safeParse(normalizedDescriptor(test).host);
    if (!valid.success || !descriptor.success || !host.success || test.action.includes('*')) {
      setPreviewError(
        `Preview could not run: ${!valid.success ? valid.error.issues[0]?.message : !descriptor.success ? descriptor.error.issues[0]?.message : !host.success ? 'Enter a website host without a URL, port, path or wildcard.' : 'Use a concrete action without wildcards.'}`,
      );
      return;
    }
    const version = ++previewVersion.current;
    setPreviewing(true);
    setPreviewError('');
    setPreview(undefined);
    try {
      const result = await post<PolicyResult & { executes: false }>('/api/policies/preview', {
        descriptor: descriptor.data,
        botId: testBot,
        settings: valid.data,
      });
      if (version === previewVersion.current) setPreview(result);
    } catch (error) {
      if (version === previewVersion.current)
        setPreviewError(`Preview could not run: ${errorMessage(error)}`);
    } finally {
      setPreviewing(false);
    }
  }
  return (
    <div className="content-page secondary-page policies-page" data-analytics-private>
      <div className="secondary-heading">
        <p>Add boundaries without granting new permissions.</p>
        <div className="policy-actions">
          <Button
            variant="outline"
            disabled={busy}
            onClick={() =>
              dirty || proposalDirty ? setExit({ run: () => void reload() }) : void reload()
            }
          >
            {reloading ? 'Reloading…' : 'Reload'}
          </Button>
          <Button
            disabled={!dirty || busy || conflict || proposalDirty}
            onClick={() => void save()}
          >
            {saving ? 'Saving…' : 'Save policies'}
          </Button>
        </div>
      </div>
      <section className="policy-explanation" aria-label="How policies work">
        <p>
          <strong>Deny wins over Ask, then Normal Trust.</strong> Global rules and a bot’s own rules
          combine; a bot cannot override a global restriction.
        </p>
        <p>
          Normal Trust and no matching rule keep the usual owner authorization and safety checks.
          They never grant permission. Ask requires confirmation; background work cannot ask and is
          refused instead.
        </p>
        <p>
          Policies apply only to actions entering Trust. Browser rules cover those checked steps,
          not every click or page visit. Bot tool access is separate: a policy never enables a
          disabled tool.
        </p>
      </section>
      <SettingsProposal
        surface="policies"
        botId={botId}
        disabled={dirty || busy}
        onSaved={reload}
        onDirtyChange={setProposalDirty}
      />
      {botId && settings.data && 'inherited' in settings.data && (
        <section className="policy-explanation" aria-label="Locked platform policies">
          <h2>Inherited platform restrictions · locked</h2>
          <p>Only platform settings can change these. This bot cannot weaken them.</p>
          {settings.data.inherited.map((rule) => (
            <p key={rule.id}>
              <strong>{rule.name}</strong> ·{' '}
              {rule.enabled ? effects[rule.effect] : 'Disabled at platform'} ·{' '}
              {rule.emailProtection ? 'Reviewed Outlook protection' : rule.match.action}
            </p>
          ))}
          {!settings.data.inherited.length && (
            <p>No inherited policies. Normal Trust still applies.</p>
          )}
        </section>
      )}
      {settings.error && <Notice>{settings.error}</Notice>}
      {(inventory.error || apps.error) && (
        <Notice>
          Some choices could not be loaded:{' '}
          {[inventory.error, apps.error].filter(Boolean).join(' ')} Existing rules are retained.{' '}
          <Button
            variant="ghost"
            onClick={() => {
              void inventory.refresh();
              void apps.refresh();
            }}
          >
            Retry choices
          </Button>
        </Notice>
      )}
      {saveError && <Notice>{saveError}</Notice>}
      {conflict && (
        <Notice kind="info">
          Your draft is still here. Reload the latest saved policies before editing and saving
          again; reload discards this draft.
        </Notice>
      )}
      {saved && <Notice kind="success">Policies saved.</Notice>}
      {dirty && baseline && (
        <Notice kind="info">
          Not saved.{' '}
          {baseline.rules
            .filter(
              (rule) =>
                rule.enabled && !draft?.rules.some((next) => next.id === rule.id && next.enabled),
            )
            .map((rule) => rule.name)
            .join(', ') || 'Policy edits'}{' '}
          will change after explicit save. Disabling or removing a restriction stops that rule from
          protecting matching actions; inherited Deny and normal Trust remain.
        </Notice>
      )}
      {draft && settings.data && settings.data.revision !== draft.revision && !conflict && (
        <Notice kind="info">
          Saved policies changed elsewhere. Your draft has not been replaced. Reload to use the
          latest version.
        </Notice>
      )}
      {!draft ? (
        settings.loading ? (
          <Loading label="Loading policies…" />
        ) : (
          <Button variant="outline" onClick={() => void settings.refresh()}>
            Try again
          </Button>
        )
      ) : (
        <>
          <fieldset className="policy-editor" disabled={busy || proposalDirty}>
            <h2>{botId ? 'This bot’s additional restrictions' : 'Protection presets'}</h2>
            <Field label="Account for reviewed Outlook protection">
              <select
                className="input"
                value={emailAccount}
                onChange={(event) => setEmailAccount(event.target.value)}
              >
                <option value="">Choose an existing Outlook account</option>
                {connections
                  .filter((account) => account.slug === 'outlook' && account.accountEmail)
                  .map((account) => (
                    <option key={account.connectionId} value={account.connectionId}>
                      {account.name} · {account.accountEmail}
                    </option>
                  ))}
              </select>
            </Field>
            <Button
              variant="outline"
              disabled={!emailAccount}
              onClick={() =>
                change({
                  ...draft,
                  rules: [
                    ...draft.rules,
                    {
                      id: crypto.randomUUID(),
                      name: 'Prepare messages; review every send',
                      enabled: true,
                      effect: 'ask',
                      ...(botId ? { botId } : {}),
                      match: { action: '*', connectionId: emailAccount },
                      emailProtection: outlookEmailAdapter,
                    },
                  ],
                })
              }
            >
              Draft reviewed Outlook preset
            </Button>
            <p>
              Finite reads/drafts; full approval for literal new-message sends. Unknown, mutable-ID
              and raw bypass routes are denied. No account connection, tool grant or email send is
              performed here.
            </p>
            <div className="policy-toolbar">
              <Field label="Start with a template">
                <select
                  className="input"
                  value={template}
                  onChange={(event) => setTemplate(Number(event.target.value))}
                >
                  {templates.map((entry, index) => (
                    <option key={entry.name} value={index}>
                      {entry.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Button
                variant="outline"
                disabled={draft.rules.length >= 200}
                onClick={() => {
                  const entry = templates[template]!;
                  change({
                    ...draft,
                    rules: [
                      ...draft.rules,
                      {
                        id: crypto.randomUUID(),
                        name: entry.name,
                        effect: entry.effect,
                        enabled: true,
                        ...(botId ? { botId } : {}),
                        match: { action: entry.action },
                      },
                    ],
                  });
                }}
              >
                <Plus size={16} />
                Add policy
              </Button>
            </div>
            <p className="policy-note">
              Templates match technical action or method identifiers, not meanings such as “delete
              files”. An exact action rule covers every call to that method matching the other
              filters, regardless of its intended outcome. All filled filters must match. Changes
              take effect only after saving.
            </p>
            {!draft.rules.length && (
              <div className="policy-empty">
                <h2>No policies yet</h2>
                <p>
                  Normal Trust applies everywhere. Add a policy to ask more often or deny matching
                  actions.
                </p>
              </div>
            )}
            {draft.rules.map((rule, index) => (
              <section className="policy-card" key={rule.id} aria-label={`Policy ${index + 1}`}>
                <div className="policy-card-top">
                  <strong>Policy {index + 1}</strong>
                  <label className="policy-toggle">
                    <Switch
                      checked={rule.enabled}
                      onCheckedChange={(enabled) => edit({ ...rule, enabled })}
                    />
                    {rule.enabled ? 'Enabled' : 'Disabled'}
                  </label>
                  <Button
                    variant="ghost"
                    onClick={() =>
                      change({
                        ...draft,
                        rules: draft.rules.filter((entry) => entry.id !== rule.id),
                      })
                    }
                  >
                    Remove
                  </Button>
                </div>
                <div className="policy-grid">
                  <Field label="Name">
                    <Input
                      value={rule.name}
                      maxLength={120}
                      onChange={(event) => edit({ ...rule, name: event.target.value })}
                    />
                  </Field>
                  <Field label="Effect">
                    <select
                      className="input"
                      value={rule.effect}
                      disabled={Boolean(rule.emailProtection)}
                      onChange={(event) =>
                        edit({ ...rule, effect: event.target.value as PolicyRule['effect'] })
                      }
                    >
                      {Object.entries(effects).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </Field>
                  {!botId && (
                    <BotScope
                      value={rule.botId}
                      bots={bots}
                      onChange={(botId) => edit({ ...rule, botId })}
                    />
                  )}
                </div>
                {rule.emailProtection ? (
                  <p>
                    Reviewed Outlook preset · finite reads/drafts, complete approval for literal
                    sends; unknown and mutable-ID routes denied. Disable/remove only by explicit
                    save.
                  </p>
                ) : (
                  <details className="policy-advanced" open={!rule.match.action || undefined}>
                    <summary>
                      Action and optional filters ·{' '}
                      <code>{rule.match.action || 'Action required'}</code>
                    </summary>
                    <Field
                      label="Action identifier"
                      hint="Exact action or method (NOD_browser), trailing prefix wildcard (NOD_*), or * for all actions. Case-sensitive, not semantic outcome matching."
                    >
                      <Input
                        value={rule.match.action}
                        maxLength={200}
                        autoCapitalize="none"
                        spellCheck={false}
                        onChange={(event) =>
                          edit({ ...rule, match: { ...rule.match, action: event.target.value } })
                        }
                      />
                    </Field>
                    <ScopeFields
                      value={rule.match}
                      connections={connections}
                      onChange={(match) => edit({ ...rule, match })}
                    />
                  </details>
                )}
              </section>
            ))}
          </fieldset>
          {!botId && (
            <section className="policy-preview" aria-labelledby="policy-preview-title">
              <h2 id="policy-preview-title">Preview this draft</h2>
              <p className="policy-note">
                Test a synthetic action descriptor. This only matches rules: no model, app, browser
                or action is run, and nothing is saved. It does not predict the final Trust
                decision.
              </p>
              <div className="policy-grid">
                <Field label="Test action" hint="One concrete action, without wildcards.">
                  <Input
                    value={test.action}
                    maxLength={200}
                    autoCapitalize="none"
                    spellCheck={false}
                    onChange={(event) => setTest({ ...test, action: event.target.value })}
                  />
                </Field>
                <BotScope preview value={testBot} bots={bots} onChange={setTestBot} />
              </div>
              <details className="policy-advanced">
                <summary>Optional test filters</summary>
                <ScopeFields value={test} connections={connections} onChange={setTest} />
              </details>
              <Button
                variant="outline"
                disabled={previewing || busy}
                onClick={() => void runPreview()}
              >
                {previewing ? 'Checking…' : 'Preview draft'}
              </Button>
              {previewError && <Notice>{previewError}</Notice>}
              {preview && (
                <Notice kind="info">
                  <strong>{effects[preview.effect]}</strong>
                  {preview.ruleIds.length ? (
                    <span>
                      {' '}
                      · Matching winning policies:{' '}
                      {preview.ruleIds
                        .map(
                          (id) =>
                            draft.rules.find((rule) => rule.id === id)?.name ??
                            'Unavailable policy',
                        )
                        .join(', ')}
                      .
                    </span>
                  ) : (
                    <span> · No matching policy.</span>
                  )}{' '}
                  {preview.effect === 'allow'
                    ? 'Usual Trust and tool-access checks still apply.'
                    : preview.effect === 'ask'
                      ? 'Confirmation is required; background work is refused instead.'
                      : 'The matching action is refused.'}{' '}
                  Nothing was executed.
                </Notice>
              )}
            </section>
          )}
          <p className="policy-note" role="status">
            {dirty ? 'Unsaved changes' : 'All changes saved'} · Revision {draft.revision}
          </p>
        </>
      )}
      <Dialog
        open={Boolean(exit)}
        onOpenChange={(open) => {
          if (!open) setExit(undefined);
        }}
      >
        <DialogContent>
          <DialogTitle>{busy ? 'Policies are updating' : 'Discard unsaved policies?'}</DialogTitle>
          <DialogDescription>
            {busy
              ? 'Wait for the current request to finish before leaving or reloading.'
              : 'Your unsaved changes will be lost. Saved policies will not change.'}
          </DialogDescription>
          <div className="policy-actions">
            <Button variant="outline" onClick={() => setExit(undefined)}>
              Keep editing
            </Button>
            {!busy && (
              <Button
                variant="destructive"
                onClick={() => {
                  const action = exit;
                  setExit(undefined);
                  action?.run();
                }}
              >
                Discard changes
              </Button>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
