import { z } from 'zod';
import { isMessageReaction } from './emoji.ts';
import type { ModelSelection } from './models';

export const botNameLimit = 24;
export const botJobLimit = 80;
export const botInstructionsLimit = 2000;
export const botObjectiveLimit = 2000;
const uploaded =
  /^\/api\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const seeded = /^creature:([0-9a-z]{8})$/;

export const botAvatarSchema = z.union([
  z.literal(''),
  z.string().regex(seeded),
  z.string().refine(isMessageReaction, 'Choose one emoji.'),
  z.string().regex(uploaded),
]);
export const avatarUpload = (avatar: string) => uploaded.exec(avatar)?.[1];
export const avatarCreature = (avatar: string) => seeded.exec(avatar)?.[1];
export const newCreatureAvatar = () =>
  `creature:${Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => (byte % 36).toString(36)).join('')}`;

export type BotAvatar = z.infer<typeof botAvatarSchema>;
export type BotStatus = 'idle' | 'working' | 'needs_you' | 'failed';

export const botToolAccessSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('all') }).strict(),
  z
    .object({
      mode: z.literal('selected'),
      grants: z
        .array(
          z
            .object({
              connectionId: z.uuid(),
              pathId: z.uuid().optional(),
              tools: z.array(z.string().min(1).max(200)).max(1000).optional(),
            })
            .strict(),
        )
        .max(200),
    })
    .strict(),
]);

export type BotToolAccess = z.infer<typeof botToolAccessSchema>;

export interface BotSetup {
  status: 'pending' | 'complete';
  revision: number;
  acceptedAt: string | null;
}

export interface Bot {
  id: string;
  name: string;
  job: string;
  objective: string;
  instructions: string;
  avatar: BotAvatar;
  model: ModelSelection;
  toolAccess: BotToolAccess;
  setup: BotSetup;
  createdAt: string;
  status: BotStatus;
  question: string | null;
  lastMessage: { from: 'owner' | 'bot'; text: string } | null;
  latestReply: { id: string; at: string } | null;
}

export interface ArchivedBot {
  id: string;
  name: string;
  job: string;
  avatar: BotAvatar;
  archivedAt: string;
  pausedSchedules: number;
}

export function botName(value: string) {
  const name = value.replace(/\s+/gu, ' ').trim();
  return name && name.length <= botNameLimit ? name : null;
}
