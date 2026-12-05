import type { Pool } from 'pg';
import { botToolAccessSchema, type BotToolAccess } from '../shared/bots.ts';
import { assertBotReady } from './bot-configuration.ts';

export class BotToolAccessError extends Error {
  readonly statusCode = 403;
  readonly notRun = true;
}

export function botToolAllowed(
  policy: BotToolAccess,
  connectionId: string,
  pathId?: string,
  tool?: string,
) {
  return (
    policy.mode === 'all' ||
    policy.grants.some(
      (grant) =>
        grant.connectionId === connectionId &&
        grant.pathId === pathId &&
        (grant.tools === undefined ||
          (tool === undefined ? grant.tools.length > 0 : grant.tools.includes(tool))),
    )
  );
}

export function createBotToolAccess(pool: Pool, ownerId: string) {
  async function policy(turnId?: string): Promise<BotToolAccess> {
    if (!turnId) return { mode: 'all' };
    await assertBotReady(pool, ownerId, turnId);
    const { rows } = await pool.query<{ bot_id: string | null; tool_access: unknown }>(
      `SELECT t.bot_id,b.tool_access FROM turns t LEFT JOIN bots b
         ON b.id=t.bot_id AND b.owner_id=t.owner_id AND b.archived_at IS NULL
       WHERE t.id=$1 AND t.owner_id=$2`,
      [turnId, ownerId],
    );
    const row = rows[0];
    if (!row || (row.bot_id && !row.tool_access))
      throw new BotToolAccessError('Tool access is unavailable for this turn or bot.');
    return row.bot_id ? botToolAccessSchema.parse(row.tool_access) : { mode: 'all' };
  }

  async function assert(
    turnId: string | undefined,
    connectionId: string,
    pathId?: string,
    tool?: string,
  ) {
    const current = await policy(turnId);
    if (
      !botToolAllowed(current, connectionId, pathId, tool) ||
      (tool === undefined &&
        current.mode === 'selected' &&
        !current.grants.some(
          (grant) =>
            grant.connectionId === connectionId &&
            grant.pathId === pathId &&
            grant.tools === undefined,
        ))
    )
      throw new BotToolAccessError(
        'This bot cannot use this connection, access path or tool. Change Tool access in its settings.',
      );
  }

  return { policy, assert };
}
