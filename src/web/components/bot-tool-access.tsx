import { useEffect, useState } from 'react';
import type { Bot, BotToolAccess } from '../../shared/bots';
import type { Connection, McpToolSummary } from '../../shared/contracts';
import { usePageData } from '../hooks/use-page-data';
import { api, errorMessage } from '../lib/api';
import { Button, Checkbox, Loading, Notice } from './ui';

type Grant = Extract<BotToolAccess, { mode: 'selected' }>['grants'][number];

function ToolSelection({
  url,
  grant,
  onChange,
}: {
  url: string;
  grant: Grant;
  onChange(grant: Grant): void;
}) {
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const managed = url.endsWith('/managed-tools');
  const { data, error, loading, refresh } = usePageData<McpToolSummary[]>(
    managed && search ? `${url}?${new URLSearchParams({ query: search })}` : url,
  );
  const names = [...new Set([...(grant.tools ?? []), ...(data ?? []).map((tool) => tool.name)])];
  return (
    <div>
      <label>
        Find tools
        <input
          className="input"
          value={query}
          maxLength={200}
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>
      {managed && (
        <Button size="sm" variant="outline" onClick={() => setSearch(query.trim())}>
          Search
        </Button>
      )}
      {loading && <Loading label="Loading tools" />}
      {error && (
        <>
          <Notice kind="error">{error}</Notice>
          <Button size="sm" variant="outline" onClick={() => void refresh()}>
            Try again
          </Button>
        </>
      )}
      {!loading && !error && !names.length && <p>No tools returned. Try another search.</p>}
      <div className="bot-tool-list">
        {names
          .filter((name) => managed || name.toLowerCase().includes(query.toLowerCase()))
          .map((name) => (
            <label key={name} className="bot-tool-option">
              <Checkbox
                checked={grant.tools?.includes(name) ?? false}
                onChange={(event) =>
                  onChange({
                    ...grant,
                    tools: event.target.checked
                      ? [...(grant.tools ?? []), name]
                      : grant.tools?.filter((tool) => tool !== name),
                  })
                }
              />
              <span>
                {name}
                {!data?.some((tool) => tool.name === name) && ' (saved)'}
              </span>
            </label>
          ))}
      </div>
      <p>Only selected tools are allowed. A search may return only part of the catalog.</p>
    </div>
  );
}

