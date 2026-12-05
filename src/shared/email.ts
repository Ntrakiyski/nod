import { z } from 'zod';

export const outlookToolkitVersion = '20261204_00';
export const outlookEmailVersion = 'microsoft-graph-v1.0/sendMail-json-v1';
export const outlookEmailAdapter = 'outlook-reviewed-v1';
export const outlookEmailTools = [
  'OUTLOOK_GET_MESSAGE',
  'OUTLOOK_LIST_MESSAGES',
  'OUTLOOK_CREATE_DRAFT',
  'OUTLOOK_CREATE_DRAFT_REPLY',
  'OUTLOOK_SEND_EMAIL',
] as const;

const address = z.email().max(320);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
export const emailAttachmentSchema = z
  .object({
    name: z.string().min(1).max(255),
    mimeType: z.string().min(1).max(200),
    size: z
      .number()
      .int()
      .positive()
      .max(2 * 1024 * 1024),
    sha256: digest,
  })
  .strict();
export const reviewedEmailSchema = z
  .object({
    adapter: z.literal(outlookEmailAdapter),
    toolVersion: z.literal(outlookEmailVersion),
    action: z.literal('OUTLOOK_SEND_EMAIL'),
    schemaDigest: digest,
    argumentsDigest: digest,
    account: z
      .object({ connectionId: z.uuid(), binding: z.string().min(1), identity: address })
      .strict(),
    to: z.array(address).min(1).max(100),
    cc: z.array(address).max(100),
    bcc: z.array(address).max(100),
    subject: z.string().min(1).max(998),
    body: z.string().min(1).max(100_000),
    format: z.enum(['text', 'html']),
    saveToSentItems: z.boolean(),
    attachments: z.array(emailAttachmentSchema).max(1),
    sourceReferences: z.array(z.never()).max(0),
  })
  .strict();
export type ReviewedEmail = z.infer<typeof reviewedEmailSchema>;

export function emailSchemaShape(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(emailSchemaShape);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => [key, emailSchemaShape(item)]),
  );
}

export function emailReviewFields(email: ReviewedEmail) {
  return [
    { label: 'Sending account', value: email.account.identity },
    { label: 'To', value: email.to.join(', ') },
    { label: 'Cc', value: email.cc.join(', ') || 'None' },
    { label: 'Bcc', value: email.bcc.join(', ') || 'None' },
    { label: 'Subject', value: email.subject },
    {
      label: 'Body format',
      value: email.format === 'html' ? 'HTML source, shown as text' : 'Plain text',
    },
    { label: 'Save in Sent Items', value: email.saveToSentItems ? 'Yes' : 'No' },
    {
      label: 'Sending method',
      value: 'Microsoft Graph v1.0 literal message; acceptance does not confirm delivery.',
    },
    {
      label: 'Attachments',
      value: email.attachments.length
        ? email.attachments
            .map(
              (file) =>
                `${file.name} · ${file.mimeType} · ${file.size} bytes · SHA-256 ${file.sha256}`,
            )
            .join('\n')
        : 'None',
    },
    {
      label: 'Source references',
      value: 'None; this sends a literal new message, not a threaded ID-based reply.',
    },
  ];
}
