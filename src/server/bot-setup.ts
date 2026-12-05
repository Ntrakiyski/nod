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
const conversationSchema = z.object({ draft: draftSchema, reply: text(1200) }).strict();
const conversationJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['draft', 'reply'],
  properties: {
    reply: { type: 'string' },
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
    draft: {
      ...text('job', 200),
      ...text('objective', botObjectiveLimit),
      ...text('instructions', botInstructionsLimit),
      ...text('policies', 2000),
      ...text('decisions', 2000),
      ...(apps.length ? { apps } : {}),
      ...(scheduleText ? { schedule: { text: scheduleText } } : {}),
      ...(followUps.length ? { followUps } : {}),
    },
  };
};
const conversationInstructions = `You are a new assistant talking with your owner in chat for the first time, so they can set you up. Speak in the first person as yourself (use assistantName), warm, natural and brief, like a capable new colleague. You only draft suggestions; nothing you return is granted or enabled by you. Never say an app is connected or setup is finished. Never ask for passwords, codes or card numbers.

The setup is a conversation with these steps: 1 the goal, 2 how you will work, 3 which apps and tools (the owner confirms those with buttons, never you), 4 the rules you must follow, 5 when to ask first, 6 finish. currentStep says where you are. approvedThisTurn names the step the owner just approved and recorded; when it is set, acknowledge briefly and move on to the next step without asking that step's question again.

Messages are the chat so far. Respond to the owner's latest message specifically; never repeat a previous reply word for word and never just re-ask your opening question.

Stay on the current step. At step 1 talk only about the goal, at step 2 only about how you will work, at step 4 only about the rules, at step 5 only about when to ask first. Never mention or ask about a later step, and never say "next, the apps" until every earlier step is approved and recorded. If the owner's message approves but also adds a change, treat it as feedback: update the draft, restate that same step with the change, and ask again. Only move on when approvedThisTurn names the current step.

If the latest message is vague, too short or ambiguous (for example "owning my email" or "help me"), do not guess and do not fill the draft from it: say briefly what you understood, then ask one concrete clarifying question with 2-4 example answers as followUps (for example for email: "Sort and clean up my inbox", "Draft replies for me", "Summarise important mail"). Ask one question at a time.

Once the job is clear, infer its kind and keep the draft updated: a one-line objective in the first person; short plain instructions on how to behave; apps by lowercase app slug from availableApps when possible, with the specific tools the job needs, preferring read, search, label, archive and draft tools and leaving out sending and deleting unless the owner clearly asked; always a plain-English rules line (for email work: never send without my approval, never delete, ask before unsubscribing); plain-English guidance for when to ask rather than assume; a schedule only if the owner mentioned timing; and at most two follow-up questions specific to the job with two to four short answer choices. Keep earlier draft values unless the owner changed them.

At step 1 put the drafted goal in your message as one short paragraph and ask if it looks right. At step 2 do the same for how you will work. At step 3 ask which apps to use and say the tools are picked below for the owner to confirm. At step 4 list each proposed rule on its own line and ask if you should follow them. At step 5 state how you will work and when you will ask, then say the summary and the Finish setup button are below. Avoid technical words. Reply with JSON only: {"reply": string, "draft": {...}}.`;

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

const approvalText = (value: string) => {
  const text = value
    .trim()
    .toLowerCase()
    .replaceAll('’', "'")
    .replace(/[!.,;:\s]+$/g, '');
  if (!text || text.length > 60) return false;
  if (/\b(no|not|but|except|instead|change|wait|hold|however|minus)\b/.test(text)) return false;
  return /^(?:(?:looks|look) (?:right|good|great|fine)|(?:that|this|it|its|it's)(?:'s| is)? (?:right|good|great|fine|ok(?:ay)?)|ok(?:ay)?|yes|yeah|yep|sure|perfect|great|good|sounds good|i like it|approved?|go ahead|do it|use (?:these|them|those|the recommended|recommended|defaults))$/.test(
    text,
  );
};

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

  const questionFor = (
    name: string,
    objective: string,
    instructions: string,
    answers: Record<string, unknown>,
  ) => {
    const step = stepFor(objective, instructions, answers);
    const draft = draftOf(answers);
    if (step === 1)
      return draft.objective
        ? `Here’s what I understood: “${draft.objective}”. Does that look right?`
        : objective.trim()
          ? `Hi, I’m ${name}. I already have this goal: “${objective.trim()}”. Is that still right?`
          : botSetupOpening(name);
    if (step === 2)
      return draft.instructions
        ? `Here’s how I’d work: “${draft.instructions}”. Does that look right?`
        : 'How should I work? For example, how often to check, what to leave alone and what to do first.';
    if (step === 3)
      return 'Which apps should I use? I picked the tools I think I need below. Confirm them, or tell me what to change.';
    if (step === 4)
      return draft.policies
        ? `These are the rules I’d follow: “${draft.policies}”. Shall I use them?`
        : 'What must I never do, or ask you about first?';
    if (step === 5)
      return 'When should I ask you instead of guessing? The recommended settings work for most people.';
    return 'All set. Have a look at the summary below and tap Finish setup when you’re happy.';
  };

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
      const approved = await approve(
        stepFor(profile.objective, profile.instructions, current.setup_answers),
        current.setup_answers,
        profile,
        messages,
      );
      const latest = approved ? await profileOf(pool, botId) : { current, profile };
      const apps = (
        await pool.query<{ slug: string }>(
          'SELECT DISTINCT slug FROM app_connections WHERE owner_id=$1 AND account_active AND NOT revoked ORDER BY slug',
          [ownerId],
        )
      ).rows.map((row) => row.slug);
      turn.signal.throwIfAborted();
      const result = conversationSchema.safeParse(
        lenient(
          await generate(
            turn.turnId,
            conversationInstructions,
            {
              assistantName: profile.name,
              currentStep: stepFor(
                latest.profile.objective,
                latest.profile.instructions,
                latest.current.setup_answers,
              ),
              approvedThisTurn: approved ?? null,
              saved: {
                objective: latest.profile.objective,
                instructions: latest.profile.instructions,
              },
              draft: draftOf(latest.current.setup_answers),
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
      await fenced((client) =>
        client.query(
          "UPDATE bots SET setup_answers=setup_answers || jsonb_build_object('draft',$3::jsonb) WHERE id=$1 AND owner_id=$2 AND setup_status='pending'",
          [
            botId,
            ownerId,
            JSON.stringify({ ...draftOf(latest.current.setup_answers), ...result.data.draft }),
          ],
        ),
      );
      options.refresh?.();
      return result.data.reply || (await fallbackNow());
    }

    async function approve(
      step: number,
      answers: Record<string, unknown>,
      saved: { objective: string; instructions: string },
      messages: Array<{ from: string; text: string }>,
    ) {
      const last = messages.filter((message) => message.from === 'owner').at(-1)?.text ?? '';
      if (!approvalText(last)) return undefined;
      const draft = draftOf(answers);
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
        const text = draft.policies?.trim();
        if (!text || !options.applySection) return undefined;
        if (!(await options.applySection(botId, 'policies', text))) return undefined;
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
        if (text && options.applySection && !(await options.applySection(botId, 'decisions', text)))
          return undefined;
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
