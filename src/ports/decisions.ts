import type { ProviderUsageEvent } from './provider-usage.ts';
import type { DecisionPurpose } from '../shared/decisions.ts';

export interface DecisionQuestion {
  name: string;
  format?: 'predicate';
  instructions?: string;
  minProbability?: number;
  uncertainValue?: string | boolean;
  choices: Array<{ value: string | boolean; description: string }>;
}

export type ModelReview = (
  instructions: string,
  input: object,
  signal?: AbortSignal,
  question?: DecisionQuestion,
  responseSchema?: Record<string, unknown>,
  context?: DecisionContext,
) => Promise<unknown>;

export type DecisionContext = { turnId: string } | { sessionId: string };

export interface DecisionReview {
  review: ModelReview;
  decisions?: DecisionModel;
}

export type DecisionResolver = (
  purpose: DecisionPurpose,
  context?: DecisionContext,
) => Promise<DecisionReview | undefined>;

export interface DecisionRequest {
  instructions: string;
  input: object;
  question: DecisionQuestion;
  additionalQuestions?: DecisionQuestion[];
  includeModel?: boolean;
}

export interface DecisionSelection {
  provider: string;
  model: string;
}

export interface DecisionModel {
  configured?: boolean;
  select?(signal?: AbortSignal): Promise<DecisionModel | undefined>;
  check(
    request: DecisionRequest & { forModel?: (selection: DecisionSelection) => DecisionRequest },
    signal?: AbortSignal,
    report?: (usage: ProviderUsageEvent) => void,
  ): Promise<unknown>;
}
