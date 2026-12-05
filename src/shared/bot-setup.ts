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

export interface BotSetupResponse {
  status: 'pending' | 'complete';
  revision: number;
  acceptedAt: string | null;
  review: BotSetupReview | null;
  reason?: string;
  answers: Record<string, unknown>;
  question: string;
}
