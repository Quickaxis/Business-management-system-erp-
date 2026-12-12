export interface SuperAdminActionResult {
  ok: boolean;
  error?: string;
  data?: unknown;
}

const NOT_AVAILABLE: SuperAdminActionResult = {
  ok: false,
  error: "Super Admin controls are available on the web console.",
};

export async function setWorkspacePlatformStatusAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function setUserPlatformAccountStatusAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function deletePlatformUserAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function grantPlatformAdminAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function revokePlatformAdminAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function enterPlatformSupportWorkspaceAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function exitPlatformSupportWorkspaceAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function manageWorkspaceMemberInSupportAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function removeWorkspaceMemberInSupportAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function listWorkspaceInvitationDeliveriesAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function resendWorkspaceInvitationInSupportAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function inviteWorkspaceMemberInSupportAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function createPlatformUserAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function updatePlatformUserProfileAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function assignWorkspaceMemberAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function removeWorkspaceMemberAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function sendUserPasswordResetAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function resendUserAccountInviteAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function createPlatformWorkspaceAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
export async function updatePlatformWorkspaceAction(): Promise<SuperAdminActionResult> {
  return NOT_AVAILABLE;
}
