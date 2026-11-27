import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { ProjectsManager } from "@/components/projects/projects-manager";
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
    <ProjectsManager
      initialProjects={res.data}
      schemaPending={res.schemaPending}
    />
  );
}

export default function ProjectsPage() {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <ProjectsContent />
    </Suspense>
  );
}
