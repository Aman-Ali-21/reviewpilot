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
      /** Something was removed, but GitHub did not say what. */
      listIncomplete: boolean;
    };
