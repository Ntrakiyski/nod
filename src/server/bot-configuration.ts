import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { botToolAccessSchema } from '../shared/bots.ts';
import type { DecisionContext } from '../ports/decisions.ts';

export const botConfigurationMigration = `
  ALTER TABLE bots ADD COLUMN IF NOT EXISTS config_revision integer NOT NULL DEFAULT 0;
  ALTER TABLE bots ADD COLUMN IF NOT EXISTS setup_status text NOT NULL DEFAULT 'pending'
    CHECK (setup_status IN ('pending','complete'));
  ALTER TABLE bots ADD COLUMN IF NOT EXISTS setup_answers jsonb NOT NULL DEFAULT '{}';
  ALTER TABLE bots ADD COLUMN IF NOT EXISTS accepted_setup jsonb;
  ALTER TABLE bots ADD COLUMN IF NOT EXISTS setup_accepted_at timestamptz;
  ALTER TABLE bots ALTER COLUMN tool_access SET DEFAULT '{"mode":"selected","grants":[]}';
  CREATE OR REPLACE FUNCTION bots_configuration() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    IF (NEW.job,NEW.objective,NEW.instructions,NEW.model,NEW.tool_access)
      IS DISTINCT FROM (OLD.job,OLD.objective,OLD.instructions,OLD.model,OLD.tool_access) THEN
      NEW.config_revision := OLD.config_revision+1;
      NEW.setup_status := 'pending';
    END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS bots_configuration ON bots;
  CREATE TRIGGER bots_configuration BEFORE UPDATE ON bots FOR EACH ROW EXECUTE FUNCTION bots_configuration();
`;

export const botExecutionScopeMigration = `
  ALTER TABLE turns ADD COLUMN IF NOT EXISTS bot_config_revision integer;
  ALTER TABLE turns ADD COLUMN IF NOT EXISTS bot_setup_pending boolean NOT NULL DEFAULT false;
  CREATE OR REPLACE FUNCTION turns_configuration_scope() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
    NEW.bot_config_revision := (SELECT b.config_revision FROM bots b WHERE b.id=NEW.bot_id AND b.owner_id=NEW.owner_id);
    NEW.bot_setup_pending := COALESCE((SELECT b.setup_status='pending' FROM bots b WHERE b.id=NEW.bot_id AND b.owner_id=NEW.owner_id),false);
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS turns_z_configuration_scope ON turns;
  CREATE TRIGGER turns_z_configuration_scope BEFORE INSERT ON turns FOR EACH ROW EXECUTE FUNCTION turns_configuration_scope();
`;

export class BotConfigurationError extends Error {
  readonly statusCode = 404;
  readonly notRun = true;
}

export class BotSetupRequiredError extends Error {
  readonly statusCode = 403;
  readonly notRun = true;
}

export async function lockConfigurationReview(client: PoolClient, ownerId: string) {
  await client.query(
    "SELECT pg_advisory_xact_lock(hashtext($1),hashtext('nod-configuration-review'))",
    [ownerId],
  );
}

export async function decisionBotScope(
  db: Pick<Pool | PoolClient, 'query'>,
  ownerId: string,
  context?: DecisionContext,
) {
  if (!context) return undefined;
  const byTurn = 'turnId' in context;
  const rows = (
    await db.query<{ bot_id: string | null; archived_at: Date | null; bot_owner: string | null }>(
      byTurn
        ? `SELECT t.bot_id,b.archived_at,b.owner_id AS bot_owner FROM turns t LEFT JOIN bots b ON b.id=t.bot_id AND b.owner_id=t.owner_id WHERE t.id=$1 AND t.owner_id=$2`
        : `SELECT b.id AS bot_id,b.archived_at,b.owner_id AS bot_owner FROM bots b WHERE b.id=$1 AND b.owner_id=$2 UNION SELECT t.bot_id,b.archived_at,b.owner_id AS bot_owner FROM turns t LEFT JOIN bots b ON b.id=t.bot_id AND b.owner_id=t.owner_id WHERE t.session_id=$1 AND t.owner_id=$2 LIMIT 2`,
      [byTurn ? context.turnId : context.sessionId, ownerId],
    )
  ).rows;
  const row = rows[0];
  if (rows.length > 1)
    throw new BotConfigurationError('This decision session has conflicting bot scopes.');
  if (!row || (row.bot_id && (!row.bot_owner || row.archived_at)))
    throw new BotConfigurationError('Decision checks are unavailable for this turn or session.');
  return row.bot_id ?? undefined;
}

export async function botExecutionMode(
  db: Pick<Pool | PoolClient, 'query'>,
  ownerId: string,
  turnId: string,
) {
  const row = (
    await db.query<{
      bot_id: string | null;
      setup_status: string | null;
      archived_at: Date | null;
      source: string;
      background: boolean;
      session_id: string;
      bot_config_revision: number | null;
      config_revision: number | null;
      bot_setup_pending: boolean;
    }>(
      `SELECT t.bot_id,b.setup_status,b.archived_at,t.source,t.background,t.session_id,t.bot_config_revision,t.bot_setup_pending,b.config_revision FROM turns t LEFT JOIN bots b ON b.id=t.bot_id AND b.owner_id=t.owner_id WHERE t.id=$1 AND t.owner_id=$2`,
      [turnId, ownerId],
    )
  ).rows[0];
  if (!row || (row.bot_id && (!row.setup_status || row.archived_at)))
    throw new BotSetupRequiredError('This turn or bot is unavailable. Nothing ran.');
  if (!row.bot_id) return 'ready' as const;
  if (row.setup_status === 'complete') {
    if (row.bot_setup_pending)
      throw new BotSetupRequiredError(
        'This work was queued during setup. Start fresh work after finishing; nothing ran.',
      );
    if (row.bot_config_revision !== row.config_revision)
      throw new BotSetupRequiredError(
        'This bot’s configuration changed after the work was queued. Start fresh work; nothing ran.',
      );
    return 'ready' as const;
  }
  if (row.source === 'user' && !row.background && row.session_id === row.bot_id)
    return 'setup' as const;
  throw new BotSetupRequiredError(
    'Finish this bot’s setup before starting or resuming its work. Nothing ran.',
  );
}

export async function assertBotReady(
  db: Pick<Pool | PoolClient, 'query'>,
  ownerId: string,
  turnId: string,
) {
  if ((await botExecutionMode(db, ownerId, turnId)) !== 'ready')
    throw new BotSetupRequiredError(
      'This bot can only discuss its setup until the owner finishes the current review. Nothing ran.',
    );
}

export async function ownedBotConfiguration(
  db: Pick<Pool | PoolClient, 'query'>,
  ownerId: string,
  botId: string,
  lock = false,
) {
  const row = (
    await db.query<{
      config_revision: number;
      setup_status: 'pending' | 'complete';
      setup_answers: Record<string, unknown>;
      accepted_setup: unknown;
      setup_accepted_at: Date | null;
      tool_access: z.infer<typeof botToolAccessSchema>;
    }>(
      `SELECT config_revision,setup_status,setup_answers,accepted_setup,setup_accepted_at,tool_access
       FROM bots WHERE id=$1 AND owner_id=$2 AND archived_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
      [botId, ownerId],
    )
  ).rows[0];
  if (!row) throw new BotConfigurationError('This bot is unavailable.');
  return row;
}
