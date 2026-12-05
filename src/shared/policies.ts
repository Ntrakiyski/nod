import { z } from 'zod';
import { outlookEmailAdapter } from './email.ts';

export const policyMatchSchema = z
  .object({
    action: z
      .string()
      .min(1)
      .max(200)
      .regex(/^(?:\*|[A-Za-z][A-Za-z0-9_.:-]*\*?)$/),
    connectionId: z.uuid().optional(),
    pathId: z.uuid().optional(),
    tool: z.string().min(1).max(200).optional(),
    host: z
      .string()
      .min(1)
      .max(253)
      .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
      .optional(),
  })
  .strict()
  .refine((match) => !match.pathId || Boolean(match.connectionId), {
    message: 'Choose a connection when selecting an access path.',
  });

export const policyRuleSchema = z
  .object({
    id: z.uuid(),
    name: z.string().trim().min(1).max(120),
    effect: z.enum(['allow', 'ask', 'deny']),
    enabled: z.boolean(),
    botId: z.uuid().optional(),
    match: policyMatchSchema,
    emailProtection: z.literal(outlookEmailAdapter).optional(),
  })
  .strict()
  .refine(
    (rule) =>
      !rule.emailProtection ||
      (rule.match.action === '*' &&
        Boolean(rule.match.connectionId) &&
        !rule.match.pathId &&
        !rule.match.tool &&
        !rule.match.host &&
        rule.effect === 'ask'),
    { message: 'Outlook protection needs one exact account and the reviewed email preset.' },
  );

export const policySettingsSchema = z
  .object({ revision: z.number().int().nonnegative(), rules: z.array(policyRuleSchema).max(200) })
  .strict();

export const policyDescriptorSchema = z
  .object({
    action: z.string().min(1).max(200),
    connectionId: z.uuid().optional(),
    pathId: z.uuid().optional(),
    tool: z.string().min(1).max(200).optional(),
    host: z.string().min(1).max(253).optional(),
  })
  .strict();

export type PolicyRule = z.infer<typeof policyRuleSchema>;
export type PolicySettings = z.infer<typeof policySettingsSchema>;
export type ScopedPolicySettings = PolicySettings & { botId: string; inherited: PolicyRule[] };
export type PolicyDescriptor = z.infer<typeof policyDescriptorSchema>;
export type PolicyResult = { effect: 'allow' | 'ask' | 'deny'; ruleIds: string[] };
