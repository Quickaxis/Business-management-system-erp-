import { Suspense } from "react";
import {
  NotificationsCachedFallback,
  NotificationsCacheSync,
  NotificationsManager,
} from "@/components/notifications/notifications-manager";
import { requireAuthenticatedAppContext } from "@/lib/auth/session";
import { getNotificationsAndRemindersData } from "@/lib/data/business-queries";

async function NotificationsContent() {
  const { user, workspaces, scopedWorkspaceIds } =
    await requireAuthenticatedAppContext();

  const res = await getNotificationsAndRemindersData({
    scopedWorkspaceIds,
    workspaces,
    userId: user.id,
    syncDue: true,
  });

  return (
    <>
      <NotificationsCacheSync
        data={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
      <NotificationsManager
        initialData={res.data}
        schemaPending={res.schemaPending}
        errorMessage={res.errorMessage}
      />
    </>
  );
}

export default function NotificationsPage() {
  return (
    <Suspense fallback={<NotificationsCachedFallback />}>
      <NotificationsContent />
    </Suspense>
  );
}

