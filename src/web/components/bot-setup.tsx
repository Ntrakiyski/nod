import { useEffect, useState, type ReactNode } from 'react';
import { botSetupSteps, type BotSetupResponse } from '../../shared/bot-setup';
import type { Bot, BotToolAccess } from '../../shared/bots';
import type { Connection, McpToolSummary } from '../../shared/contracts';
import type { SettingsProposal } from '../../shared/settings-proposals';
import { usePageData } from '../hooks/use-page-data';
import { api, errorMessage } from '../lib/api';
import { navigate } from '../lib/navigation';
import { BotAvatar } from './bot-avatar';
import { ServiceLogo } from './service-logo';
import { Button, Notice } from './ui';
import { usePanel } from './bots';

type Grant = Extract<BotToolAccess, { mode: 'selected' }>['grants'][number];
type Ask = (text: string) => void;

const sensitive = (tool: McpToolSummary) =>
  tool.operation === 'Delete' || /send|delete|remove|trash|unsubscribe|forward/i.test(tool.name);
const label = (name: string) => name.replace(/[_-]+/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
const statusLabel = {
  enforced: 'Always enforced',
  'judgment-dependent': 'Depends on judgment',
  unsupported: 'Not supported yet',
} as const;

export function useBotSetup(bot: Bot, version: string) {
  const endpoint = `/api/bots/${bot.id}/setup`;
  const [data, setData] = useState<BotSetupResponse>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () =>
    api<BotSetupResponse>(endpoint)
      .then(setData)
      .catch((cause) => setError(errorMessage(cause)));
  useEffect(() => {
    void api<BotSetupResponse>(`${endpoint}/answers`, {
      method: 'POST',
      body: JSON.stringify({ action: 'start_setup' }),
    })
      .then(setData)
      .catch((cause) => setError(errorMessage(cause)));
  }, [endpoint]);
  useEffect(() => {
    void load();
  }, [version, bot.setup.revision]);
  async function run(work: (current: BotSetupResponse) => Promise<unknown>) {
    if (!data || busy) return;
    setBusy(true);
    setError('');
    try {
      await work(data);
      await load();
    } catch (cause) {
      setError(`${errorMessage(cause)} Nothing else changed.`);
      await load();
    } finally {
      setBusy(false);
    }
  }
  const write = (path: string, body: unknown) =>
    api<BotSetupResponse>(`${endpoint}/${path}`, { method: 'POST', body: JSON.stringify(body) });
  const review = (revision: number, section: string) =>
    write('answers', { action: 'review_setup_section', revision, section });
  return { data, error, busy, run, write, review };
}

export function BotSetupGreeting({ bot, question }: { bot: Bot; question?: string }) {
  return (
    <div className="bot-empty-chat">
      <BotAvatar id={bot.id} name={bot.name} avatar={bot.avatar} status={bot.status} size="lg" />
      <p>{question ?? `Hi, I’m ${bot.name}.`}</p>
    </div>
  );
}

export function BotSetupCards({
  bot,
  setup,
  ask,
  lastAssistant,
}: {
  bot: Bot;
  setup: ReturnType<typeof useBotSetup>;
  ask: Ask;
  lastAssistant?: string;
}) {
  const panel = usePanel();
  const { data, error, busy } = setup;
  if (!data) return error ? <Notice>{error}</Notice> : null;
  const step = Math.min(data.step, botSetupSteps.length);
  const card =
    step === 1 ? (
      <AboutCard key={data.revision} bot={bot} setup={setup} />
    ) : step === 2 ? (
      <AppsCard bot={bot} setup={setup} />
    ) : step === 3 ? (
      <RulesCard bot={bot} setup={setup} surface="policies" />
    ) : step === 4 ? (
      <RulesCard bot={bot} setup={setup} surface="decisions" />
    ) : (
      <SummaryCard bot={bot} setup={setup} />
    );
  return (
    <section className="setup-chat" aria-label={`${bot.name} setup`} data-analytics-private>
      <p className="setup-chat-progress" role="status">
        Step {step} of {botSetupSteps.length} · {botSetupSteps[step - 1]}
      </p>
      {lastAssistant !== data.question && data.step > 1 && (
        <p className="setup-chat-question">{data.question}</p>
      )}
      {card}
      {data.reason && step === 5 && <Notice kind="info">{data.reason}</Notice>}
      {error && <Notice>{error}</Notice>}
      <div className="setup-chat-chips">
        {(data.draft.followUps ?? []).map((item) => (
          <div key={item.question} className="setup-chat-followup">
            <span>{item.question}</span>
            {item.choices.map((choice) => (
              <button
                key={choice}
                type="button"
                className="setup-chip"
                disabled={busy}
                onClick={() => ask(`${item.question} ${choice}`)}
              >
                {choice}
              </button>
            ))}
          </div>
        ))}
        {step > 1 && step < 5 && data.review && (
          <button
            type="button"
            className="setup-chip"
            disabled={busy}
            onClick={() =>
              void setup.run((current) =>
                setup.write('defaults', {
                  action: 'use_platform_defaults',
                  review: current.review,
                }),
              )
            }
          >
            Skip — use recommended settings
          </button>
        )}
        <button type="button" className="setup-chip setup-chip-quiet" onClick={panel.toggle}>
          Edit details
        </button>
      </div>
    </section>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="action-card setup-card">
      <div className="action-card-header">
        <h3 className="action-card-title">{title}</h3>
      </div>
      <div className="setup-card-body">{children}</div>
    </div>
  );
}

function AboutCard({ bot, setup }: { bot: Bot; setup: ReturnType<typeof useBotSetup> }) {
  const { data, busy } = setup;
  const objective = data?.draft.objective || bot.objective;
  const instructions = data?.draft.instructions || bot.instructions;
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState({ objective, instructions });
  if (!objective) return null;
  const save = () =>
    setup.run(async (current) => {
      let revision = current.revision;
      for (const field of ['objective', 'instructions'] as const) {
        const value = (editing ? values : { objective, instructions })[field].trim();
        if (!value)
          throw new Error(`Add ${field === 'objective' ? 'a goal' : 'how I should work'}.`);
        revision = (
          await setup.write('answers', {
            action: 'save_setup_answer',
            revision,
            field,
            value,
          })
        ).revision;
      }
    });
  return (
    <Card
      title={data?.draft.job ? `Your ${data.draft.job.toLowerCase()} assistant` : 'What I’ll do'}
    >
      {editing ? (
        <>
          <label className="setup-field">
            Goal
            <textarea
              className="input"
              rows={2}
              value={values.objective}
              onChange={(event) => setValues({ ...values, objective: event.target.value })}
            />
          </label>
          <label className="setup-field">
            How I should work
            <textarea
              className="input"
              rows={4}
              value={values.instructions}
              onChange={(event) => setValues({ ...values, instructions: event.target.value })}
            />
          </label>
        </>
      ) : (
        <>
          <p>
            <strong>Goal:</strong> {objective}
          </p>
          <p className="setup-pre">
            <strong>How I’ll work:</strong> {instructions || 'Tell me how you’d like me to work.'}
          </p>
        </>
      )}
      <div className="setup-card-actions">
        <Button disabled={busy || (!editing && !instructions)} onClick={() => void save()}>
          {editing ? 'Save' : 'Looks right'}
        </Button>
        <Button variant="outline" disabled={busy} onClick={() => setEditing(!editing)}>
          {editing ? 'Cancel' : 'Change'}
        </Button>
      </div>
    </Card>
  );
}

function AccountTools({
  account,
  grant,
  suggested,
  onChange,
}: {
  account: Connection & { connectionId: string };
  grant: Grant;
  suggested: string[];
  onChange(grant: Grant): void;
}) {
  const path = account.accessPaths?.find((entry) => entry.kind === 'mcp');
  const url =
    account.managedTools || !path
      ? `/api/apps/${account.connectionId}/managed-tools`
      : `/api/apps/mcp/${account.connectionId}/${path.id}/tools`;
  const tools = usePageData<McpToolSummary[]>(url);
  useEffect(() => {
    if (!tools.data || grant.tools?.length) return;
    const wanted = suggested.map((name) => name.toLowerCase());
    const picks = tools.data.filter(
      (tool) =>
        !sensitive(tool) &&
        (wanted.length
          ? wanted.some((name) => tool.name.toLowerCase().includes(name))
          : tool.operation === 'Read'),
    );
    onChange({
      ...grant,
      pathId: account.managedTools ? undefined : path?.id,
      tools: picks.map((tool) => tool.name),
    });
  }, [tools.data]);
  if (tools.loading) return <p className="setup-muted">Loading tools…</p>;
  if (tools.error) return <Notice>{tools.error}</Notice>;
  return (
    <div className="setup-tool-chips">
      {(tools.data ?? []).map((tool) => {
        const on = grant.tools?.includes(tool.name) ?? false;
        return (
          <button
            key={tool.name}
            type="button"
            className={`setup-chip${on ? ' setup-chip-on' : ''}`}
            aria-pressed={on}
            title={tool.description}
            onClick={() =>
              onChange({
                ...grant,
                tools: on
                  ? (grant.tools ?? []).filter((name) => name !== tool.name)
                  : [...(grant.tools ?? []), tool.name],
              })
            }
          >
            {label(tool.name)}
            {sensitive(tool) && ' · careful'}
          </button>
        );
      })}
    </div>
  );
}

function AppsCard({ bot, setup }: { bot: Bot; setup: ReturnType<typeof useBotSetup> }) {
  const apps = usePageData<Connection[]>('/api/apps');
  const suggestions = setup.data?.draft.apps ?? [];
  const accounts = (apps.data ?? []).filter(
    (account): account is Connection & { connectionId: string } =>
      Boolean(account.connectionId) && !account.savedLogin,
  );
  const saved = bot.toolAccess.mode === 'selected' ? bot.toolAccess.grants : [];
  const [grants, setGrants] = useState<Grant[] | undefined>();
  const chosen =
    grants ??
    (saved.length
      ? saved
      : accounts
          .filter((account) => suggestions.some((item) => item.app.toLowerCase() === account.slug))
          .map((account) => ({ connectionId: account.connectionId, tools: [] as string[] })));
  const missing = suggestions.filter(
    (item) => !accounts.some((account) => account.slug === item.app.toLowerCase()),
  );
  const set = (connectionId: string, grant?: Grant) =>
    setGrants((previous) => [
      ...(previous ?? chosen).filter((entry) => entry.connectionId !== connectionId),
      ...(grant ? [grant] : []),
    ]);
  const confirm = (next: Grant[]) =>
    setup.run(async () => {
      await api(`/api/bots/${bot.id}/tool-access`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'selected', grants: next }),
      });
      const current = await api<BotSetupResponse>(`/api/bots/${bot.id}/setup`);
      await setup.review(current.revision, 'appsReviewed');
    });
  return (
    <Card title="Apps I’ll use">
      {apps.loading && <p className="setup-muted">Loading your apps…</p>}
      {apps.error && <Notice>{apps.error}</Notice>}
      {accounts.map((account) => {
        const grant = chosen.find((entry) => entry.connectionId === account.connectionId);
        return (
          <div key={account.connectionId} className="setup-app">
            <label className="setup-app-head">
              <input
                type="checkbox"
                className="checkbox"
                checked={Boolean(grant)}
                onChange={(event) =>
                  set(
                    account.connectionId,
                    event.target.checked
                      ? { connectionId: account.connectionId, tools: [] }
                      : undefined,
                  )
                }
              />
              <ServiceLogo slug={account.slug} connectionId={account.connectionId} size={20} />
              <span>
                {account.name}
                {account.accountEmail ? ` · ${account.accountEmail}` : ''}
              </span>
            </label>
            {grant && (
              <AccountTools
                account={account}
                grant={grant}
                suggested={
                  suggestions.find((item) => item.app.toLowerCase() === account.slug)?.tools ?? []
                }
                onChange={(next) => set(account.connectionId, next)}
              />
            )}
          </div>
        );
      })}
      {missing.map((item) => (
        <div key={item.app} className="setup-app setup-app-head">
          <ServiceLogo slug={item.app.toLowerCase()} size={20} />
          <span>{label(item.app)} isn’t connected yet.</span>
          <Button size="sm" variant="outline" onClick={() => navigate('/apps')}>
            Connect {label(item.app)}
          </Button>
        </div>
      ))}
      <p className="setup-muted">Sending and deleting stay off unless you turn them on.</p>
      <div className="setup-card-actions">
        <Button
          disabled={setup.busy || !chosen.length || chosen.some((grant) => !grant.tools?.length)}
          onClick={() => void confirm(chosen)}
        >
          Use these
        </Button>
        <Button variant="outline" disabled={setup.busy} onClick={() => void confirm([])}>
          No apps, just chat
        </Button>
      </div>
    </Card>
  );
}

