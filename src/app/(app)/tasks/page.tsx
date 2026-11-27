import { Suspense } from "react";
import type { Metadata } from "next";
import {
  TasksCachedFallback,
  TasksCacheSync,
  TasksManager,
} from "@/components/tasks/tasks-manager";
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
    <>
      <TasksCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <TasksManager
        initialTasks={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function TasksPage() {
  return (
    <Suspense fallback={<TasksCachedFallback />}>
      <TasksContent />
    </Suspense>
  );
}
