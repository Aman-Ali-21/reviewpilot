import { pino } from 'pino';
import { expect, it, vi } from 'vitest';
import { syncRepositories } from './maintenance.ts';

it('continues with the next installation when one fails, and changes nothing for it', async () => {
  const broken = { githubInstallationId: 1, revision: 0 };
  const working = { githubInstallationId: 2, revision: 3 };
  const list = [{ githubRepositoryId: 9, fullName: 'octo-org/web' }];
  const database = {
    listInstallationsToSync: vi.fn(() => Promise.resolve([broken, working])),
    replaceRepositories: vi.fn(() => Promise.resolve(true)),
  };
  const github = {
    listRepositories: (id: number) =>
      id === 1 ? Promise.reject(new Error('page 2 failed')) : Promise.resolve(list),
  };
  await syncRepositories(database, github, pino({ level: 'silent' }));
  expect(database.replaceRepositories).toHaveBeenCalledExactlyOnceWith(working, list);
});
