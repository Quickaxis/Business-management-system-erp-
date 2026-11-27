import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { TasksManager } from "@/components/tasks/tasks-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import {
  getTasksList,
  getWorkspaceEntityOptions,
} from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Tasks",
};

async function TasksContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const [res, entityOptions] = await Promise.all([
    getTasksList(scopedWorkspaceIds, workspaces),
    getWorkspaceEntityOptions(scopedWorkspaceIds),
  ]);

  return (
    <TasksManager
      initialTasks={res.data}
      people={entityOptions.people}
      leads={entityOptions.leads}
      projects={entityOptions.projects}
      schemaPending={res.schemaPending}
    />
  );
}

export default function TasksPage() {
  return (
    <Suspense fallback={<DashboardLoadingState />}>
      <TasksContent />
    </Suspense>
  );
}
