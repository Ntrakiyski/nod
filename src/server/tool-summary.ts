import type { DiscoveredTool } from '../ports/discovered.ts';
import type { McpToolSummary } from '../shared/contracts.ts';

const crudVerbs: Record<string, McpToolSummary['operation']> = {
  add: 'Create',
  create: 'Create',
  insert: 'Create',
  fetch: 'Read',
  find: 'Read',
  get: 'Read',
  list: 'Read',
  read: 'Read',
  search: 'Read',
  edit: 'Update',
  patch: 'Update',
  rename: 'Update',
  update: 'Update',
  delete: 'Delete',
  remove: 'Delete',
};

export function summarizeTool(
  tool: Pick<DiscoveredTool, 'name' | 'description' | 'annotations'>,
): McpToolSummary {
  const name = tool.name;
  const description = tool.description ?? '';
  if (tool.annotations?.readOnlyHint === true)
    return { name, description, operation: 'Read', inferred: false };
  const action = name.toLowerCase().split('__').at(-1) ?? '';
  const verb = action
    .split('-')
    .map((part) => part.split('_', 1)[0])
    .find((part) => Object.hasOwn(crudVerbs, part));
  const operation = verb ? crudVerbs[verb] : 'Unknown';
  const conflicts =
    operation === 'Read' &&
    (tool.annotations?.readOnlyHint === false || tool.annotations?.destructiveHint === true);
  return conflicts
    ? { name, description, operation: 'Unknown', inferred: false }
    : { name, description, operation, inferred: operation !== 'Unknown' };
}
