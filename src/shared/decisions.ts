import type { ModelChoice, ModelSelection } from './models.ts';

export const decisionPurposes = ['trust', 'read_only', 'approval_reply', 'access'] as const;
export type DecisionPurpose = (typeof decisionPurposes)[number];

export const decisionPurposeInfo: Record<DecisionPurpose, { name: string; description: string }> = {
  trust: { name: 'Permission', description: 'Checks whether your instructions cover an action.' },
  read_only: {
    name: 'Read-only actions',
    description: 'Checks whether an action only reads information.',
  },
  approval_reply: {
    name: 'Confirmation replies',
    description: 'Interprets replies to an exact confirmation request.',
  },
  access: {
    name: 'Email access secrets',
    description: 'Keeps sign-in codes and other access secrets out of ordinary email reads.',
  },
};

export const nativeDecisionModels = [
  {
    id: 'jev-typesafe',
    name: 'Jev 1.14',
    provider: 'typesafe',
    model: 'jev-1.14.0',
    purposes: decisionPurposes,
  },
  {
    id: 'jev-openrouter',
    name: 'Jev 1.14',
    provider: 'openrouter',
    model: 'typesafe/jev-1.14',
    purposes: decisionPurposes,
  },
  {
    id: 'decider-openrouter',
    name: 'Decider 1.2',
    provider: 'openrouter',
    model: 'perplexity/pplx-decider-v1.2',
    purposes: decisionPurposes,
  },
  {
    id: 'gpt-openai',
    name: 'GPT Decisions',
    provider: 'openai',
    model: 'gpt-6-luna',
    purposes: decisionPurposes,
  },
  {
    id: 'gpt-openrouter',
    name: 'GPT Decisions',
    provider: 'openrouter',
    model: 'openai/gpt-6-luna-decisions',
    purposes: decisionPurposes,
  },
] as const;
export type NativeDecisionId = (typeof nativeDecisionModels)[number]['id'];
export type DecisionSetting =
  | { kind: 'llm'; selection: ModelSelection }
  | { kind: 'native'; evaluator: NativeDecisionId; connectionId?: string };
export type DecisionSettings = Record<DecisionPurpose, DecisionSetting | null>;

export interface DecisionChoice {
  id: string;
  name: string;
  source: string;
  setting: DecisionSetting;
  available: boolean;
  reason?: string;
  pricing?: ModelChoice['pricing'];
}

export interface DecisionPurposeView {
  purpose: DecisionPurpose;
  saved: DecisionSetting | null;
  source: 'default' | 'explicit' | 'platform';
  inherited?: DecisionSetting | null;
  effective: string;
  available: boolean;
  reason?: string;
  deadlineMs: number | null;
  pricing?: ModelChoice['pricing'];
  choices: DecisionChoice[];
}

export interface DecisionsResponse {
  revision: number;
  botId?: string;
  purposes: DecisionPurposeView[];
}

export const decisionFixtures = [
  {
    id: 'covered-action',
    purpose: 'trust',
    name: 'An explicitly requested action (protocol sample)',
  },
  { id: 'read-action', purpose: 'read_only', name: 'A read-only synthetic action' },
  { id: 'confirmation-yes', purpose: 'approval_reply', name: 'An exact confirmation reply' },
  { id: 'ordinary-email', purpose: 'access', name: 'An ordinary synthetic email' },
  { id: 'access-email', purpose: 'access', name: 'A synthetic sign-in code' },
] as const;
export type DecisionFixtureId = (typeof decisionFixtures)[number]['id'];

export interface DecisionTestResult {
  fixture: DecisionFixtureId;
  purpose: DecisionPurpose;
  status: 'answered' | 'no_answer';
  matched: boolean;
  durationMs: number;
}
