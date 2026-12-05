import { useEffect, useRef, useState } from 'react';
import type { BotSetupResponse } from '../../shared/bot-setup';
import type { Bot } from '../../shared/bots';
import type { Message } from '../../shared/contracts';
import { api, errorMessage } from '../lib/api';
import { guardNavigation } from '../lib/navigation';
import { BotToolAccessSettings } from './bot-tool-access';
import { Policies } from '../pages/policies';
import { Decisions } from '../pages/decisions';
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
  Field,
  Loading,
  Notice,
} from './ui';

export function BotSetup({
  bot,
  refresh,
  messages = [],
}: {
  bot: Bot;
  refresh(): Promise<void>;
  messages?: Message[];
}) {
  const [data, setData] = useState<BotSetupResponse>();
  const [objective, setObjective] = useState(bot.objective);
  const [instructions, setInstructions] = useState(bot.instructions);
  const [chatOnly, setChatOnly] = useState(false);
  const [discussion, setDiscussion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [policyDirty, setPolicyDirty] = useState(false);
  const [decisionDirty, setDecisionDirty] = useState(false);
  const [accessDirty, setAccessDirty] = useState(false);
  const [exit, setExit] = useState<{ run(): void }>();
  const dirty =
    policyDirty ||
    decisionDirty ||
    accessDirty ||
    Boolean(discussion.trim()) ||
    objective !== (data?.review?.objective ?? bot.objective) ||
    instructions !== (data?.review?.instructions ?? bot.instructions);
  const current = useRef({ dirty, busy });
  current.current = { dirty, busy };
  const endpoint = `/api/bots/${bot.id}/setup`;
  async function load() {
    const next = await api<BotSetupResponse>(endpoint);
    setData(next);
    return next;
  }
  useEffect(() => {
    let active = true;
    void api<BotSetupResponse>(`${endpoint}/answers`, {
      method: 'POST',
      body: JSON.stringify({ action: 'start_setup' }),
    })
      .then((next) => {
        if (active) setData(next);
      })
      .catch((cause) => {
        if (active) setError(errorMessage(cause));
      });
    return () => {
      active = false;
    };
  }, [endpoint]);
  useEffect(() => {
    void load().catch((cause) => setError(errorMessage(cause)));
  }, [bot.setup.revision]);
  useEffect(
    () =>
      guardNavigation((_path, run) => {
        if (!current.current.dirty && !current.current.busy) return true;
        setExit({ run });
        return false;
      }),
    [],
  );
  useEffect(() => {
    const unload = (event: BeforeUnloadEvent) => {
      if (current.current.dirty || current.current.busy) event.preventDefault();
    };
    window.addEventListener('beforeunload', unload);
    return () => window.removeEventListener('beforeunload', unload);
  }, []);
  async function write(path: string, body: unknown) {
    setBusy(true);
    setError('');
    try {
      setData(
        await api<BotSetupResponse>(`${endpoint}/${path}`, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      );
      await refresh();
    } catch (cause) {
      setError(
        `${errorMessage(cause)} Your inputs are kept. Reload the review before another save.`,
      );
    } finally {
      setBusy(false);
    }
  }
  async function discuss() {
    if (!discussion.trim() || busy) return;
    setBusy(true);
    setError('');
    try {
      await api('/api/messages', {
        method: 'POST',
        body: JSON.stringify({
          botId: bot.id,
          setupOnly: true,
          text: discussion,
          attachmentIds: [],
          clientMessageId: crypto.randomUUID(),
        }),
      });
      setDiscussion('');
      await refresh();
    } catch (cause) {
      setError(
        `${errorMessage(cause)} The setup message was not replayed. Reload chat before sending again.`,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="content-page secondary-page" data-analytics-private aria-label="Bot setup">
      <h2>Finish {bot.name}’s setup before it works</h2>
      <p>
        Only setup is available. No mailbox, browser, sandbox, delegation or ordinary task runs
        here. Saved answers resume when you return. No credentials are requested in this chat.
      </p>
      {error && <Notice>{error}</Notice>}
      {!data ? (
        <Loading label="Loading saved setup…" />
      ) : (
        <>
          <Notice kind="info">{data.question}</Notice>
          <details>
            <summary>Setup conversation · guidance only, no automatic saves</summary>
            <p>
              The bot asks about the next saved setup section. Messages never save an answer, change
              settings or finish setup. Use the explicit controls below.
            </p>
            <div aria-label="Recent setup chat" data-analytics-private>
              {messages.slice(-6).map((message) => (
                <p key={message.id} style={{ whiteSpace: 'pre-wrap' }}>
                  <strong>{message.role === 'user' ? 'You' : bot.name}: </strong>
                  {message.text}
                </p>
              ))}
            </div>
            <Field label="Discuss setup (never enter credentials)">
              <textarea
                className="input"
                rows={3}
                value={discussion}
                maxLength={2000}
                disabled={busy}
                onChange={(event) => setDiscussion(event.target.value)}
              />
            </Field>
            <Button
              variant="outline"
              disabled={busy || !discussion.trim()}
              onClick={() => void discuss()}
            >
              Ask about setup
            </Button>
          </details>
          <fieldset disabled={busy}>
            <Field label="One-line objective">
              <textarea
                className="input"
                rows={2}
                maxLength={2000}
                value={objective}
                onChange={(event) => setObjective(event.target.value)}
              />
            </Field>
            <Button
              variant="outline"
              onClick={() =>
                void write('answers', {
                  action: 'save_setup_answer',
                  revision: data.revision,
                  field: 'objective',
                  value: objective,
                })
              }
            >
              Save objective answer
            </Button>
            <Field label="Instructions (guidance, not authority)">
              <textarea
                className="input"
                rows={4}
                maxLength={2000}
                value={instructions}
                onChange={(event) => setInstructions(event.target.value)}
              />
            </Field>
            <Button
              variant="outline"
              onClick={() =>
                void write('answers', {
                  action: 'save_setup_answer',
                  revision: data.revision,
                  field: 'instructions',
                  value: instructions,
                })
              }
            >
              Save instructions answer
            </Button>
          </fieldset>
          <details>
            <summary>Apps and tools · existing accounts only</summary>
            <BotToolAccessSettings
              key={bot.id}
              bot={bot}
              onDirtyChange={setAccessDirty}
              onSaved={() => {
                void refresh()
                  .then(load)
                  .catch((cause) => setError(errorMessage(cause)));
              }}
            />
            <Button
              variant="outline"
              disabled={busy || accessDirty}
              onClick={() =>
                void write('answers', {
                  action: 'review_setup_section',
                  revision: data.revision,
                  section: 'appsReviewed',
                })
              }
            >
              I reviewed app access
            </Button>
          </details>
          <details>
            <summary>Policies · mandatory inherited restrictions</summary>
            <Policies key={bot.id} botId={bot.id} onDirtyChange={setPolicyDirty} />
            <Button
              variant="outline"
              disabled={busy || policyDirty}
              onClick={() =>
                void write('answers', {
                  action: 'review_setup_section',
                  revision: data.revision,
                  section: 'policiesReviewed',
                })
              }
            >
              I reviewed policy coverage
            </Button>
          </details>
          <details>
            <summary>Decisions · ask rather than assume</summary>
            <Decisions key={bot.id} botId={bot.id} onDirtyChange={setDecisionDirty} />
            <Button
              variant="outline"
              disabled={busy || decisionDirty}
              onClick={() =>
                void write('answers', {
                  action: 'review_setup_section',
                  revision: data.revision,
                  section: 'decisionsReviewed',
                })
              }
            >
              I reviewed evaluator routing
            </Button>
          </details>
          {data.reason && <Notice>{data.reason}</Notice>}
          {data.review ? (
            <section aria-label="Exact setup review">
              <h3>Current saved review · revision {data.revision}</h3>
              <p>
                Objective:{' '}
                {data.review.objective || 'No objective — chat-only if explicitly chosen'}
              </p>
              <p style={{ whiteSpace: 'pre-wrap' }}>
                Instructions: {data.review.instructions || 'No extra instructions'}
              </p>
              <p>
                {data.review.toolAccess.grants.length} finite app grants. No new or future
                connections are granted. Missing required accounts must be connected separately in
                Apps, not silently skipped.
              </p>
              <p>
                Platform restrictions remain live. This bot’s saved policies are retained by the
                default shortcut. Using platform defaults resets only this bot’s evaluator overrides
                to inheritance; no safety check is disabled.
              </p>
              <details>
                <summary>Full settings, selected tools and inherited bundle</summary>
                <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                  {JSON.stringify(data.review, null, 2)}
                </pre>
              </details>
              <Button
                variant="outline"
                disabled={busy || dirty}
                onClick={() =>
                  void write('defaults', { action: 'use_platform_defaults', review: data.review })
                }
              >
                Use displayed platform defaults
              </Button>
              <label>
                <Checkbox
                  checked={chatOnly}
                  disabled={busy || Boolean(data.review.toolAccess.grants.length)}
                  onChange={(event) => setChatOnly(event.target.checked)}
                />
                I explicitly choose chat-only setup with no connected app access
              </label>
              <p>
                Finish setup records this exact current configuration. It does not execute the
                objective, connect an account, approve a send or replay paused work.
              </p>
              <Button
                disabled={busy || dirty || (!data.review.toolAccess.grants.length && !chatOnly)}
                onClick={() =>
                  void write('finish', { action: 'finish_setup', review: data.review, chatOnly })
                }
              >
                Finish setup
              </Button>
            </section>
          ) : (
            <p>
              Save a finite selection of exact tools, or remove app grants to choose chat-only
              setup. All/future grants cannot be accepted.
            </p>
          )}
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => void load().catch((cause) => setError(errorMessage(cause)))}
          >
            Reload current review (keep inputs)
          </Button>
        </>
      )}
      <Dialog
        open={Boolean(exit)}
        onOpenChange={(open) => {
          if (!open) setExit(undefined);
        }}
      >
        <DialogContent>
          <DialogTitle>{busy ? 'Setup is saving' : 'Leave unsaved setup?'}</DialogTitle>
          <DialogDescription>
            {busy
              ? 'Wait for the current save before leaving.'
              : 'Saved answers stay; unsaved inputs and proposals will be lost.'}
          </DialogDescription>
          <Button variant="outline" onClick={() => setExit(undefined)}>
            Keep setting up
          </Button>
          {!busy && (
            <Button
              variant="destructive"
              onClick={() => {
                const next = exit;
                setExit(undefined);
                current.current.dirty = false;
                next?.run();
              }}
            >
              Discard unsaved inputs
            </Button>
          )}
        </DialogContent>
      </Dialog>
    </section>
  );
}