function RulesCard({
  bot,
  setup,
  surface,
}: {
  bot: Bot;
  setup: ReturnType<typeof useBotSetup>;
  surface: 'policies' | 'decisions';
}) {
  const suggested =
    (surface === 'policies' ? setup.data?.draft.policies : setup.data?.draft.decisions) ?? '';
  const [text, setText] = useState(suggested);
  const [editing, setEditing] = useState(false);
  const [proposal, setProposal] = useState<SettingsProposal>();
  const [failure, setFailure] = useState('');
  const [working, setWorking] = useState(false);
  const section = surface === 'policies' ? 'policiesReviewed' : 'decisionsReviewed';
  async function draft(value: string) {
    if (!value.trim()) return;
    setWorking(true);
    setFailure('');
    setProposal(undefined);
    try {
      setProposal(
        await api<SettingsProposal>('/api/settings/proposals', {
          method: 'POST',
          body: JSON.stringify({ surface, text: value, botId: bot.id }),
        }),
      );
    } catch (cause) {
      setFailure(errorMessage(cause));
    } finally {
      setWorking(false);
    }
  }
  useEffect(() => {
    void draft(suggested);
  }, [suggested, surface]);
  const keep = () => setup.run((current) => setup.review(current.revision, section));
  const accept = () =>
    setup.run(async () => {
      await api('/api/settings/proposals/save', {
        method: 'POST',
        body: JSON.stringify({ id: proposal!.id, proposal }),
      });
      const current = await api<BotSetupResponse>(`/api/bots/${bot.id}/setup`);
      await setup.review(current.revision, section);
    });
  return (
    <Card title={surface === 'policies' ? 'My rules' : 'When I’ll ask you'}>
      {working && <p className="setup-muted">Writing this up…</p>}
      {failure && <Notice>{failure}</Notice>}
      {proposal?.clauses.map((clause, index) => (
        <div key={index} className="setup-rule">
          <span className={`setup-rule-status setup-rule-${clause.status}`}>
            {statusLabel[clause.status]}
          </span>
          <p>{clause.text}</p>
        </div>
      ))}
      {proposal?.questions.map((item) => (
        <p key={item} className="setup-muted">
          {item}
        </p>
      ))}
      {!suggested && !proposal && !working && (
        <p className="setup-muted">
          {surface === 'policies'
            ? 'I’ll always ask before anything risky. Add your own rules or keep the current ones.'
            : 'I’ll use the recommended settings: ask when something is unclear or risky.'}
        </p>
      )}
      {editing && (
        <textarea
          className="input"
          rows={3}
          value={text}
          placeholder={
            surface === 'policies'
              ? 'For example: never delete email; ask before sending anything'
              : 'For example: ask me before replying to someone new'
          }
          onChange={(event) => setText(event.target.value)}
        />
      )}
      <div className="setup-card-actions">
        {editing ? (
          <Button
            disabled={working || !text.trim()}
            onClick={() => {
              setEditing(false);
              void draft(text);
            }}
          >
            Suggest
          </Button>
        ) : proposal?.canSave ? (
          <Button disabled={setup.busy || working} onClick={() => void accept()}>
            Accept
          </Button>
        ) : (
          <Button disabled={setup.busy || working} onClick={() => void keep()}>
            {surface === 'decisions' ? 'Use recommended' : 'Keep current rules'}
          </Button>
        )}
        <Button variant="outline" disabled={setup.busy} onClick={() => setEditing(!editing)}>
          {editing ? 'Cancel' : 'Edit'}
        </Button>
        {proposal?.canSave && !editing && (
          <Button variant="ghost" disabled={setup.busy} onClick={() => void keep()}>
            {surface === 'decisions' ? 'Use recommended instead' : 'Keep current rules'}
          </Button>
        )}
      </div>
    </Card>
  );
}

