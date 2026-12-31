/** A pull request that is ready for review has a commit that may not have been reviewed yet. */
export interface PullRequestEvent {
  type: 'pull_request.updated';
  githubInstallationId: number;
  githubRepositoryId: number;
  repositoryName: string;
  prNumber: number;
  headSha: string;
}
