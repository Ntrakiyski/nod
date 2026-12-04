import { useState } from 'react';
import type { Connection, McpToolSummary } from '../../shared/contracts';
import { usePageData } from '../hooks/use-page-data';
import { connectionIdentity } from '../lib/secondary-pages';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Field,
  Loading,
  Notice,
} from './ui';

export function connectedToolPaths(accounts: Connection[]) {
  return accounts.flatMap((account) => {
    const { connectionId } = account;
    if (!connectionId || account.status !== 'connected' || account.reconnectRequired) return [];
    const paths = account.accessPaths?.filter((path) => path.kind === 'mcp') ?? [];
    const label = connectionIdentity(account).primary;
    if (account.managedTools)
      return [{ url: `/api/apps/${connectionId}/managed-tools`, label, managed: true }];
    return paths.map((path) => ({
      managed: false,
      url: `/api/apps/mcp/${connectionId}/${path.id}/tools`,
      label: paths.length > 1 ? `${label} · ${path.endpoint}` : label,
    }));
  });
}

function ToolRows({ tools }: { tools: McpToolSummary[] }) {
  return (
    <div className="mcp-tools-table-wrap">
      <table className="mcp-tools-table" aria-label="Available connection tools">
        <thead>
          <tr>
            <th scope="col">Tool name</th>
            <th scope="col">Description</th>
            <th scope="col">CRUD operation</th>
          </tr>
        </thead>
        <tbody>
          {tools.map((tool, index) => (
            <tr key={`${tool.name}:${index}`}>
              <th scope="row">
                <code>{tool.name}</code>
              </th>
              <td>{tool.description || '—'}</td>
              <td>
                {tool.operation}
                {tool.inferred && <span className="mcp-tools-inferred">Inferred</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ToolTable({ url }: { url: string }) {
  const { data: tools, error, loading, refreshing, refresh } = usePageData<McpToolSummary[]>(url);
  if (loading) return <Loading label="Loading tools" />;
  if (error)
    return (
      <div>
        <Notice kind="error">{error}</Notice>
        <Button variant="outline" size="sm" disabled={refreshing} onClick={() => void refresh()}>
          Try again
        </Button>
      </div>
    );
  if (!tools?.length) return <p>This connection returned no tools.</p>;

  return <ToolRows tools={tools} />;
}

export function McpToolsDialog({
  name,
  accounts,
  onClose,
  onRestoreFocus,
}: {
  name: string;
  accounts: Connection[];
  onClose(): void;
  onRestoreFocus(): void;
}) {
  const paths = connectedToolPaths(accounts);
  const [selected, setSelected] = useState<string>();
  const [query, setQuery] = useState('');
  const path = paths.find(({ url }) => url === selected) ?? paths[0];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="mcp-tools-dialog"
        data-analytics-private
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogTitle>{name} tools</DialogTitle>
        <DialogDescription>
          {path?.managed
            ? 'Tools found by the connection service. Search for more actions by name or purpose.'
            : 'Tools available to the selected MCP connection.'}
        </DialogDescription>
        {paths.length > 1 && (
          <Field label="Connection">
            <select
              className="input"
              value={path?.url}
              onChange={(event) => {
                setSelected(event.target.value);
                setQuery('');
              }}
            >
              {paths.map(({ url, label }) => (
                <option key={url} value={url}>
                  {label}
                </option>
              ))}
            </select>
          </Field>
        )}
        {path?.managed && (
          <form
            key={path.url}
            onSubmit={(event) => {
              event.preventDefault();
              setQuery(String(new FormData(event.currentTarget).get('query') ?? '').trim());
            }}
          >
            <Field label="Find tools">
              <input
                className="input"
                name="query"
                maxLength={200}
                placeholder="Search, drafts, labels…"
              />
            </Field>
            <Button type="submit" variant="outline" size="sm">
              Search
            </Button>
          </form>
        )}
        {path ? (
          <ToolTable
            key={`${path.url}:${query}`}
            url={path.managed && query ? `${path.url}?${new URLSearchParams({ query })}` : path.url}
          />
        ) : (
          <p>No connected accounts.</p>
        )}
      </DialogContent>
    </Dialog>
  );
}
