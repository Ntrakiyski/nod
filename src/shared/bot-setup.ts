import type { BotToolAccess } from './bots.ts';
import type { DecisionSettings } from './decisions.ts';
import type { ModelSelection } from './models.ts';
import type { PolicySettings } from './policies.ts';

export interface BotSetupReview {
  version: 1;
  botId: string;
  configRevision: number;
  metadataDigest: string;
  objective: string;
  instructions: string;
  model: ModelSelection;
  toolAccess: Extract<BotToolAccess, { mode: 'selected' }>;
  policies: PolicySettings;
  decisions: {
    revision: number;
    platform: DecisionSettings;
    overrides: DecisionSettings;
  };
}

export interface BotSetupDraft {
  job?: string;
  objective?: string;
  instructions?: string;
  apps?: Array<{ app: string; tools: string[] }>;
  policies?: string;
  decisions?: string;
  schedule?: { text: string };
  followUps?: Array<{ question: string; choices: string[] }>;
}

export const botSetupSteps = [
  'Goal',
  'How I’ll work',
  'Apps',
  'Rules',
  'Asking first',
  'Finish',
] as const;

export const botSetupOpening = (name: string) =>
  `Hi, I’m ${name}. Tell me in 1–2 sentences what you’d like me to do for you.`;

export interface BotSetupResponse {
  status: 'pending' | 'complete';
  revision: number;
  acceptedAt: string | null;
  review: BotSetupReview | null;
  reason?: string;
  answers: Record<string, unknown>;
  draft: BotSetupDraft;
  step: number;
  question: string;
}
