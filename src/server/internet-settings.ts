import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { z } from 'zod';

export async function exaSearchEnabled(pool: Pool, ownerId: string) {
  const { rows } = await pool.query<{ exa_search_enabled: boolean }>(
    'SELECT exa_search_enabled FROM preferences WHERE owner_id=$1',
    [ownerId],
  );
  return rows[0]?.exa_search_enabled ?? true;
}

export function registerInternetSettings(app: FastifyInstance, pool: Pool, ownerId: string) {
  app.get('/api/settings/internet', async () => ({
    exaEnabled: await exaSearchEnabled(pool, ownerId),
  }));
  app.patch('/api/settings/internet', async (request) => {
    const { exaEnabled } = z.object({ exaEnabled: z.boolean() }).strict().parse(request.body);
    await pool.query(
      `INSERT INTO preferences(owner_id,exa_search_enabled) VALUES($1,$2)
       ON CONFLICT(owner_id) DO UPDATE SET exa_search_enabled=excluded.exa_search_enabled`,
      [ownerId, exaEnabled],
    );
    return { exaEnabled };
  });
}
