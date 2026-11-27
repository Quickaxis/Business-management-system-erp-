import { Suspense } from "react";
import type { Metadata } from "next";
import {
  ProjectsCachedFallback,
  ProjectsCacheSync,
  ProjectsManager,
} from "@/components/projects/projects-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getProjectsList } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Projects",
};

async function ProjectsContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const res = await getProjectsList(scopedWorkspaceIds, workspaces);

  return (
    <>
      <ProjectsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <ProjectsManager
        initialProjects={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function ProjectsPage() {
  return (
    <Suspense fallback={<ProjectsCachedFallback />}>
      <ProjectsContent />
    </Suspense>
  );
}
