import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';
import {
  policyDescriptorSchema,
  policySettingsSchema,
  type PolicyDescriptor,
  type PolicyResult,
  type PolicyRule,
  type PolicySettings,
} from '../shared/policies.ts';
import type { TurnRef } from './thread.ts';
import { transaction } from './transaction.ts';

export class PolicyError extends Error {
  readonly statusCode = 403;
  readonly notRun = true;
}

export function policyDescriptor(action: string, args: Record<string, unknown>): PolicyDescriptor {
  const identifier = (key: string) => {
    const value = args[key];
    return typeof value === 'string' ? value : undefined;
  };
  let host: string | undefined;
  if (['NOD_browser', 'NOD_sign_in', 'NOD_vault_allow', 'NOD_payment'].includes(action)) {
    const website = args.website ?? args.origin ?? args.url;
    if (typeof website === 'string') {
      try {
        host = new URL(website).hostname.toLowerCase().replace(/\.$/, '');
      } catch {}
    }
  }
  return {
    action,
    ...(identifier('connectionId') ? { connectionId: identifier('connectionId') } : {}),
    ...(identifier('pathId') ? { pathId: identifier('pathId') } : {}),
    ...(action === 'CONNECTED_MCP_CALL' && identifier('tool') ? { tool: identifier('tool') } : {}),
    ...(host ? { host } : {}),
  };
}

export function matchPolicies(
  rules: PolicyRule[],
  descriptor: PolicyDescriptor,
  botId?: string,
): PolicyResult {
  const matched = rules.filter((rule) => {
    if (!rule.enabled || (rule.botId && rule.botId !== botId)) return false;
    const match = rule.match;
    const aliases =
      descriptor.action === 'NOD_vault_allow' || descriptor.action === 'NOD_sign_in'
        ? ['NOD_vault_allow', 'NOD_sign_in']
        : [descriptor.action];
    const action = aliases.some((name) =>
      match.action.endsWith('*')
        ? name.startsWith(match.action.slice(0, -1))
        : name === match.action,
    );
    return (
      action &&
      (!match.connectionId || match.connectionId === descriptor.connectionId) &&
      (!match.pathId || match.pathId === descriptor.pathId) &&
      (!match.tool || match.tool === descriptor.tool) &&
      (!match.host || match.host === descriptor.host)
    );
  });
  const effect = matched.some((rule) => rule.effect === 'deny')
    ? 'deny'
    : matched.some((rule) => rule.effect === 'ask')
      ? 'ask'
      : 'allow';
  return {
    effect,
    ruleIds: matched.filter((rule) => rule.effect === effect).map((rule) => rule.id),
  };
}

