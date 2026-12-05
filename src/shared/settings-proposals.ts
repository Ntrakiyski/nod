import type { DecisionSettings } from './decisions.ts';
import type { PolicyRule } from './policies.ts';

export interface SettingsProposal {
  id: string;
  version: 1;
  surface: 'policies' | 'decisions';
  target: 'policies' | 'decisions';
  botId?: string;
  text: string;
  revision: number;
  fingerprint: string;
  clauses: Array<{
    text: string;
    status: 'enforced' | 'judgment-dependent' | 'unsupported';
    interpretation: string;
  }>;
  questions: string[];
  canSave: boolean;
  rules?: PolicyRule[];
  settings?: DecisionSettings;
}
