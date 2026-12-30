export interface RepositoryRef {
  githubRepositoryId: number;
  fullName: string;
}

/** A change to where ReviewPilot is installed, independent of GitHub's own format. */
export type InstallationEvent =
  | {
      type: 'installation.created';
      githubInstallationId: number;
      account: string;
      repositories: RepositoryRef[];
      /** GitHub did not give the full picture, so the list must be fetched from its API. */
      listIncomplete: boolean;
    }
  | {
      type: 'installation.deleted' | 'installation.suspended' | 'installation.unsuspended';
      githubInstallationId: number;
    }
  | {
      type: 'repositories.changed';
      githubInstallationId: number;
      added: RepositoryRef[];
      removedIds: number[];
      /** As above: something was removed, but GitHub did not say what. */
      listIncomplete: boolean;
    };
