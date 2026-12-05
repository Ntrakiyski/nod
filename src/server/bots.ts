import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import {
  botAvatarSchema,
  botInstructionsLimit,
  botObjectiveLimit,
  botJobLimit,
  botName,
  botNameLimit,
  type ArchivedBot,
  type Bot,
  avatarUpload,
  type BotStatus,
  botToolAccessSchema,
} from '../shared/bots.ts';
import type { ModelSelection } from '../shared/models.ts';
import { botSetupOpening } from '../shared/bot-setup.ts';
import { modelSelectionInput } from './models.ts';
import { activeThreadSql } from './history.ts';
import { cancellationTransaction } from './db.ts';
import { afterCommit, transaction } from './transaction.ts';
import { cancelTurns, lockThread } from './thread.ts';
import { refresh } from './events.ts';
import { localArtifacts } from './artifacts.ts';
import { logFailure } from './failure-log.ts';

type Queryable = Pick<PoolClient, 'query'>;

export const botChange = z
  .object({
    name: z.string().optional(),
    job: z.string().trim().max(botJobLimit).optional(),
    objective: z.string().trim().max(botObjectiveLimit).optional(),
    instructions: z.string().trim().max(botInstructionsLimit).optional(),
    avatar: botAvatarSchema.optional(),
    model: modelSelectionInput.optional(),
  })
  .strict();

export const botAction = z
  .object({
    id: z.uuid(),
    name: z.string().optional(),
    job: z.string().trim().max(botJobLimit).optional(),
    objective: z.string().trim().max(botObjectiveLimit).optional(),
    instructions: z.string().trim().max(botInstructionsLimit).optional(),
    model: modelSelectionInput.optional(),
  })
  .strict();

export const botCreate = z
  .object({
    name: z.string(),
    job: z.string().trim().min(1).max(botJobLimit),
    objective: z.string().trim().max(botObjectiveLimit).optional(),
    instructions: z.string().trim().max(botInstructionsLimit).optional(),
    model: modelSelectionInput.optional(),
  })
  .strict();

type BotChange = z.infer<typeof botChange>;

function failure(message: string, statusCode = 400, code?: string) {
  return Object.assign(new Error(message), { statusCode, ...(code ? { code } : {}) });
}

const statusOf = (status: string | null): BotStatus =>
  status === 'queued' || status === 'running'
    ? 'working'
    : status === 'waiting'
      ? 'needs_you'
      : status === 'failed'
        ? 'failed'
        : 'idle';

