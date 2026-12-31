import type { Database } from '@reviewpilot/db';
import type { GitHubClient } from '@reviewpilot/github';
import { describeError } from '@reviewpilot/runtime';
import type { Logger } from 'pino';

const INSTALLATIONS_PER_ROUND = 10;
const KEEP_DELIVERIES_DAYS = 30;

/** Corrects repository lists that webhooks could not describe fully. */
export async function syncRepositories(
  database: Pick<Database, 'listInstallationsToSync' | 'replaceRepositories'>,
  github: Pick<GitHubClient, 'listRepositories'>,
  log: Logger,
): Promise<void> {
  for (const installation of await database.listInstallationsToSync(INSTALLATIONS_PER_ROUND)) {
    const { githubInstallationId } = installation;
    try {
      const list = await github.listRepositories(githubInstallationId);
      // If this returns false, the installation is still marked and gets another turn.
      const saved = await database.replaceRepositories(installation, list);
      log.info({ githubInstallationId, repositories: list.length, saved }, 'repositories synced');
    } catch (error) {
      log.warn({ githubInstallationId, error: describeError(error) }, 'repositories not synced');
    }
  }
}

export async function deleteOldData(
  database: Pick<Database, 'deleteOldDeliveries'>,
  log: Logger,
): Promise<void> {
  const deliveries = await database.deleteOldDeliveries(KEEP_DELIVERIES_DAYS);
  if (deliveries > 0) log.info({ deliveries }, 'old delivery records deleted');
}