function SummaryCard({ bot, setup }: { bot: Bot; setup: ReturnType<typeof useBotSetup> }) {
  const review = setup.data?.review;
  const apps = usePageData<Connection[]>('/api/apps');
  if (!review) return null;
  const grants = review.toolAccess.grants;
  const name = (id: string) =>
    apps.data?.find((account) => account.connectionId === id)?.name ?? 'App';
  return (
    <Card title={`${bot.name} is ready`}>
      <p>
        <strong>Goal:</strong> {review.objective}
      </p>
      <p className="setup-pre">
        <strong>How I’ll work:</strong> {review.instructions}
      </p>
      <p>
        <strong>Apps:</strong>{' '}
        {grants.length
          ? grants
              .map(
                (grant) =>
                  `${name(grant.connectionId)} (${(grant.tools ?? []).map(label).join(', ')})`,
              )
              .join('; ')
          : 'None — just chat'}
      </p>
      <p>
        <strong>Rules:</strong>{' '}
        {review.policies.rules.length
          ? `${review.policies.rules.length} rule${review.policies.rules.length === 1 ? '' : 's'}, plus Nod’s built-in safety checks`
          : 'Nod’s built-in safety checks'}
      </p>
      {setup.data?.draft.schedule && (
        <p>
          <strong>Later:</strong> after you finish, I’ll offer to set up “
          {setup.data.draft.schedule.text}”.
        </p>
      )}
      <p className="setup-muted">Finishing doesn’t start any work or send anything.</p>
      <div className="setup-card-actions">
        <Button
          disabled={setup.busy}
          onClick={() =>
            void setup.run((current) =>
              setup.write('finish', {
                action: 'finish_setup',
                review: current.review,
                chatOnly: !current.review?.toolAccess.grants.length,
              }),
            )
          }
        >
          Finish setup
        </Button>
      </div>
    </Card>
  );
}

