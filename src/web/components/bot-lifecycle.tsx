import { useEffect, useState } from 'react';
import type { ArchivedBot } from '../../shared/bots';
import { api, errorMessage } from '../lib/api';
import { BotAvatar } from './bot-avatar';
import { RotateCcw, Trash2 } from './icons';
import { Button, Dialog, DialogContent, DialogDescription, DialogTitle, Input, Notice } from './ui';

type Target = { id: string; name: string; action: 'archive' | 'delete' };

const changed = () => window.dispatchEvent(new Event('nod:bots-changed'));
const notify = (text: string) =>
  window.dispatchEvent(new CustomEvent('nod:toast', { detail: text }));

export function askBotLifecycle(target: Target) {
  window.dispatchEvent(new CustomEvent<Target>('nod:bot-lifecycle', { detail: target }));
}

export function BotLifecycleDialogs({ onGone }: { onGone(id: string): void }) {
  const [target, setTarget] = useState<Target>();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const show = (event: Event) => {
      setTarget((event as CustomEvent<Target>).detail);
      setTyped('');
      setError('');
    };
    window.addEventListener('nod:bot-lifecycle', show);
    return () => window.removeEventListener('nod:bot-lifecycle', show);
  }, []);
  const run = async () => {
    if (!target) return;
    setBusy(true);
    setError('');
    try {
      if (target.action === 'archive') {
        await api(`/api/bots/${target.id}/archive`, { method: 'POST' });
        notify(`Archived ${target.name}`);
      } else {
        const result = await api<{ complete: boolean }>(`/api/bots/${target.id}`, {
          method: 'DELETE',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ confirmName: typed }),
        });
        notify(
          result.complete
            ? `Deleted ${target.name}`
            : `Deleted ${target.name}. Nod will finish clearing its files shortly.`,
        );
      }
      onGone(target.id);
      setTarget(undefined);
      changed();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };
  const deleting = target?.action === 'delete';
  const matches = typed.trim().toLowerCase() === target?.name.toLowerCase();
  return (
    <Dialog open={Boolean(target)} onOpenChange={(open) => !open && !busy && setTarget(undefined)}>
      <DialogContent>
        {target && (
          <>
            <DialogTitle>
              {deleting ? `Delete ${target.name} permanently?` : `Archive ${target.name}?`}
            </DialogTitle>
            {deleting ? (
              <>
                <DialogDescription>
                  This can’t be undone. Nod stops {target.name}’s work and removes:
                </DialogDescription>
                <ul className="bot-lifecycle-list">
                  <li>its chat history, tasks, approvals and schedules</li>
                  <li>its memory notes, folder, team note and browser data</li>
                  <li>its settings, policies, decisions and app access</li>
                </ul>
                <p className="bot-lifecycle-note">
                  Your connected apps, Nod’s chat and your other bots stay as they are.
                </p>
                <Input
                  aria-label={`Type ${target.name} to confirm`}
                  placeholder={`Type ${target.name} to confirm`}
                  value={typed}
                  autoFocus
                  onChange={(event) => setTyped(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && matches && !busy) void run();
                  }}
                />
              </>
            ) : (
              <DialogDescription>
                {target.name} stops working and leaves your chats. Its history, memory, files and
                settings are kept, and its schedules pause. You can restore it from Archived bots.
              </DialogDescription>
            )}
            {error && <Notice>{error}</Notice>}
            <div className="dialog-actions">
              <Button variant="ghost" disabled={busy} onClick={() => setTarget(undefined)}>
                Cancel
              </Button>
              <Button
                variant={deleting ? 'destructive' : 'default'}
                disabled={busy || (deleting && !matches)}
                onClick={() => void run()}
              >
                {busy
                  ? deleting
                    ? 'Deleting…'
                    : 'Archiving…'
                  : deleting
                    ? 'Delete permanently'
                    : 'Archive bot'}
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ArchivedBots() {
  const [bots, setBots] = useState<ArchivedBot[]>([]);
  const [busy, setBusy] = useState<string>();
  useEffect(() => {
    let live = true;
    const load = () =>
      void api<ArchivedBot[]>('/api/bots/archived')
        .then((next) => live && setBots(next))
        .catch(() => {});
    load();
    window.addEventListener('nod:bots-changed', load);
    return () => {
      live = false;
      window.removeEventListener('nod:bots-changed', load);
    };
  }, []);
  if (!bots.length) return null;
  const restore = async (bot: ArchivedBot) => {
    setBusy(bot.id);
    try {
      const result = await api<{ pausedSchedules: number }>(`/api/bots/${bot.id}/restore`, {
        method: 'POST',
      });
      notify(
        result.pausedSchedules
          ? `Restored ${bot.name}. Its schedules stay paused until you turn them on.`
          : `Restored ${bot.name}`,
      );
      changed();
    } catch (cause) {
      notify(errorMessage(cause));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <details className="bot-archived">
      <summary>Archived bots · {bots.length}</summary>
      <ul>
        {bots.map((bot) => (
          <li key={bot.id} className="bot-archived-row">
            <BotAvatar id={bot.id} name={bot.name} avatar={bot.avatar} status="idle" />
            <span className="bot-meta">
              <span className="bot-name">{bot.name}</span>
              <span className="bot-sub">Archived · not working</span>
            </span>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Restore ${bot.name}`}
              title="Restore"
              disabled={busy === bot.id}
              onClick={() => void restore(bot)}
            >
              <RotateCcw size={16} aria-hidden="true" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label={`Delete ${bot.name} permanently`}
              title="Delete permanently"
              disabled={busy === bot.id}
              onClick={() => askBotLifecycle({ id: bot.id, name: bot.name, action: 'delete' })}
            >
              <Trash2 size={16} aria-hidden="true" />
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}
