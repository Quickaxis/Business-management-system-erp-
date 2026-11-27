export type WorkspaceTypeDb = "company" | "personal";
export type WorkspaceMemberRole = "owner" | "admin" | "member" | "viewer";
export type WorkspaceMemberStatus = "active" | "invited" | "suspended";

export interface ProfileRow {
  id: string;
  full_name: string;
  avatar_url: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceRow {
  id: string;
  name: string;
  type: WorkspaceTypeDb;
  business_type: string | null;
  owner_user_id: string;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceMemberRow {
  id: string;
  workspace_id: string;
  user_id: string;
  role: WorkspaceMemberRole;
  status: WorkspaceMemberStatus;
  created_at: string;
}

export interface WorkspaceSettingsRow {
  workspace_id: string;
  settings: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface AuditLogRow {
  id: string;
  workspace_id: string | null;
  actor_user_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