function AccessEditor({
  bot,
  onSaved,
  onDirtyChange,
}: {
  bot: Bot;
  onSaved(): void;
  onDirtyChange?(dirty: boolean): void;
}) {
  const {
    data: accounts,
    error: inventoryError,
    loading,
    refresh,
  } = usePageData<Connection[]>('/api/apps');
  const [policy, setPolicy] = useState<BotToolAccess>(bot.toolAccess);
  const [baseline, setBaseline] = useState(bot.toolAccess);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    onDirtyChange?.(busy || JSON.stringify(policy) !== JSON.stringify(baseline));
  }, [busy, policy, baseline, onDirtyChange]);
  const grants = policy.mode === 'selected' ? policy.grants : [];
  const targets = (accounts ?? []).flatMap<Grant & { label: string; url: string }>((account) => {
    if (!account.connectionId || account.savedLogin) return [];
    const base = {
      connectionId: account.connectionId,
      label: `${account.name} · ${account.accountEmail || account.accountName || account.slug}`,
    };
    if (account.managedTools || !account.accessPaths?.length)
      return [
        {
          ...base,
          pathId: undefined,
          url: `/api/apps/${account.connectionId}/managed-tools`,
        },
      ];
    return account.accessPaths
      .filter((path) => path.kind !== 'browser')
      .map((path) => ({
        ...base,
        label: `${base.label} · ${path.kind.toUpperCase()}${account.accessPaths!.filter((entry) => entry.kind === path.kind).length > 1 ? ` · ${path.endpoint}` : ''}`,
        pathId: path.id,
        url: path.kind === 'mcp' ? `/api/apps/mcp/${account.connectionId}/${path.id}/tools` : '',
      }));
  });
  const same = (left: Grant, right: Grant) =>
    left.connectionId === right.connectionId && left.pathId === right.pathId;
  const change = (next: BotToolAccess) => {
    setPolicy(next);
    setSaved(false);
  };
  const update = (target: Grant, grant?: Grant) =>
    change({
      mode: 'selected',
      grants: [...grants.filter((entry) => !same(entry, target)), ...(grant ? [grant] : [])],
    });
  async function save() {
    setBusy(true);
    setError('');
    try {
      await api(`/api/bots/${bot.id}/tool-access`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(policy),
      });
      setSaved(true);
      setBaseline(policy);
      onSaved();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="bot-tool-access" data-analytics-private>
      <label>
        Access
        <select
          className="input"
          value={policy.mode}
          onChange={(event) =>
            change(
              event.target.value === 'all' ? { mode: 'all' } : { mode: 'selected', grants: [] },
            )
          }
        >
          <option value="all">All connected apps</option>
          <option value="selected">Selected apps and tools</option>
        </select>
      </label>
      {policy.mode === 'all' ? (
        <p>Includes apps and tools you connect later.</p>
      ) : (
        <>
          <p>Nothing selected means no connected tools. New connections stay blocked.</p>
          {loading && <Loading label="Loading connections" />}
          {inventoryError && (
            <>
              <Notice kind="error">{inventoryError}</Notice>
              <Button size="sm" variant="outline" onClick={() => void refresh()}>
                Try again
              </Button>
            </>
          )}
          {!loading && !inventoryError && !targets.length && (
            <p>No connected apps. Connect one in Apps.</p>
          )}
          {targets.map((target) => {
            const grant = grants.find((entry) => same(entry, target));
            return (
              <div key={`${target.connectionId}:${target.pathId ?? ''}`}>
                <label className="bot-tool-option">
                  <Checkbox
                    checked={!!grant}
                    onChange={(event) =>
                      update(
                        target,
                        event.target.checked
                          ? { connectionId: target.connectionId, pathId: target.pathId }
                          : undefined,
                      )
                    }
                  />
                  <span>{target.label}</span>
                </label>
                {grant && target.url && (
                  <>
                    <label>
                      Tools for {target.label}
                      <select
                        className="input"
                        value={grant.tools === undefined ? 'all' : 'selected'}
                        onChange={(event) =>
                          update(
                            target,
                            event.target.value === 'all'
                              ? { connectionId: target.connectionId, pathId: target.pathId }
                              : { ...grant, tools: [] },
                          )
                        }
                      >
                        <option value="all">All tools, including future tools</option>
                        <option value="selected">Selected tools only</option>
                      </select>
                    </label>
                    {grant.tools !== undefined && (
                      <ToolSelection
                        url={target.url}
                        grant={grant}
                        onChange={(next) => update(target, next)}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
          {grants
            .filter((grant) => !targets.some((target) => same(grant, target)))
            .map((grant, index) => (
              <div key={index}>
                <p>Saved connection unavailable. Its selection is retained.</p>
                <Button size="sm" variant="outline" onClick={() => update(grant)}>
                  Remove saved selection
                </Button>
              </div>
            ))}
        </>
      )}
      <p>
        Applies to this bot’s chat, tasks and schedules. Allowed tools still need normal
        authorization. These limits do not restrict browser, memory or Vault access.
      </p>
      {error && <Notice kind="error">{error}</Notice>}
      <Button size="sm" disabled={busy} onClick={() => void save()}>
        {busy ? 'Saving…' : 'Save tool access'}
      </Button>
      {saved && <p role="status">Tool access saved.</p>}
    </fieldset>
  );
}

export function BotToolAccessSettings({
  bot,
  onSaved,
  onDirtyChange,
}: {
  bot: Bot;
  onSaved(): void;
  onDirtyChange?(dirty: boolean): void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <details
      className="panel-disclosure"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpen(true);
      }}
    >
      <summary className="panel-row-head">
        <span>Tool access</span>
      </summary>
      {open && (
        <div className="panel-row-body">
          <AccessEditor key={bot.id} bot={bot} onSaved={onSaved} onDirtyChange={onDirtyChange} />
        </div>
      )}
    </details>
  );
}