export function ScheduleOffer({ bot, ask }: { bot: Bot; ask: Ask }) {
  const key = `nod.setup-schedule.${bot.id}`;
  const [data, setData] = useState<BotSetupResponse>();
  const [hidden, setHidden] = useState(() => window.localStorage.getItem(key) === 'done');
  useEffect(() => {
    if (!hidden)
      void api<BotSetupResponse>(`/api/bots/${bot.id}/setup`)
        .then(setData)
        .catch(() => {});
  }, [bot.id, hidden]);
  const schedule = data?.status === 'complete' ? data.draft.schedule : undefined;
  if (hidden || !schedule) return null;
  const close = () => {
    window.localStorage.setItem(key, 'done');
    setHidden(true);
  };
  return (
    <section className="setup-chat" data-analytics-private>
      <Card title="Set up a schedule?">
        <p>You mentioned: “{schedule.text}”.</p>
        <p className="setup-muted">I’ll ask you to confirm the exact schedule before it starts.</p>
        <div className="setup-card-actions">
          <Button
            onClick={() => {
              close();
              ask(`Please set up this schedule: ${schedule.text}`);
            }}
          >
            Set it up
          </Button>
          <Button variant="outline" onClick={close}>
            Not now
          </Button>
        </div>
      </Card>
    </section>
  );
}
