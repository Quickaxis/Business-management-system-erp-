import { Suspense } from "react";
import type { Metadata } from "next";
import { DashboardLoadingState } from "@/components/feedback/status-states";
import { TasksManager } from "@/components/tasks/tasks-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getTasksList } from "@/lib/data/business-queries";

export const metadata: Metadata = {
  title: "Tasks",
};

async function TasksContent() {
  const { workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();
  const res = await getTasksList(scopedWorkspaceIds, workspaces);

  return (
    <TasksManager
      initialTasks={res.data}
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
