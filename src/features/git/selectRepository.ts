import type { GitStatus } from "../../generated/protocol";
import { call } from "../../shared/ipc/client";
import { useApp } from "../../shared/state/store";

export type RepositorySelection = { scope: string; status: GitStatus };

export async function selectGitRepository(scope: string, repository: string) {
  const { status } = await call(
    { type: "gitStatus", scope, repository },
    "gitStatus",
  );
  if (useApp.getState().project?.id === scope) {
    window.dispatchEvent(
      new CustomEvent<RepositorySelection>("git-repository-selected", {
        detail: { scope, status },
      }),
    );
  }
}