export async function createPolicies(options: { pool: Pool; ownerId: string; refresh?(): void }) {
  const { pool, ownerId } = options;
  await pool.query(`CREATE TABLE IF NOT EXISTS policy_settings(
    owner_id text PRIMARY KEY,revision integer NOT NULL DEFAULT 0,
    rules jsonb NOT NULL DEFAULT '[]',updated_at timestamptz NOT NULL DEFAULT now())`);

  async function read(): Promise<PolicySettings> {
    const { rows } = await pool.query(
      'SELECT revision,rules FROM policy_settings WHERE owner_id=$1',
      [ownerId],
    );
    return policySettingsSchema.parse(rows[0] ?? { revision: 0, rules: [] });
  }

  async function scope(turn: TurnRef) {
    const { rows } = await pool.query<{
      bot_id: string | null;
      bot_owner: string | null;
      archived_at: Date | null;
    }>(
      `SELECT t.bot_id,b.owner_id AS bot_owner,b.archived_at FROM turns t
       LEFT JOIN bots b ON b.id=t.bot_id AND b.owner_id=t.owner_id
       WHERE t.id=$1 AND t.owner_id=$2`,
      [turn.turnId, ownerId],
    );
    const row = rows[0];
    if (!row || (row.bot_id && (!row.bot_owner || row.archived_at)))
      throw new PolicyError('Policy checks are unavailable for this turn or bot.');
    return row.bot_id ?? undefined;
  }

  async function evaluate(turn: TurnRef, descriptor: PolicyDescriptor) {
    const [settings, botId] = await Promise.all([read(), scope(turn)]);
    const result = matchPolicies(settings.rules, descriptor, botId);
    if (result.effect === 'deny')
      throw new PolicyError(
        'This action is prohibited by your Policies settings. No request was sent.',
      );
    return result;
  }

  async function check(turn: TurnRef, action: string, args: Record<string, unknown>) {
    return evaluate(turn, policyDescriptor(action, args));
  }

  async function global(action: string, args: Record<string, unknown>) {
    return matchPolicies((await read()).rules, policyDescriptor(action, args));
  }

  async function browser(turn: TurnRef, args: Record<string, unknown>) {
    const descriptor = policyDescriptor('NOD_browser', args);
    if (descriptor.host) return evaluate(turn, descriptor);
    const [settings, botId] = await Promise.all([read(), scope(turn)]);
    const candidates = settings.rules.map((rule) => ({
      ...rule,
      match: { ...rule.match, host: undefined },
    }));
    const result = matchPolicies(candidates, descriptor, botId);
    if (result.effect === 'deny')
      throw new PolicyError(
        'Your Policies restrict browser access and this page address is unknown. Open a permitted address explicitly before continuing.',
      );
    return result;
  }

  async function assertDispatch(
    turn: TurnRef,
    action: string,
    args: Record<string, unknown>,
    confirmed = false,
  ) {
    const result = await check(turn, action, args);
    if (result.effect === 'ask' && !confirmed)
      throw new PolicyError(
        'This action now requires confirmation under your Policies settings. No request was sent.',
      );
  }

  async function save(input: unknown) {
    const next = policySettingsSchema.parse(input);
    if (new Set(next.rules.map((rule) => rule.id)).size !== next.rules.length)
      throw Object.assign(new Error('Each policy must have a unique ID.'), { statusCode: 400 });
    return transaction(async (client) => {
      await client.query(
        'INSERT INTO policy_settings(owner_id) VALUES($1) ON CONFLICT DO NOTHING',
        [ownerId],
      );
      const { rows } = await client.query(
        'SELECT revision,rules FROM policy_settings WHERE owner_id=$1 FOR UPDATE',
        [ownerId],
      );
      const current = policySettingsSchema.parse(rows[0]);
      if (current.revision !== next.revision)
        throw Object.assign(
          new Error('Policies changed in another window. Reload before saving.'),
          { statusCode: 409 },
        );
      for (const rule of next.rules) {
        const saved = current.rules.find((entry) => entry.id === rule.id);
        if (rule.botId && rule.botId !== saved?.botId) {
          const owned = await client.query(
            'SELECT 1 FROM bots WHERE id=$1 AND owner_id=$2 AND archived_at IS NULL',
            [rule.botId, ownerId],
          );
          if (!owned.rowCount)
            throw Object.assign(new Error('This bot is unavailable.'), { statusCode: 404 });
        }
        if (
          rule.match.connectionId &&
          (rule.match.connectionId !== saved?.match.connectionId ||
            rule.match.pathId !== saved?.match.pathId)
        ) {
          const owned = await client.query<{ paths: Array<{ id: string }> | null }>(
            `SELECT NULL::jsonb AS paths FROM app_connections WHERE id=$1 AND owner_id=$2
             UNION ALL SELECT paths FROM discovered_connections WHERE id=$1 AND owner_id=$2`,
            [rule.match.connectionId, ownerId],
          );
          if (
            !owned.rows[0] ||
            (rule.match.pathId &&
              !owned.rows[0].paths?.some((path) => path.id === rule.match.pathId))
          )
            throw Object.assign(new Error('This connection or access path is unavailable.'), {
              statusCode: 404,
            });
        }
      }
      const result = { revision: current.revision + 1, rules: next.rules };
      await client.query(
        'UPDATE policy_settings SET revision=$2,rules=$3::jsonb,updated_at=now() WHERE owner_id=$1',
        [ownerId, result.revision, JSON.stringify(result.rules)],
      );
      return result;
    }, pool);
  }

  function registerRoutes(app: FastifyInstance) {
    app.get('/api/policies', read);
    app.put('/api/policies', async (request) => {
      const result = await save(request.body);
      options.refresh?.();
      return result;
    });
    app.post('/api/policies/preview', async (request) => {
      const input = z
        .object({
          botId: z.uuid().optional(),
          descriptor: policyDescriptorSchema,
          settings: policySettingsSchema.optional(),
        })
        .strict()
        .parse(request.body);
      if (
        input.botId &&
        !(
          await pool.query(
            'SELECT 1 FROM bots WHERE id=$1 AND owner_id=$2 AND archived_at IS NULL',
            [input.botId, ownerId],
          )
        ).rowCount
      )
        throw Object.assign(new Error('This bot is unavailable.'), { statusCode: 404 });
      const result = matchPolicies(
        (input.settings ?? (await read())).rules,
        input.descriptor,
        input.botId,
      );
      return { ...result, executes: false };
    });
  }

  return { read, save, evaluate, check, global, browser, assertDispatch, registerRoutes };
}