const line = (text: string, limit: number) => {
  const flat = text.replace(/\s+/gu, ' ').trim();
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

const ids = async (client: Queryable, sql: string, values: unknown[]) =>
  (await client.query<{ id: string }>(sql, values)).rows.map((row) => row.id);

async function exists(client: Queryable, table: string) {
  return Boolean(
    (await client.query<{ found: string | null }>('SELECT to_regclass($1) AS found', [table]))
      .rows[0]?.found,
  );
}

export async function purgeRows(client: PoolClient, ownerId: string, botId: string) {
  const bot = (
    await client.query<{ avatar: string }>(
      'SELECT avatar FROM bots WHERE id=$1 AND owner_id=$2 FOR UPDATE',
      [botId, ownerId],
    )
  ).rows[0];
  if (!bot) return;
  const turns = await ids(
    client,
    'SELECT id FROM turns WHERE owner_id=$1 AND (bot_id=$2 OR session_id=$2)',
    [ownerId, botId],
  );
  const sessions = await ids(
    client,
    `SELECT DISTINCT session_id AS id FROM turns WHERE owner_id=$1 AND id=ANY($2::uuid[])
       AND session_id NOT IN (SELECT id FROM threads WHERE owner_id=$1)`,
    [ownerId, turns],
  );
  const messages = await ids(
    client,
    'SELECT id FROM messages WHERE owner_id=$1 AND (bot_id=$2 OR turn_id=ANY($3::uuid[]))',
    [ownerId, botId, turns],
  );
  const tasks = await ids(
    client,
    `SELECT id FROM tasks WHERE owner_id=$1
       AND (bot_id=$2 OR turn_id=ANY($3::uuid[]) OR session_id=ANY($4::uuid[]))`,
    [ownerId, botId, turns, sessions],
  );
  const schedules = await ids(client, 'SELECT id FROM schedules WHERE owner_id=$1 AND bot_id=$2', [
    ownerId,
    botId,
  ]);
  const files = await ids(
    client,
    `SELECT DISTINCT a.id FROM artifacts a WHERE a.owner_id=$1 AND a.deleting_at IS NULL AND a.artifact_group_id IS NULL
       AND (a.id::text=$4 OR EXISTS (SELECT 1 FROM messages m WHERE m.owner_id=$1 AND m.id=ANY($2::uuid[])
         AND m.attachments @> jsonb_build_array(jsonb_build_object('id',a.id::text))))
       AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.owner_id=$1 AND NOT o.id=ANY($2::uuid[])
         AND o.attachments @> jsonb_build_array(jsonb_build_object('id',a.id::text)))
       AND NOT EXISTS (SELECT 1 FROM bots b WHERE b.owner_id=$1 AND b.id<>$3 AND b.avatar='/api/artifacts/'||a.id::text)`,
    [ownerId, messages, botId, avatarUpload(bot.avatar) ?? ''],
  );
  const unset = (column: string, list: string) =>
    `${column}=CASE WHEN ${column}=ANY(${list}) THEN NULL ELSE ${column} END`;
  const optional: Array<[string, string, unknown[]]> = [
    [
      'card_interactions',
      `DELETE FROM card_interactions WHERE owner_id=$1 AND (turn_id=ANY($2::uuid[]) OR message_id=ANY($3::uuid[])
         OR task_id=ANY($4::uuid[]) OR session_id=ANY($5::uuid[]))`,
      [ownerId, turns, messages, tasks, sessions],
    ],
    [
      'proactive_evidence',
      'DELETE FROM proactive_evidence WHERE owner_id=$1 AND turn_id=ANY($2::uuid[])',
      [ownerId, turns],
    ],
    [
      'channel_outbox',
      `DELETE FROM channel_outbox WHERE message_id=ANY($3::uuid[])
         OR source_id IN (SELECT source_id FROM channel_inbox WHERE owner_id=$1 AND turn_id=ANY($2::uuid[]))`,
      [ownerId, turns, messages],
    ],
    [
      'channel_inbox',
      'DELETE FROM channel_inbox WHERE owner_id=$1 AND turn_id=ANY($2::uuid[])',
      [ownerId, turns],
    ],
    [
      'schedule_runs',
      'DELETE FROM schedule_runs WHERE owner_id=$1 AND (turn_id=ANY($2::uuid[]) OR schedule_id=ANY($3::uuid[]))',
      [ownerId, turns, schedules],
    ],
    [
      'vault_payments',
      'DELETE FROM vault_payments WHERE owner_id=$1 AND turn_id=ANY($2::uuid[])',
      [ownerId, turns],
    ],
    [
      'vault_uses',
      'DELETE FROM vault_uses WHERE owner_id=$1 AND (turn_id=ANY($2::uuid[]) OR root_turn_id=ANY($2::uuid[]))',
      [ownerId, turns],
    ],
    [
      'discovered_connection_proposals',
      'DELETE FROM discovered_connection_proposals WHERE owner_id=$1 AND turn_id=ANY($2::uuid[])',
      [ownerId, turns],
    ],
    [
      'app_connections',
      'UPDATE app_connections SET turn_id=NULL WHERE owner_id=$1 AND turn_id=ANY($2::uuid[])',
      [ownerId, turns],
    ],
    [
      'discovered_connections',
      'UPDATE discovered_connections SET turn_id=NULL WHERE owner_id=$1 AND turn_id=ANY($2::uuid[])',
      [ownerId, turns],
    ],
    [
      'proactive_sources',
      `UPDATE proactive_sources SET ${['scan_turn_id', 'claimed_turn', 'reads_turn'].map((column) => unset(column, '$2::uuid[]')).join(',')}
       WHERE owner_id=$1 AND (scan_turn_id=ANY($2::uuid[]) OR claimed_turn=ANY($2::uuid[]) OR reads_turn=ANY($2::uuid[]))`,
      [ownerId, turns],
    ],
    [
      'proactive_issues',
      'UPDATE proactive_issues SET claimed_turn=NULL WHERE owner_id=$1 AND claimed_turn=ANY($2::uuid[])',
      [ownerId, turns],
    ],
    [
      'audio_messages',
      'DELETE FROM audio_messages WHERE owner_id=$1 AND message_id=ANY($2::uuid[])',
      [ownerId, messages],
    ],
    [
      'model_usage',
      'UPDATE model_usage SET session_id=NULL WHERE owner_id=$1 AND session_id=ANY($2::uuid[])',
      [ownerId, sessions],
    ],
  ];
  for (const [table, sql, values] of optional)
    if (await exists(client, table)) await client.query(sql, values);
  await client.query(
    'DELETE FROM approvals WHERE owner_id=$1 AND (turn_id=ANY($2::uuid[]) OR execution_turn_id=ANY($2::uuid[]))',
    [ownerId, turns],
  );
  await client.query('DELETE FROM turn_events WHERE turn_id=ANY($1::uuid[])', [turns]);
  await client.query(
    'UPDATE turns SET task_id=NULL WHERE owner_id=$1 AND task_id=ANY($2::uuid[])',
    [ownerId, tasks],
  );
  await client.query(
    `UPDATE tasks SET ${['source_message_id', 'message_id', 'finish_message_id', 'continuation_message_id'].map((column) => unset(column, '$2::uuid[]')).join(',')}
     WHERE owner_id=$1 AND NOT id=ANY($3::uuid[]) AND (source_message_id=ANY($2::uuid[]) OR message_id=ANY($2::uuid[])
       OR finish_message_id=ANY($2::uuid[]) OR continuation_message_id=ANY($2::uuid[]))`,
    [ownerId, messages, tasks],
  );
  await client.query(
    'UPDATE tasks SET turn_id=NULL WHERE owner_id=$1 AND turn_id=ANY($2::uuid[]) AND NOT id=ANY($3::uuid[])',
    [ownerId, turns, tasks],
  );
  await client.query('DELETE FROM tasks WHERE owner_id=$1 AND id=ANY($2::uuid[])', [
    ownerId,
    tasks,
  ]);
  await client.query(
    'UPDATE messages SET reply_to_message_id=NULL WHERE owner_id=$1 AND reply_to_message_id=ANY($2::uuid[]) AND NOT id=ANY($2::uuid[])',
    [ownerId, messages],
  );
  await client.query(
    'UPDATE messages SET reply_to_message_id=NULL WHERE owner_id=$1 AND id=ANY($2::uuid[])',
    [ownerId, messages],
  );
  await client.query('DELETE FROM messages WHERE owner_id=$1 AND id=ANY($2::uuid[])', [
    ownerId,
    messages,
  ]);
  await client.query(
    'UPDATE turns SET parent_turn_id=NULL WHERE owner_id=$1 AND parent_turn_id=ANY($2::uuid[]) AND NOT id=ANY($2::uuid[])',
    [ownerId, turns],
  );
  await client.query('DELETE FROM turns WHERE owner_id=$1 AND id=ANY($2::uuid[])', [
    ownerId,
    turns,
  ]);
  await client.query('DELETE FROM schedules WHERE owner_id=$1 AND id=ANY($2::uuid[])', [
    ownerId,
    schedules,
  ]);
  await client.query(
    'UPDATE artifacts SET deleting_at=clock_timestamp(),thread_id=NULL WHERE owner_id=$1 AND id=ANY($2::uuid[])',
    [ownerId, files],
  );
  if (await exists(client, 'policy_settings'))
    await client.query(
      `UPDATE policy_settings SET revision=revision+1,updated_at=now(),
         rules=(SELECT COALESCE(jsonb_agg(rule ORDER BY position),'[]'::jsonb) FROM jsonb_array_elements(rules) WITH ORDINALITY AS r(rule,position)
           WHERE rule->>'botId' IS DISTINCT FROM $2)
       WHERE owner_id=$1 AND EXISTS (SELECT 1 FROM jsonb_array_elements(rules) r WHERE r->>'botId'=$2)`,
      [ownerId, botId],
    );
  if (await exists(client, 'decision_settings'))
    await client.query(
      'UPDATE decision_settings SET revision=revision+1,bot_overrides=bot_overrides-$2::text WHERE owner_id=$1 AND bot_overrides ? $2',
      [ownerId, botId],
    );
  await client.query('DELETE FROM bots WHERE id=$1 AND owner_id=$2', [botId, ownerId]);
}

export function createBots(options: {
  pool: Pool;
  ownerId: string;
  validateModel?: (choice: ModelSelection) => void;
  nodModel?: () => ModelSelection | null;
  clearBrowser?: (id: string) => Promise<unknown>;
  removeSchedule?: (id: string) => Promise<unknown>;
  removeMemory?: (id: string) => Promise<unknown>;
  retireWorkspace?: (bot: { id: string; uid: number }) => Promise<unknown>;
  removeSessions?: (ids: string[]) => Promise<unknown>;
}) {
  const { pool, ownerId } = options;

  async function list(db: Queryable = pool, id?: string): Promise<Bot[]> {
    const { rows } = await db.query<{
      id: string;
      name: string;
      job: string;
      objective: string;
      instructions: string;
      avatar: string;
      model: ModelSelection;
      tool_access: Bot['toolAccess'];
      setup_status: 'pending' | 'complete';
      config_revision: number;
      setup_accepted_at: Date | null;
      created_at: Date;
      status: string | null;
      question: string | null;
      last_role: string | null;
      last_text: string | null;
      latest_id: string | null;
      latest_at: Date | null;
    }>(
      `SELECT b.id,b.name,b.job,b.objective,b.instructions,b.avatar,b.model,b.tool_access,b.setup_status,b.config_revision,b.setup_accepted_at,b.created_at,t.status,q.text AS question,
         last.role AS last_role,last.text AS last_text,latest.id AS latest_id,latest.created_at AS latest_at
       FROM bots b
       LEFT JOIN LATERAL (SELECT u.id,u.status FROM turns u WHERE u.owner_id=b.owner_id AND u.bot_id=b.id
         ORDER BY u.created_at DESC,u.id DESC LIMIT 1) t ON true
       LEFT JOIN LATERAL (SELECT m.text FROM messages m WHERE t.status='waiting' AND m.owner_id=b.owner_id
         AND m.turn_id=t.id AND m.role='assistant' AND m.hidden_at IS NULL AND m.text<>''
         ORDER BY m.created_at DESC,m.id DESC LIMIT 1) q ON true
       LEFT JOIN LATERAL (SELECT m.role,m.text FROM messages m WHERE m.owner_id=b.owner_id AND m.bot_id=b.id
         AND m.hidden_at IS NULL AND m.text<>'' AND ${activeThreadSql('m')}
         ORDER BY m.created_at DESC,m.id DESC LIMIT 1) last ON true
       LEFT JOIN LATERAL (SELECT m.id,m.created_at FROM messages m WHERE m.owner_id=b.owner_id AND m.bot_id=b.id
         AND m.role='assistant' AND m.hidden_at IS NULL AND ${activeThreadSql('m')}
         ORDER BY m.created_at DESC,m.id DESC LIMIT 1) latest ON true
       WHERE b.owner_id=$1 AND b.archived_at IS NULL AND ($2::uuid IS NULL OR b.id=$2)
       ORDER BY b.created_at,b.id`,
      [ownerId, id ?? null],
    );
    return rows.map((row) => {
      const status = statusOf(row.status);
      return {
        id: row.id,
        name: row.name,
        job: row.job,
        objective: row.objective,
        instructions: row.instructions,
        avatar: row.avatar,
        model: row.model,
        toolAccess: row.tool_access,
        setup: {
          status: row.setup_status,
          revision: row.config_revision,
          acceptedAt: row.setup_accepted_at?.toISOString() ?? null,
        },
        createdAt: row.created_at.toISOString(),
        status,
        question: status === 'needs_you' && row.question ? line(row.question, 400) : null,
        lastMessage: row.last_text
          ? { from: row.last_role === 'user' ? 'owner' : 'bot', text: line(row.last_text, 200) }
          : null,
        latestReply:
          row.latest_id && row.latest_at
            ? { id: row.latest_id, at: row.latest_at.toISOString() }
            : null,
      };
    });
  }

  async function get(db: Queryable, id: string) {
    const bot = (await list(db, id))[0];
    if (!bot) throw failure('This bot was removed.', 404);
    return bot;
  }

  async function freeName(db: Queryable, wanted: string, except?: string) {
    const name = botName(wanted);
    if (!name) throw failure(`A bot's name needs 1 to ${botNameLimit} characters.`);
    const taken = (
      await db.query<{ name: string }>(
        `SELECT name FROM bots WHERE owner_id=$1 AND archived_at IS NULL AND lower(name)=lower($2)
           AND id IS DISTINCT FROM $3::uuid`,
        [ownerId, name, except ?? null],
      )
    ).rows[0];
    if (taken || name.toLowerCase() === 'nod')
      throw failure(
        `${taken?.name ?? 'Nod'} is already taken. Pick another name.`,
        409,
        'bot_name_in_use',
      );
    return name;
  }

  async function keepAvatar(client: PoolClient, avatar: string) {
    const upload = avatarUpload(avatar);
    if (!upload) return;
    const image = (
      await client.query<{ mime_type: string }>(
        'SELECT mime_type FROM artifacts WHERE id=$1 AND owner_id=$2 AND deleting_at IS NULL',
        [upload, ownerId],
      )
    ).rows[0];
    if (!/^image\/(png|jpeg|webp)$/.test(image?.mime_type ?? ''))
      throw failure('Choose a PNG, JPG or WebP image for the avatar.');
    await localArtifacts.retainArtifacts([upload], client);
  }

  async function create(
    client: PoolClient,
    profile: {
      name: string;
      job?: string;
      objective?: string;
      instructions?: string;
      avatar?: string;
      model?: ModelSelection;
      id?: string;
    },
  ) {
    const name = await freeName(client, profile.name);
    const avatar = profile.avatar ?? '';
    await keepAvatar(client, avatar);
    const model = profile.model ?? options.nodModel?.();
    if (!model) throw failure('Connect a model in Settings before you add a bot.', 409);
    options.validateModel?.(model);
    const id = profile.id ?? randomUUID();
    await client.query(
      `INSERT INTO bots(id,owner_id,name,job,objective,instructions,avatar,model,uid)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,(SELECT COALESCE(max(uid),99999)+1 FROM bots WHERE owner_id=$2))`,
      [
        id,
        ownerId,
        name,
        profile.job ?? '',
        profile.objective ?? '',
        profile.instructions ?? '',
        avatar,
        JSON.stringify(model),
      ],
    );
    const thread = await lockThread(client, ownerId);
    await client.query(
      "INSERT INTO messages(id,owner_id,thread_id,role,text,bot_id) VALUES($1,$2,$3,'assistant',$4,$5)",
      [randomUUID(), ownerId, thread.id, botSetupOpening(name), id],
    );
    return id;
  }

  async function update(client: PoolClient, id: string, change: BotChange) {
    const current = await client.query(
      'SELECT 1 FROM bots WHERE id=$1 AND owner_id=$2 AND archived_at IS NULL FOR UPDATE',
      [id, ownerId],
    );
    if (!current.rowCount) throw failure('This bot was removed.', 404);
    const name = change.name === undefined ? undefined : await freeName(client, change.name, id);
    if (change.avatar) await keepAvatar(client, change.avatar);
    if (change.model) options.validateModel?.(change.model);
    await client.query(
      `UPDATE bots SET name=COALESCE($3,name),job=COALESCE($4,job),instructions=COALESCE($5,instructions),
         avatar=COALESCE($6,avatar),model=COALESCE($7::jsonb,model),objective=COALESCE($8,objective),updated_at=now()
       WHERE id=$1 AND owner_id=$2`,
      [
        id,
        ownerId,
        name ?? null,
        change.job ?? null,
        change.instructions ?? null,
        change.avatar ?? null,
        change.model ? JSON.stringify(change.model) : null,
        change.objective ?? null,
      ],
    );
  }

  async function archive(client: PoolClient, threadId: string, id: string) {
    const current = await client.query(
      'SELECT 1 FROM bots WHERE id=$1 AND owner_id=$2 AND archived_at IS NULL FOR UPDATE',
      [id, ownerId],
    );
    if (!current.rowCount) throw failure('This bot is already archived or deleted.', 404);
    const { browsers } = await cancelTurns(client, threadId, { botId: id });
    const paused = await client.query<{ id: string }>(
      'UPDATE schedules SET enabled=false,revision=revision+1 WHERE bot_id=$1 AND owner_id=$2 AND enabled RETURNING id',
      [id, ownerId],
    );
    await client.query(
      'UPDATE bots SET archived_at=now(),paused_schedules=$3::uuid[],updated_at=now() WHERE id=$1 AND owner_id=$2',
      [id, ownerId, paused.rows.map((row) => row.id)],
    );
    afterCommit(client, () => {
      for (const browser of browsers.filter((item) => item !== id))
        void options
          .clearBrowser?.(browser)
          ?.catch((error) => logFailure('bot_archive_browser_failed', error));
    });
  }

  async function restore(client: PoolClient, id: string, wanted?: string) {
    const row = (
      await client.query<{ name: string; paused_schedules: string[] }>(
        `SELECT name,paused_schedules FROM bots
         WHERE id=$1 AND owner_id=$2 AND archived_at IS NOT NULL AND deleting_at IS NULL FOR UPDATE`,
        [id, ownerId],
      )
    ).rows[0];
    if (!row) throw failure('This bot is not archived.', 404);
    const name = await freeName(client, wanted ?? row.name, id);
    await client.query(
      "UPDATE bots SET archived_at=NULL,name=$3,paused_schedules='{}',updated_at=now() WHERE id=$1 AND owner_id=$2",
      [id, ownerId, name],
    );
    return { pausedSchedules: row.paused_schedules.length };
  }

  async function archived(db: Queryable = pool): Promise<ArchivedBot[]> {
    const { rows } = await db.query<{
      id: string;
      name: string;
      job: string;
      avatar: string;
      archived_at: Date;
      paused_schedules: string[];
    }>(
      `SELECT id,name,job,avatar,archived_at,paused_schedules FROM bots
       WHERE owner_id=$1 AND archived_at IS NOT NULL AND deleting_at IS NULL ORDER BY archived_at DESC,id`,
      [ownerId],
    );
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      job: row.job,
      avatar: row.avatar,
      archivedAt: row.archived_at.toISOString(),
      pausedSchedules: row.paused_schedules.length,
    }));
  }

  async function markDeleted(client: PoolClient, threadId: string, id: string, confirm: string) {
    const row = (
      await client.query<{ name: string }>(
        'SELECT name FROM bots WHERE id=$1 AND owner_id=$2 FOR UPDATE',
        [id, ownerId],
      )
    ).rows[0];
    if (!row) return false;
    if (botName(confirm)?.toLowerCase() !== row.name.toLowerCase())
      throw failure(`Type ${row.name} to delete this bot.`, 400, 'bot_name_mismatch');
    const { browsers } = await cancelTurns(client, threadId, { botId: id });
    await client.query(
      `UPDATE bots SET deleting_at=COALESCE(deleting_at,now()),archived_at=COALESCE(archived_at,now()),updated_at=now()
       WHERE id=$1 AND owner_id=$2`,
      [id, ownerId],
    );
    afterCommit(client, () => {
      for (const browser of browsers.filter((item) => item !== id))
        void options
          .clearBrowser?.(browser)
          ?.catch((error) => logFailure('bot_delete_failed', error));
    });
    return true;
  }

  async function purge(id: string) {
    const bot = (
      await pool.query<{ uid: number }>(
        'SELECT uid FROM bots WHERE id=$1 AND owner_id=$2 AND deleting_at IS NOT NULL',
        [id, ownerId],
      )
    ).rows[0];
    if (!bot) return;
    const schedules = await pool.query<{ id: string }>(
      'SELECT id FROM schedules WHERE owner_id=$1 AND bot_id=$2',
      [ownerId, id],
    );
    for (const schedule of schedules.rows)
      await options.removeSchedule?.(schedule.id)?.catch((error: { statusCode?: number }) => {
        if (error?.statusCode !== 404) throw error;
      });
    const sessions = (
      await pool.query<{ session_id: string }>(
        `SELECT DISTINCT session_id FROM turns u WHERE u.owner_id=$1 AND (u.bot_id=$2 OR u.session_id=$2)
           AND NOT EXISTS (SELECT 1 FROM threads th WHERE th.id=u.session_id)
         UNION SELECT $2::uuid`,
        [ownerId, id],
      )
    ).rows.map((row) => row.session_id);
    await options.retireWorkspace?.({ id, uid: bot.uid });
    for (const session of sessions) await options.clearBrowser?.(session);
    await options.removeMemory?.(id);
    await options.removeSessions?.(sessions);
    await cancellationTransaction(async (client) => {
      await lockThread(client, ownerId);
      await purgeRows(client, ownerId, id);
    }, pool);
  }

  async function retire() {
    const { rows } = await pool.query<{ id: string }>(
      'SELECT id FROM bots WHERE owner_id=$1 AND deleting_at IS NOT NULL',
      [ownerId],
    );
    for (const bot of rows)
      await purge(bot.id).catch((error) => logFailure('bot_delete_failed', error));
  }

  function registerRoutes(app: FastifyInstance) {
    app.put<{ Params: { id: string } }>('/api/bots/:id/tool-access', async (request) => {
      const id = z.uuid().parse(request.params.id);
      const policy = botToolAccessSchema.parse(request.body);
      await transaction(async (client) => {
        await lockThread(client, ownerId);
        const current = await get(client, id);
        if (policy.mode === 'selected') {
          for (const grant of policy.grants) {
            if (
              current.toolAccess.mode === 'selected' &&
              current.toolAccess.grants.some(
                (saved) =>
                  saved.connectionId === grant.connectionId &&
                  saved.pathId === grant.pathId &&
                  (saved.tools === undefined ||
                    (grant.tools !== undefined &&
                      grant.tools.every((tool) => saved.tools!.includes(tool)))),
              )
            )
              continue;
            const { rows } = await client.query<{
              paths: Array<{ id: string; kind: string }> | null;
            }>(
              `SELECT NULL::jsonb AS paths FROM app_connections WHERE id=$1 AND owner_id=$2
               UNION ALL SELECT paths FROM discovered_connections WHERE id=$1 AND owner_id=$2`,
              [grant.connectionId, ownerId],
            );
            const target = rows[0];
            const path = target?.paths?.find((path) => path.id === grant.pathId);
            if (
              !target ||
              (target.paths
                ? !path || (grant.tools !== undefined && path.kind !== 'mcp')
                : grant.pathId !== undefined)
            )
              throw failure('This connection or access path is unavailable.', 404);
          }
        }
        await client.query(
          'UPDATE bots SET tool_access=$3::jsonb,updated_at=now() WHERE id=$1 AND owner_id=$2',
          [id, ownerId, JSON.stringify(policy)],
        );
      }, pool);
      refresh();
      return get(pool, id);
    });
    app.post('/api/bots', async (request) => {
      const profile = z
        .object({
          id: z.uuid().optional(),
          name: z.string(),
          avatar: botAvatarSchema.optional(),
          model: modelSelectionInput.optional(),
        })
        .strict()
        .parse(request.body ?? {});
      const id = await transaction(async (client) => {
        await lockThread(client, ownerId);
        return create(client, profile);
      }, pool);
      refresh();
      return get(pool, id);
    });
    app.patch<{ Params: { id: string } }>('/api/bots/:id', async (request) => {
      const id = z.uuid().parse(request.params.id);
      const change = botChange.parse(request.body);
      await transaction(async (client) => {
        await lockThread(client, ownerId);
        await update(client, id, change);
      }, pool);
      refresh();
      return get(pool, id);
    });
    app.get('/api/bots/archived', () => archived());
    app.post<{ Params: { id: string } }>('/api/bots/:id/archive', async (request) => {
      const id = z.uuid().parse(request.params.id);
      await archiveRoute(id);
      return { ok: true };
    });
    app.post<{ Params: { id: string } }>('/api/bots/:id/restore', async (request) => {
      const id = z.uuid().parse(request.params.id);
      const { name } = z
        .object({ name: z.string().optional() })
        .strict()
        .parse(request.body ?? {});
      const result = await transaction(async (client) => {
        await lockThread(client, ownerId);
        return restore(client, id, name);
      }, pool);
      refresh();
      return { bot: await get(pool, id), ...result };
    });
    app.delete<{ Params: { id: string } }>('/api/bots/:id', async (request) => {
      const id = z.uuid().parse(request.params.id);
      const { confirmName } = z
        .object({ confirmName: z.string().optional() })
        .strict()
        .parse(request.body ?? {});
      if (confirmName === undefined) {
        await archiveRoute(id);
        return { ok: true, archived: true };
      }
      await cancellationTransaction(async (client) => {
        await client.query('SELECT 1 FROM schedules WHERE owner_id=$1 AND bot_id=$2 FOR UPDATE', [
          ownerId,
          id,
        ]);
        await markDeleted(client, (await lockThread(client, ownerId)).id, id, confirmName);
      }, pool);
      refresh();
      const complete = await purge(id).then(
        () => true,
        (error) => {
          logFailure('bot_delete_failed', error);
          return false;
        },
      );
      refresh();
      return { ok: true, complete };
    });
  }

  async function archiveRoute(id: string) {
    await cancellationTransaction(async (client) => {
      await client.query('SELECT 1 FROM schedules WHERE owner_id=$1 AND bot_id=$2 FOR UPDATE', [
        ownerId,
        id,
      ]);
      await archive(client, (await lockThread(client, ownerId)).id, id);
    }, pool);
    refresh();
  }

  async function work(db: Queryable = pool) {
    const { rows } = await db.query<{
      bot_id: string;
      kind: 'task' | 'schedule';
      id: string;
      title: string;
      next: Date | null;
    }>(
      `SELECT bot_id,'task' AS kind,id,title,NULL::timestamptz AS next FROM tasks
         WHERE owner_id=$1 AND bot_id IS NOT NULL AND state='open'
       UNION ALL
       SELECT bot_id,'schedule',id,title,next_run_at FROM schedules
         WHERE owner_id=$1 AND bot_id IS NOT NULL AND enabled`,
      [ownerId],
    );
    return (botId: string) => ({
      openTasks: rows
        .filter((row) => row.bot_id === botId && row.kind === 'task')
        .map(({ id, title }) => ({ id, title })),
      schedules: rows
        .filter((row) => row.bot_id === botId && row.kind === 'schedule')
        .map(({ id, title, next }) => ({ id, title, nextRun: next?.toISOString() ?? null })),
    });
  }

  return { list, archived, get, create, update, work, retire, purge, registerRoutes };
}
