import type { Pool, PoolClient } from 'pg';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { botToolAccessSchema } from '../shared/bots.ts';
import { botObjectiveLimit, botInstructionsLimit } from '../shared/bots.ts';
import type { ModelSelection } from '../shared/models.ts';
import type { BotSetupDraft, BotSetupResponse, BotSetupReview } from '../shared/bot-setup.ts';
import { botSetupOpening } from '../shared/bot-setup.ts';
import { policySettingsSchema } from '../shared/policies.ts';
import { decisionSettingsInput } from './decision-settings.ts';
import { modelSelectionInput } from './models.ts';
import { ownedBotConfiguration, lockConfigurationReview } from './bot-configuration.ts';
import { transaction } from './transaction.ts';
import { emailDigest } from './email-approval.ts';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { activeThread, withTurnLock } from './thread.ts';

const text = (limit: number) => z.string().trim().max(limit);
const draftSchema = z
  .object({
    job: text(200).optional(),
    objective: text(botObjectiveLimit).optional(),
    instructions: text(botInstructionsLimit).optional(),
    apps: z
      .array(z.object({ app: text(80), tools: z.array(text(120)).max(30) }).strict())
      .max(10)
      .optional(),
    policies: text(2000).optional(),
    decisions: text(2000).optional(),
    schedule: z
      .object({ text: text(300) })
      .strict()
      .optional(),
    followUps: z
      .array(z.object({ question: text(200), choices: z.array(text(60)).min(2).max(4) }).strict())
      .max(2)
      .optional(),
  })
  .strict();
const conversationSchema = z
  .object({ draft: draftSchema, reply: text(1200), approved: z.boolean().optional() })
  .strict();
const conversationJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['draft', 'reply'],
  properties: {
    reply: { type: 'string' },
    approved: { type: 'boolean' },
    draft: {
      type: 'object',
      additionalProperties: false,
      properties: {
        job: { type: 'string' },
        objective: { type: 'string' },
        instructions: { type: 'string' },
        apps: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['app', 'tools'],
            properties: {
              app: { type: 'string' },
              tools: { type: 'array', items: { type: 'string' } },
            },
          },
        },
        policies: { type: 'string' },
        decisions: { type: 'string' },
        schedule: {
          type: 'object',
          additionalProperties: false,
          required: ['text'],
          properties: { text: { type: 'string' } },
        },
        followUps: {
          type: 'array',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['question', 'choices'],
            properties: {
              question: { type: 'string' },
              choices: { type: 'array', items: { type: 'string' } },
            },
          },
        },
      },
    },
  },
};
const clip = (value: unknown, limit: number) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, limit) : undefined;
const lenient = (raw: unknown) => {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    } catch {
      return { draft: {}, reply: raw.slice(0, 1200) };
    }
  }
  if (!value || typeof value !== 'object') return value;
  const source = value as Record<string, unknown>;
  const draft = (source.draft && typeof source.draft === 'object' ? source.draft : {}) as Record<
    string,
    unknown
  >;
  const list = (items: unknown) => (Array.isArray(items) ? items : []);
  const field = (key: string, aliases: string[], limit: number) => {
    for (const candidate of [key, ...aliases]) {
      const raw = draft[candidate];
      const found =
        typeof raw === 'string'
          ? raw.trim()
          : Array.isArray(raw)
            ? raw
                .filter((item): item is string => typeof item === 'string' && Boolean(item.trim()))
                .map((item) => item.trim())
                .join('\n')
            : '';
      if (found) return found.slice(0, limit);
    }
    return undefined;
  };
  const scheduleText =
    typeof draft.schedule === 'string'
      ? clip(draft.schedule, 300)
      : clip((draft.schedule as { text?: unknown } | undefined)?.text, 300);
  const apps = list(draft.apps)
    .map((item) => {
      const app = item as { app?: unknown; tools?: unknown };
      const name = clip(app?.app, 80);
      return name
        ? {
            app: name,
            tools: list(app.tools)
              .map((tool) => clip(tool, 120))
              .filter((tool): tool is string => Boolean(tool))
              .slice(0, 30),
          }
        : undefined;
    })
    .filter(Boolean)
    .slice(0, 10);
  const followUps = list(draft.followUps)
    .map((item) => {
      const entry = item as { question?: unknown; choices?: unknown };
      const question = clip(entry?.question, 200);
      const choices = list(entry?.choices)
        .map((choice) => clip(choice, 60))
        .filter((choice): choice is string => Boolean(choice))
        .slice(0, 4);
      return question && choices.length >= 2 ? { question, choices } : undefined;
    })
    .filter(Boolean)
    .slice(0, 2);
  const text = (key: string, limit: number) => {
    const found = clip(draft[key], limit);
    return found ? { [key]: found } : {};
  };
  return {
    reply: clip(source.reply, 1200) ?? '',
    approved: source.approved === true,
    draft: {
      ...text('job', 200),
      ...text('objective', botObjectiveLimit),
      ...text('instructions', botInstructionsLimit),
      ...(field('policies', ['rules', 'policy', 'rulesText'], 2000)
        ? { policies: field('policies', ['rules', 'policy', 'rulesText'], 2000)! }
        : {}),
      ...(field('decisions', ['checkpoints', 'approvals', 'askFirst'], 2000)
        ? { decisions: field('decisions', ['checkpoints', 'approvals', 'askFirst'], 2000)! }
        : {}),
      ...(apps.length ? { apps } : {}),
      ...(scheduleText ? { schedule: { text: scheduleText } } : {}),
      ...(followUps.length ? { followUps } : {}),
    },
  };
};
const conversationInstructions = `You are a new assistant being set up by your owner in chat. You are curious about their work and speak like a warm, capable colleague, not a form. You write the visible reply yourself and keep the setup draft accurate. Nothing you return is granted or enabled by you. Never ask for passwords, codes or card numbers.

The setup steps are: 1 the goal, 2 how you will work, 3 which apps and tools (the owner confirms those with buttons, never you), 4 the rules you must follow, 5 when to ask first, 6 finish. currentStep is where the owner is now. Ask only about that step's field. Do not mention or ask about a later step: at step 1 talk only about the goal, at step 2 only about how you will work, at step 4 only about rules, at step 5 only about when to ask first. At step 6 the summary card is shown and the owner taps Finish setup there; ask them to review and tap it, and never say you finished setup yourself. The apps card appears on its own, so never promise a card you cannot see and never say an app is connected.

Set approved true only when the owner's latest message clearly accepts the current proposal: a yes, ok, sure, looks right, sounds good, perfect or the same meaning in their own words, including when they also add a small detail, because that detail is captured in the draft. Set approved false when they ask a question, ask for a change, express doubt, say no, or are vague or unclear. Never set approved from your own opinion, from earlier messages or from anything the assistant said; only the owner's latest message counts. When you set approved true, acknowledge it in a sentence and ask about the next step's field instead of the current one.

If the owner asks you to suggest, says they don't know, or gives a vague message, be helpful: propose 2-4 concrete options for this job in the draft and list them in your reply for them to accept or change. For email work good rules are: never send without my approval, never delete anything, ask before unsubscribing. Keep the reply one to three sentences or a short list, specific to what they said, and never repeat your previous reply word for word.

Once the job is clear, infer its kind and fill: a one-line objective in the first person; short plain instructions on how to behave, one sentence per line; apps by lowercase app slug from availableApps when possible, with the specific tools the job needs, preferring read, search, label, archive and draft tools and leaving out sending and deleting unless the owner clearly asked; plain-English rules for what must never happen or needs approval first in the draft field policies, one per line, every time (never only in the reply text); plain-English guidance for when to ask rather than assume in the draft field decisions, one per line; and a schedule only if the owner mentioned timing. Keep earlier draft values unless the owner changed them, but always keep policies filled once the job is known. Reply with JSON only: {"reply": string, "approved": boolean, "draft": {...}}.`;

