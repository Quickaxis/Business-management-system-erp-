import { connection } from "next/server";
import { PendingInvitationsView } from "@/components/invitations/pending-invitations-view";
import { listMyPendingInvitations } from "@/lib/actions/invitation-actions";

export default async function PendingInvitationsPage() {
  await connection();
  const { invitations, errorMessage } = await listMyPendingInvitations();

  return (
    <PendingInvitationsView
      initialInvitations={invitations}
      initialError={errorMessage}
    />
  );
}
