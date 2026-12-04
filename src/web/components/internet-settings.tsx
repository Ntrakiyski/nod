import { useState } from 'react';
import { usePageData } from '../hooks/use-page-data';
import { api, errorMessage } from '../lib/api';
import { Button, Notice, Switch } from './ui';

const path = '/api/settings/internet';
type InternetPreferences = { exaEnabled: boolean };

export function InternetSettings() {
  const { data, error: loadError, refresh, update } = usePageData<InternetPreferences>(path);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save(exaEnabled: boolean) {
    setSaving(true);
    setError('');
    try {
      const result = await api<InternetPreferences>(path, {
        method: 'PATCH',
        body: JSON.stringify({ exaEnabled }),
      });
      update(() => result);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="account-region">
      <div className="account-preference-row">
        <span>Exa web search</span>
        <Switch
          checked={data?.exaEnabled ?? false}
          disabled={!data || saving}
          aria-label="Exa web search"
          onCheckedChange={(enabled) => void save(enabled)}
        />
      </div>
      <p className="field-hint">
        Allow Nod and its bots to use Exa for built-in web search. Connected MCP tools can still
        search when Exa is off.
      </p>
      {(error || loadError) && <Notice kind="error">{error || loadError}</Notice>}
      {loadError && (
        <Button variant="secondary" size="sm" onClick={() => void refresh()}>
          Try again
        </Button>
      )}
    </section>
  );
}
