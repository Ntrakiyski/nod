import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { z } from 'zod';
import {
  emailSchemaShape,
  outlookEmailAdapter,
  outlookEmailVersion,
  reviewedEmailSchema,
  type ReviewedEmail,
} from '../shared/email.ts';
import { workspaceFileReference } from './integration-files.ts';

const recipient = z.email().max(320);
const recipients = z.array(recipient).max(100);
const outgoing = z
  .object({
    connectionId: z.uuid(),
    user_id: z.literal('me').default('me'),
    to_recipients: recipients.min(1),
    cc_recipients: recipients.default([]),
    bcc_recipients: recipients.default([]),
    subject: z
      .string()
      .min(1)
      .max(998)
      .regex(/^[^\r\n\u0000]*$/),
    body: z.string().min(1).max(100_000),
    is_html: z.boolean().default(false),
    save_to_sent_items: z.boolean().default(true),
    attachment: workspaceFileReference
      .extend({
        size: z
          .number()
          .int()
          .positive()
          .max(2 * 1024 * 1024),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .optional(),
  })
  .strict();

export class EmailApprovalError extends Error {
  readonly statusCode = 409;
  readonly notRun = true;
}

export function emailDigest(value: unknown) {
  return createHash('sha256')
    .update(JSON.stringify(emailSchemaShape(value)))
    .digest('hex');
}

export function validateOutlookSendContract(
  contract: { adapter: string; version: string } | undefined,
) {
  if (contract?.adapter !== outlookEmailAdapter || contract.version !== outlookEmailVersion)
    throw new EmailApprovalError(
      'The version-bound Outlook literal sending contract is unavailable or changed. Nothing was sent.',
    );
  return emailDigest(z.toJSONSchema(outgoing, { target: 'draft-7' }));
}

export function prepareReviewedEmail(
  args: Record<string, unknown>,
  account: ReviewedEmail['account'],
  contract: { adapter: string; version: string } | undefined,
): ReviewedEmail {
  const parsed = outgoing.safeParse(args);
  if (!parsed.success)
    throw new EmailApprovalError(
      'The Outlook literal message is incomplete or has unsupported recipients, content, account selection or attachment evidence. Nothing was sent.',
    );
  const input = parsed.data;
  const schemaDigest = validateOutlookSendContract(contract);
  if (input.connectionId !== account.connectionId)
    throw new EmailApprovalError(
      'The selected Outlook account does not match the message. Nothing was sent.',
    );
  return reviewedEmailSchema.parse({
    adapter: outlookEmailAdapter,
    toolVersion: outlookEmailVersion,
    action: 'OUTLOOK_SEND_EMAIL',
    schemaDigest,
    argumentsDigest: emailDigest(input),
    account,
    to: input.to_recipients,
    cc: input.cc_recipients,
    bcc: input.bcc_recipients,
    subject: input.subject,
    body: input.body,
    format: input.is_html ? 'html' : 'text',
    saveToSentItems: input.save_to_sent_items,
    attachments: input.attachment
      ? [
          {
            name: input.attachment.name ?? basename(input.attachment.workspaceFile),
            mimeType: input.attachment.mimeType,
            size: input.attachment.size,
            sha256: input.attachment.sha256,
          },
        ]
      : [],
    sourceReferences: [],
  });
}

export function assertReviewedEmail(saved: unknown, current: ReviewedEmail) {
  const parsed = reviewedEmailSchema.safeParse(saved);
  if (!parsed.success || emailDigest(parsed.data) !== emailDigest(current))
    throw new EmailApprovalError(
      'The reviewed Outlook message, account, source references, attachments or tool contract changed. Ask for a fresh review; nothing was sent.',
    );
}

export function literalEmailArguments(args: Record<string, unknown>) {
  const input = outgoing.safeParse(args);
  if (!input.success)
    throw new EmailApprovalError(
      'The Outlook literal message cannot be sent without complete reviewed evidence. Nothing was sent.',
    );
  return input.data;
}