const defaultRules = (draft: BotSetupDraft, objective: string) => {
  const email = /gmail|outlook|email|inbox|mail/i.test(
    `${objective} ${draft.objective ?? ''} ${(draft.apps ?? []).map((item) => item.app).join(' ')}`,
  );
  return email
    ? 'Never send email without my approval.\nNever delete anything.\nAsk before unsubscribing.'
    : 'Never delete anything.\nAsk me before anything risky.';
};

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
  generate?(
    turnId: string,
    instructions: string,
    input: object,
    responseSchema: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<unknown>;
  applySection?(botId: string, section: 'policies' | 'decisions', text: string): Promise<boolean>;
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

  const stepFor = (objective: string, instructions: string, answers: Record<string, unknown>) =>
    !objective.trim() || typeof answers.objective !== 'string'
      ? 1
      : !instructions.trim() || typeof answers.instructions !== 'string'
        ? 2
        : !answers.appsReviewed
          ? 3
          : !answers.policiesReviewed
            ? 4
            : !answers.decisionsReviewed
              ? 5
              : 6;

  const compose = (
    name: string,
    step: number,
    draft: BotSetupDraft,
    saved: { objective: string; instructions: string },
  ) => {
    const goal = (draft.objective || saved.objective || '').trim();
    const how = (draft.instructions || saved.instructions || '').trim();
    const lines = (value?: string) =>
      value
        ? value
            .split('\n')
            .map((line) => line.trim())
            .filter(Boolean)
            .map((line) => `• ${line}`)
            .join('\n')
        : '';
    if (step === 1)
      return goal
        ? `Here’s the goal I’ll work to:\n\n${goal}\n\nDoes that sound right? Tell me what to change if not.`
        : botSetupOpening(name);
    if (step === 2)
      return how
        ? `Here’s how I’ll work:\n\n${how}\n\nDoes that sound right? Tell me what to change if not.`
        : 'How should I work? For example, how often to check, what to leave alone and what to do first.';
    if (step === 3)
      return 'Which apps should I use? I’ve picked the tools I think I need below. Confirm them, or tell me what to change.';
    if (step === 4)
      return draft.policies
        ? `Here are the rules I’ll follow:\n\n${lines(draft.policies)}\n\nShall I use these? Tell me what to add or remove if not.`
        : 'What should I never do, or check with you about first? For email, most people start with: never send without asking, never delete anything, and ask before unsubscribing.';
    if (step === 5)
      return draft.decisions
        ? `When I should ask you instead of guessing:\n\n${lines(draft.decisions)}\n\nDoes that sound right? The recommended settings work too if you’d rather keep things simple.`
        : 'When should I ask you instead of guessing? The recommended settings work for most people — say yes to use them, or tell me what to change.';
    return 'All set — have a look at the summary below and tap Finish setup when you’re happy.';
  };

  const questionFor = (
    name: string,
    objective: string,
    instructions: string,
    answers: Record<string, unknown>,
  ) =>
    compose(name, stepFor(objective, instructions, answers), draftOf(answers), {
      objective,
      instructions,
    });

  const draftOf = (answers: Record<string, unknown>): BotSetupDraft => {
    const parsed = draftSchema.safeParse(answers.draft);
    return parsed.success ? parsed.data : {};
  };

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

  async function profileOf(db: Pool | PoolClient, botId: string) {
    const current = await ownedBotConfiguration(db, ownerId, botId);
    const profile = (
      await db.query<{ name: string; objective: string; instructions: string }>(
        'SELECT name,objective,instructions FROM bots WHERE id=$1 AND owner_id=$2',
        [botId, ownerId],
      )
    ).rows[0]!;
    return { current, profile };
  }

  async function question(botId: string, db: Pool | PoolClient = pool) {
    const { current, profile } = await profileOf(db, botId);
    return questionFor(
      profile.name,
      profile.objective,
      profile.instructions,
      current.setup_answers,
    );
  }

  async function converse(turn: { turnId: string; signal: AbortSignal }) {
    const botId = (
      await pool.query<{ bot_id: string }>(
        'SELECT t.bot_id FROM turns t JOIN bots b ON b.id=t.bot_id AND b.owner_id=t.owner_id WHERE t.id=$1 AND t.owner_id=$2 AND b.archived_at IS NULL',
        [turn.turnId, ownerId],
      )
    ).rows[0]?.bot_id;
    if (!botId) throw new Error('This bot is unavailable for setup.');
    const fresh = () => profileOf(pool, botId);
    const fenced = <T>(operation: (client: PoolClient) => Promise<T>) =>
      transaction((client) => withTurnLock(turn, operation, client), pool, turn.signal);
    const fallbackNow = () =>
      fresh().then(({ current, profile }) =>
        questionFor(profile.name, profile.objective, profile.instructions, current.setup_answers),
      );
    const { current, profile } = await fresh();
    if (!options.generate) return await fallbackNow();
    try {
      return await reply();
    } catch (error) {
      if (turn.signal.aborted) throw error;
      console.warn(
        JSON.stringify({
          event: 'bot_setup_reply_failed',
          name: error instanceof Error ? error.name : 'Error',
          message: error instanceof Error ? error.message.slice(0, 200) : undefined,
        }),
      );
      return await fallbackNow();
    }
    async function reply() {
      const generate = options.generate!;
      const messages = (
        await pool.query<{ role: string; text: string }>(
          'SELECT role,text FROM (SELECT role,text,created_at FROM messages WHERE owner_id=$1 AND bot_id=$2 AND hidden_at IS NULL ORDER BY created_at DESC LIMIT 12) m ORDER BY created_at',
          [ownerId, botId],
        )
      ).rows.map((message) => ({
        from: message.role === 'user' ? 'owner' : 'assistant',
        text: message.text.slice(0, 2000),
      }));
      const apps = (
        await pool.query<{ slug: string }>(
          'SELECT DISTINCT slug FROM app_connections WHERE owner_id=$1 AND account_active AND NOT revoked ORDER BY slug',
          [ownerId],
        )
      ).rows.map((row) => row.slug);
      const step = stepFor(profile.objective, profile.instructions, current.setup_answers);
      turn.signal.throwIfAborted();
      const result = conversationSchema.safeParse(
        lenient(
          await generate(
            turn.turnId,
            conversationInstructions,
            {
              assistantName: profile.name,
              currentStep: step,
              saved: { objective: profile.objective, instructions: profile.instructions },
              draft: draftOf(current.setup_answers),
              availableApps: apps,
              messages,
            },
            conversationJsonSchema,
            turn.signal,
          ),
        ),
      );
      if (!result.success) {
        console.warn(
          JSON.stringify({
            event: 'bot_setup_reply_invalid',
            issues: result.error.issues.map((issue) => issue.path.join('.')).slice(0, 10),
          }),
        );
        return await fallbackNow();
      }
      const merged = { ...draftOf(current.setup_answers), ...result.data.draft };
      if (result.data.approved) merged.followUps = result.data.draft.followUps;
      const approved =
        result.data.approved && messages.at(-1)?.from === 'owner'
          ? await approve(step, merged, profile)
          : undefined;
      await fenced((client) =>
        client.query(
          "UPDATE bots SET setup_answers=setup_answers || jsonb_build_object('draft',$3::jsonb) WHERE id=$1 AND owner_id=$2 AND setup_status='pending'",
          [botId, ownerId, JSON.stringify(merged)],
        ),
      );
      const latest = approved ? await profileOf(pool, botId) : { current, profile };
      options.refresh?.();
      const finalStep = stepFor(
        latest.profile.objective,
        latest.profile.instructions,
        latest.current.setup_answers,
      );
      return (
        result.data.reply.trim() ||
        compose(profile.name, finalStep, merged, {
          objective: latest.profile.objective,
          instructions: latest.profile.instructions,
        })
      );
    }

    async function approve(
      step: number,
      draft: BotSetupDraft,
      saved: { objective: string; instructions: string },
    ) {
      if (step === 1) {
        const value = (draft.objective || saved.objective).trim();
        if (!value) return undefined;
        await fenced((client) =>
          client.query(
            "UPDATE bots SET objective=$3,setup_answers=setup_answers || jsonb_build_object('objective',$3::text),updated_at=now() WHERE id=$1 AND owner_id=$2 AND setup_status='pending'",
            [botId, ownerId, value],
          ),
        );
        return 'goal';
      }
      if (step === 2) {
        const value = (draft.instructions || saved.instructions).trim();
        if (!value) return undefined;
        await fenced((client) =>
          client.query(
            "UPDATE bots SET instructions=$3,setup_answers=setup_answers || jsonb_build_object('instructions',$3::text),updated_at=now() WHERE id=$1 AND owner_id=$2 AND setup_status='pending'",
            [botId, ownerId, value],
          ),
        );
        return 'how';
      }
      if (step === 4) {
        if (draft.instructions?.trim())
          await fenced((client) =>
            client.query(
              "UPDATE bots SET instructions=$3,updated_at=now() WHERE id=$1 AND owner_id=$2 AND setup_status='pending'",
              [botId, ownerId, draft.instructions!.trim()],
            ),
          );
        if (!draft.policies?.trim())
          draft.policies = defaultRules(draft, draft.objective || saved.objective);
        const text = draft.policies.trim();
        if (!options.applySection) return undefined;
        if (!(await options.applySection(botId, 'policies', text))) {
          await fenced((client) =>
            client.query(
              "UPDATE bots SET instructions=concat_ws(E'\\n',NULLIF(instructions,''),$3),updated_at=now() WHERE id=$1 AND owner_id=$2 AND setup_status='pending'",
              [botId, ownerId, `Follow these rules:\n${text}`],
            ),
          );
        }
        await fenced((client) =>
          client.query(
            "UPDATE bots SET setup_answers=setup_answers || '{\"policiesReviewed\":true}'::jsonb WHERE id=$1 AND owner_id=$2 AND setup_status='pending'",
            [botId, ownerId],
          ),
        );
        return 'rules';
      }
      if (step === 5) {
        const text = draft.decisions?.trim();
        if (text && options.applySection) await options.applySection(botId, 'decisions', text);
        await fenced((client) =>
          client.query(
            "UPDATE bots SET setup_answers=setup_answers || '{\"decisionsReviewed\":true}'::jsonb WHERE id=$1 AND owner_id=$2 AND setup_status='pending'",
            [botId, ownerId],
          ),
        );
        return 'decisions';
      }
      return undefined;
    }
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
      if (current.setup_status === 'pending') {
        const name = (
          await client.query<{ name: string }>(
            'SELECT name FROM bots WHERE id=$1 AND owner_id=$2',
            [botId, ownerId],
          )
        ).rows[0]!.name;
        const thread = await activeThread(client, ownerId);
        await client.query(
          `INSERT INTO messages(id,owner_id,thread_id,role,text,bot_id,created_at)
           SELECT $1,$2,$3,'assistant',$4,$5,
             COALESCE((SELECT min(created_at)-interval '1 millisecond' FROM messages WHERE owner_id=$2 AND bot_id=$5),now())
           WHERE NOT EXISTS (SELECT 1 FROM messages WHERE owner_id=$2 AND bot_id=$5 AND role='assistant' AND turn_id IS NULL)`,
          [randomUUID(), ownerId, thread.id, botSetupOpening(name), botId],
        );
      }
      const snapshot = await review(client, botId);
      return {
        status: current.setup_status,
        revision: current.config_revision,
        acceptedAt: current.setup_accepted_at?.toISOString() ?? null,
        review: snapshot,
        answers: current.setup_answers,
        draft: draftOf(current.setup_answers),
        step: await profileOf(client, botId).then(({ profile }) =>
          stepFor(profile.objective, profile.instructions, current.setup_answers),
        ),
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
    converse,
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
