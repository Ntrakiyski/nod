import type { Pool, PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { botToolAccessSchema } from '../shared/bots.ts';
import { botObjectiveLimit, botInstructionsLimit } from '../shared/bots.ts';
import type { ModelSelection } from '../shared/models.ts';
import type { BotSetupResponse, BotSetupReview } from '../shared/bot-setup.ts';
import { policySettingsSchema } from '../shared/policies.ts';
import { decisionSettingsInput } from './decision-settings.ts';
import { modelSelectionInput } from './models.ts';
import { ownedBotConfiguration, lockConfigurationReview } from './bot-configuration.ts';
import { transaction } from './transaction.ts';
import { emailDigest } from './email-approval.ts';
import { isDeepStrictEqual } from 'node:util';

const reviewSchema = z
  .object({
    version: z.literal(1),
    botId: z.uuid(),
    configRevision: z.number().int().nonnegative(),
    metadataDigest: z.string().regex(/^[a-f0-9]{64}$/),
    objective: z.string(),
    instructions: z.string(),
    model: modelSelectionInput,
    toolAccess: z
      .object({ mode: z.literal('selected'), grants: botToolAccessSchema.options[1].shape.grants })
      .strict(),
    policies: policySettingsSchema,
    decisions: z
      .object({
        revision: decisionSettingsInput.shape.revision,
        platform: decisionSettingsInput.shape.settings,
        overrides: decisionSettingsInput.shape.settings,
      })
      .strict(),
  })
  .strict();

const inherited = () => ({ trust: null, read_only: null, approval_reply: null, access: null });
const fail = (message: string, statusCode = 409) =>
  Object.assign(new Error(message), { statusCode, notRun: true });

export function createBotSetup(options: {
  pool: Pool;
  ownerId: string;
  refresh?(): void;
  modelStatus?(selection: ModelSelection): { configured: boolean };
}) {
  const { pool, ownerId } = options;

  async function bindings(db: Pool | PoolClient, grants: BotSetupReview['toolAccess']['grants']) {
    const ids = grants.map((grant) => grant.connectionId);
    const apps = (
      await db.query(
        `SELECT id,slug,account_id,account_email,configuration_id,watch_revision,account_active AS active,revoked FROM app_connections WHERE owner_id=$1 AND id=ANY($2::uuid[]) ORDER BY id${db === pool ? '' : ' FOR SHARE'}`,
        [ownerId, ids],
      )
    ).rows;
    const discovered = (
      await db.query<{ id: string; paths: Array<{ id: string }> }>(
        `SELECT id,paths FROM discovered_connections WHERE owner_id=$1 AND id=ANY($2::uuid[]) ORDER BY id${db === pool ? '' : ' FOR SHARE'}`,
        [ownerId, ids],
      )
    ).rows;
    return { apps, discovered };
  }

  const questionFor = (
    objective: string,
    instructions: string,
    answers: Record<string, unknown>,
  ) =>
    !objective.trim()
      ? 'What is this bot’s one-line objective? Save your answer below, or explicitly choose chat-only setup.'
      : !instructions.trim()
        ? 'What instructions should it follow? Save your instructions below; they guide work but never approve actions.'
        : !answers.appsReviewed
          ? 'Which existing apps and exact tools does it need? Review Apps and tools, or choose no connected access.'
          : !answers.policiesReviewed
            ? 'What must always stop or need your approval? Review Policies and each proposed clause’s limits.'
            : !answers.decisionsReviewed
              ? 'When should it ask rather than assume? Review Decisions; turning off an override inherits platform routing.'
              : 'Review the exact current summary, then use Finish setup. Finishing never runs the objective or approves a send.';

  const setupGaps = (
    objective: string,
    instructions: string,
    answers: Record<string, unknown>,
    chatOnly: boolean,
  ) =>
    [
      !objective.trim() && 'objective',
      !instructions.trim() && 'instructions',
      !chatOnly && answers.appsReviewed !== true && 'apps and tools review',
      answers.policiesReviewed !== true && 'policies review',
      answers.decisionsReviewed !== true && 'decisions review',
    ].filter((gap): gap is string => typeof gap === 'string');

  async function question(botId: string, db: Pool | PoolClient = pool) {
    const current = await ownedBotConfiguration(db, ownerId, botId);
    const profile = (
      await db.query('SELECT objective,instructions FROM bots WHERE id=$1 AND owner_id=$2', [
        botId,
        ownerId,
      ])
    ).rows[0];
    return questionFor(profile.objective, profile.instructions, current.setup_answers);
  }

  async function review(db: Pool | PoolClient, botId: string): Promise<BotSetupReview | null> {
    const current = await ownedBotConfiguration(db, ownerId, botId);
    if (
      current.tool_access.mode !== 'selected' ||
      current.tool_access.grants.some((grant) => grant.tools === undefined)
    )
      return null;
    const profile = (
      await db.query<{ objective: string; instructions: string; model: unknown }>(
        'SELECT objective,instructions,model FROM bots WHERE id=$1 AND owner_id=$2 AND archived_at IS NULL',
        [botId, ownerId],
      )
    ).rows[0]!;
    const policies = (
      await db.query('SELECT revision,rules FROM policy_settings WHERE owner_id=$1', [ownerId])
    ).rows[0];
    const decisions = (
      await db.query(
        'SELECT revision,settings,bot_overrides FROM decision_settings WHERE owner_id=$1',
        [ownerId],
      )
    ).rows[0];
    return reviewSchema.parse({
      version: 1,
      botId,
      configRevision: current.config_revision,
      metadataDigest: emailDigest({
        ...(await bindings(db, current.tool_access.grants)),
        modelConnections: (
          await db.query(
            'SELECT id,status,models FROM model_connections WHERE owner_id=$1 ORDER BY id' +
              (db === pool ? '' : ' FOR SHARE'),
            [ownerId],
          )
        ).rows,
        model: options.modelStatus?.(modelSelectionInput.parse(profile.model)) ?? null,
      }),
      ...profile,
      toolAccess: current.tool_access,
      policies: {
        revision: policies?.revision ?? 0,
        rules: (policies?.rules ?? []).filter(
          (rule: { botId?: string }) => !rule.botId || rule.botId === botId,
        ),
      },
      decisions: {
        revision: decisions?.revision ?? 0,
        platform: decisions?.settings ?? inherited(),
        overrides: decisions?.bot_overrides?.[botId] ?? inherited(),
      },
    });
  }

  async function view(botId: string): Promise<BotSetupResponse> {
    return transaction(async (client) => {
      const current = await ownedBotConfiguration(client, ownerId, botId, true);
      const snapshot = await review(client, botId);
      return {
        status: current.setup_status,
        revision: current.config_revision,
        acceptedAt: current.setup_accepted_at?.toISOString() ?? null,
        review: snapshot,
        answers: current.setup_answers,
        question: await question(botId, client),
        ...(!snapshot
          ? {
              reason:
                'Select specific existing app accounts and tools before accepting defaults. All current and future connections are not a finite default grant.',
            }
          : snapshot && options.modelStatus?.(snapshot.model).configured === false
            ? {
                reason:
                  'The selected work model is unavailable. Manual/default review still works without a model call; future work will refuse until its model is available.',
              }
            : {}),
      };
    }, pool);
  }

  async function finish(botId: string, input: unknown) {
    const body = z
      .object({
        action: z.literal('finish_setup'),
        review: reviewSchema,
        chatOnly: z.boolean().optional(),
      })
      .strict()
      .parse(input);
    if (body.review.botId !== botId) throw fail('The setup review belongs to another bot.', 400);
    await transaction(async (client) => {
      await lockConfigurationReview(client, ownerId);
      const current = await ownedBotConfiguration(client, ownerId, botId, true);
      await client.query(
        'INSERT INTO policy_settings(owner_id) VALUES($1) ON CONFLICT DO NOTHING',
        [ownerId],
      );
      await client.query(
        'INSERT INTO decision_settings(owner_id) VALUES($1) ON CONFLICT DO NOTHING',
        [ownerId],
      );
      await client.query('SELECT owner_id FROM policy_settings WHERE owner_id=$1 FOR UPDATE', [
        ownerId,
      ]);
      await client.query('SELECT owner_id FROM decision_settings WHERE owner_id=$1 FOR UPDATE', [
        ownerId,
      ]);
      const snapshot = await review(client, botId);
      if (!isDeepStrictEqual(snapshot, body.review))
        throw fail('Bot setup changed. Review the current configuration before finishing.');
      if (!body.review.toolAccess.grants.length && body.chatOnly !== true)
        throw fail(
          'Explicitly choose chat-only setup with no connected app access, or select finite tools before finishing.',
        );
      if (body.chatOnly && body.review.toolAccess.grants.length)
        throw fail(
          'Chat-only setup cannot retain connected app grants. Remove them explicitly before finishing.',
        );
      const accounts = await bindings(client, body.review.toolAccess.grants);
      for (const grant of body.review.toolAccess.grants) {
        const app = accounts.apps.find((account) => account.id === grant.connectionId);
        const connection = app
          ? { paths: null }
          : accounts.discovered.find((account) => account.id === grant.connectionId);
        if (
          !connection ||
          (app && (!app.active || app.revoked)) ||
          (connection.paths
            ? !connection.paths.some((path) => path.id === grant.pathId)
            : grant.pathId !== undefined)
        )
          throw fail(
            'A selected app account or access path is unavailable. Review Apps and tools before finishing.',
          );
      }
      if (current.setup_status === 'complete') {
        if (!isDeepStrictEqual(reviewSchema.parse(current.accepted_setup), body.review))
          throw fail('This bot already finished a different setup review.');
        return;
      }
      const missing = setupGaps(
        body.review.objective,
        body.review.instructions,
        current.setup_answers,
        Boolean(body.chatOnly),
      );
      if (missing.length) throw fail(`Finish the setup steps first: ${missing.join(', ')}.`);
      await client.query(
        "UPDATE bots SET setup_status='complete',accepted_setup=$3::jsonb,setup_answers=setup_answers || jsonb_build_object('chatOnly',$4::boolean),setup_accepted_at=now(),updated_at=now() WHERE id=$1 AND owner_id=$2",
        [botId, ownerId, JSON.stringify(body.review), Boolean(body.chatOnly)],
      );
    }, pool);
    options.refresh?.();
    return view(botId);
  }

  async function answer(botId: string, input: unknown) {
    const body = z
      .discriminatedUnion('action', [
        z.object({ action: z.literal('start_setup') }).strict(),
        z
          .object({
            action: z.literal('save_setup_answer'),
            revision: z.number().int().nonnegative(),
            field: z.enum(['objective', 'instructions']),
            value: z.string().trim().max(botObjectiveLimit),
          })
          .strict(),
        z
          .object({
            action: z.literal('review_setup_section'),
            revision: z.number().int().nonnegative(),
            section: z.enum(['appsReviewed', 'policiesReviewed', 'decisionsReviewed']),
          })
          .strict(),
      ])
      .parse(input);
    await transaction(async (client) => {
      const current = await ownedBotConfiguration(client, ownerId, botId, true);
      if (body.action === 'start_setup') {
        if (!current.setup_answers.started)
          await client.query(
            'UPDATE bots SET setup_answers=setup_answers || \'{"started":true}\'::jsonb WHERE id=$1 AND owner_id=$2',
            [botId, ownerId],
          );
        return;
      }
      if (current.setup_status !== 'pending')
        throw fail('This setup is already complete. Use this bot’s settings to change it.');
      if (body.revision !== current.config_revision)
        throw fail('Setup changed. Reload the current answers before saving.');
      if (body.action === 'save_setup_answer') {
        if (body.field === 'instructions' && body.value.length > botInstructionsLimit)
          throw fail('The setup instructions are too long.', 400);
        await client.query(
          `UPDATE bots SET ${body.field}=$3,setup_answers=setup_answers || jsonb_build_object($4::text,$3::text),updated_at=now() WHERE id=$1 AND owner_id=$2`,
          [botId, ownerId, body.value, body.field],
        );
      } else
        await client.query(
          'UPDATE bots SET setup_answers=setup_answers || jsonb_build_object($3::text,true) WHERE id=$1 AND owner_id=$2',
          [botId, ownerId, body.section],
        );
    }, pool);
    options.refresh?.();
    return view(botId);
  }

  async function defaults(botId: string, input: unknown) {
    const body = z
      .object({ action: z.literal('use_platform_defaults'), review: reviewSchema })
      .strict()
      .parse(input);
    if (body.review.botId !== botId) throw fail('The defaults review belongs to another bot.', 400);
    await transaction(async (client) => {
      await lockConfigurationReview(client, ownerId);
      await ownedBotConfiguration(client, ownerId, botId, true);
      await client.query('SELECT owner_id FROM policy_settings WHERE owner_id=$1 FOR UPDATE', [
        ownerId,
      ]);
      const state = (
        await client.query(
          'SELECT revision,bot_overrides FROM decision_settings WHERE owner_id=$1 FOR UPDATE',
          [ownerId],
        )
      ).rows[0];
      if (!isDeepStrictEqual(await review(client, botId), body.review))
        throw fail('The displayed defaults changed. Review the current bundle before applying it.');
      if (!isDeepStrictEqual(body.review.decisions.overrides, inherited())) {
        if (!state)
          throw fail(
            'Saved evaluator overrides are unavailable. Reload setup before applying defaults.',
          );
        await client.query(
          'UPDATE decision_settings SET revision=revision+1,bot_overrides=$2 WHERE owner_id=$1',
          [ownerId, JSON.stringify({ ...state.bot_overrides, [botId]: inherited() })],
        );
        await client.query(
          "UPDATE bots SET config_revision=config_revision+1,setup_status='pending' WHERE id=$1 AND owner_id=$2",
          [botId, ownerId],
        );
      }
      await client.query(
        'UPDATE bots SET setup_answers=setup_answers || \'{"appsReviewed":true,"policiesReviewed":true,"decisionsReviewed":true}\'::jsonb WHERE id=$1 AND owner_id=$2',
        [botId, ownerId],
      );
    }, pool);
    options.refresh?.();
    return view(botId);
  }

  return {
    view,
    finish,
    answer,
    question,
    defaults,
    registerRoutes(app: FastifyInstance) {
      app.get<{ Params: { id: string } }>('/api/bots/:id/setup', async (request) =>
        view(z.uuid().parse(request.params.id)),
      );
      app.post<{ Params: { id: string } }>('/api/bots/:id/setup/finish', async (request) =>
        finish(z.uuid().parse(request.params.id), request.body),
      );
      app.post<{ Params: { id: string } }>('/api/bots/:id/setup/answers', async (request) =>
        answer(z.uuid().parse(request.params.id), request.body),
      );
      app.post<{ Params: { id: string } }>('/api/bots/:id/setup/defaults', async (request) =>
        defaults(z.uuid().parse(request.params.id), request.body),
      );
    },
  };
}
