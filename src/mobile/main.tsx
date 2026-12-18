import * as React from "react";
import { createRoot } from "react-dom/client";
import Image from "next/image";
import { AppShell } from "../components/layout/app-shell.tsx";
import { AuthShell } from "../components/auth/auth-shell.tsx";
import { OverviewDashboard } from "../components/dashboard/overview-dashboard.tsx";
import { MoneyManager } from "../components/money/money-manager.tsx";
import { TransactionDetailView } from "../components/money/transaction-detail-view.tsx";
import { LeadsManager } from "../components/leads/leads-manager.tsx";
import { LeadDetailView } from "../components/leads/lead-detail-view.tsx";
import { PeopleManager } from "../components/people/people-manager.tsx";
import { PersonDetailView } from "../components/people/person-detail-view.tsx";
import { TasksManager } from "../components/tasks/tasks-manager.tsx";
import { DocumentsManager } from "../components/documents/documents-manager.tsx";
import { ProjectsManager } from "../components/projects/projects-manager.tsx";
import { PropertiesManager } from "../components/properties/properties-manager.tsx";
import { PropertyDetailView } from "../components/properties/property-detail-view.tsx";
import { computePropertyLandFinanceSummary } from "../lib/properties/land-finance.ts";
import { BudgetsManager } from "../components/budgets/budgets-manager.tsx";
import { ApprovalsManager } from "../components/approvals/approvals-manager.tsx";
import { RecurringManager } from "../components/recurring/recurring-manager.tsx";
import { ReportsView } from "../components/reports/reports-view.tsx";
import { SettingsShell } from "../components/settings/settings-shell.tsx";
import { CompaniesManager } from "../components/companies/companies-manager.tsx";
import { AuditLogsManager } from "../components/activity/audit-logs-manager.tsx";
import { NotificationsManager } from "../components/notifications/notifications-manager.tsx";
import { RecycleBinManager } from "../components/recycle-bin/recycle-bin-manager.tsx";
import { PersonalOverview } from "../components/personal/personal-overview.tsx";
import { PendingInvitationsView } from "../components/invitations/pending-invitations-view.tsx";
import { Button } from "../components/ui/button.tsx";
import { Input } from "../components/ui/input.tsx";
import { WorkspaceProvider, useWorkspace } from "../context/workspace-context.tsx";
import type {
  AuthenticatedUser,
  TransactionRecord,
  Workspace,
} from "../types/workspace.ts";
import {
  fetchHydratedMobileData,
  loadCachedMobileData,
  type HydratedMobileData,
} from "./cloud-data.ts";
import {
  installMobileApiBridge,
  setMobileApiReportingSnapshot,
} from "./api-bridge.ts";

installMobileApiBridge();
import {
  getMobileOfflineStore,
  getMobileSupabase,
} from "./shims/actions/supabase-client.ts";
import {
  subscribeMobileRefresh,
  usePathname,
} from "./shims/next-navigation.ts";
import { drainOutbox } from "../lib/offline/sync-engine.ts";
import { createSupabaseSyncTransport } from "../lib/offline/supabase-transport.ts";

function buildWorkspaceFromRow(row: {
  id: string;
  name?: string | null;
  type?: string | null;
}): Workspace {
  const name = String(row.name ?? "Workspace");
  const isPersonal = row.type === "personal";
  const words = name.trim().split(/\s+/);
  const shortLabel =
    words.length >= 2
      ? `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase()
      : name.slice(0, 2).toUpperCase();
  return {
    id: String(row.id),
    name,
    shortLabel: shortLabel || "BF",
    kind: isPersonal ? "personal" : "company",
    industryOrSubtitle: isPersonal ? "Personal Workspace" : "Company Workspace",
    accentHex: isPersonal ? "#0f766e" : "#4f46e5",
    currency: "INR",
  };
}

const CONSOLIDATED_WORKSPACE: Workspace = {
  id: "all-companies",
  name: "All Companies",
  shortLabel: "ALL",
  kind: "consolidated",
  industryOrSubtitle: "Consolidated View",
  accentHex: "#4f46e5",
  currency: "INR",
};

function withConsolidatedWorkspace(list: Workspace[]): Workspace[] {
  const nonConsolidated = list.filter((w) => w.kind !== "consolidated");
  return [CONSOLIDATED_WORKSPACE, ...nonConsolidated];
}

class StartupErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-[var(--background)] p-5">
          <div className="w-full max-w-md space-y-4 rounded-2xl border border-[var(--danger-border)] bg-[var(--card)] p-5 shadow-sm">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-[var(--foreground)]">
                BizFlow failed to render
              </h2>
              <p className="text-xs text-[var(--muted-foreground)]">
                An unexpected error occurred while starting the app.
              </p>
            </div>
            <pre className="max-h-48 overflow-auto rounded-xl bg-[var(--surface-subtle)] p-3 text-[11px] text-[var(--danger-text)] whitespace-pre-wrap break-words">
              {this.state.error.message}
              {this.state.error.stack ? `\n\n${this.state.error.stack}` : ""}
            </pre>
            <div className="flex gap-2">
              <Button
                type="button"
                className="flex-1"
                onClick={() => {
                  this.setState({ error: null });
                  window.location.reload();
                }}
              >
                Retry
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={async () => {
                  try {
                    await getMobileSupabase().auth.signOut();
                  } catch {
                    // ignore
                  }
                  window.location.hash = "/";
                  window.location.reload();
                }}
              >
                Sign out
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function MobileSignInForm({
  onSignedIn,
}: {
  onSignedIn: (user: AuthenticatedUser) => void;
}) {
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) {
      setError("Enter both email and password.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const supabase = getMobileSupabase();
      const { data, error: authErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (authErr || !data.user) {
        setError(authErr?.message ?? "Sign in failed.");
        return;
      }
      const authUser: AuthenticatedUser = {
        id: data.user.id,
        email: data.user.email ?? email.trim(),
        fullName:
          (data.user.user_metadata?.full_name as string | undefined) ??
          data.user.email ??
          "BizFlow User",
        avatarUrl:
          (data.user.user_metadata?.avatar_url as string | undefined) ?? null,
        createdAt: data.user.created_at ?? new Date().toISOString(),
      };
      try {
        const store = getMobileOfflineStore();
        await store.init();
        await store.saveSession({
          userId: authUser.id,
          email: authUser.email,
          activeWorkspaceId: "all",
          workspaces: [],
          updatedAt: new Date().toISOString(),
        });
      } catch {
        // Non-fatal offline session save
      }
      onSignedIn(authUser);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error signing in.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <AuthShell
      title="Sign in to BizFlow"
      description="Access your workspaces, finances, CRM, tasks, and documents."
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-[var(--foreground)]">
            Email address
          </label>
          <Input
            type="email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            required
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium text-[var(--foreground)]">
            Password
          </label>
          <Input
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
            required
          />
        </div>
        {error && (
          <div className="rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3 py-2 text-xs text-[var(--danger-text)]">
            {error}
          </div>
        )}
        <Button type="submit" className="w-full" disabled={loading}>
          {loading ? "Signing in..." : "Sign in"}
        </Button>
      </form>
    </AuthShell>
  );
}

function MobileTransactionDetailLoader({
  txId,
  data,
  workspaces,
}: {
  txId: string;
  data: HydratedMobileData;
  workspaces: Workspace[];
}) {
  const existing = React.useMemo(
    () => data.transactions.find((t) => t.id === txId) ?? null,
    [data.transactions, txId],
  );
  const [fetchedTx, setFetchedTx] = React.useState<TransactionRecord | null>(
    null,
  );
  const [fetching, setFetching] = React.useState(!existing);

  React.useEffect(() => {
    if (existing) {
      return;
    }
    let cancelled = false;
    const supabase = getMobileSupabase();
    void supabase
      .from("transactions")
      .select(
        "id, workspace_id, direction, amount, currency, transaction_date, purpose, category, payment_method, reference_number, person_id, project_id, property_id, status, notes, created_at",
      )
      .eq("id", txId)
      .maybeSingle()
      .then(({ data: r }) => {
        if (cancelled) return;
        if (r) {
          const ws = workspaces.find((w) => w.id === String(r.workspace_id));
          setFetchedTx({
            id: String(r.id),
            workspaceId: String(r.workspace_id),
            workspaceName: ws?.name ?? "Workspace",
            workspaceKind: ws?.kind === "personal" ? "personal" : "company",
            direction: String(r.direction ?? "out") as TransactionRecord["direction"],
            amount: Number(r.amount ?? 0),
            currency: String(r.currency ?? "INR"),
            transactionDate: String(r.transaction_date ?? ""),
            purpose: String(r.purpose ?? ""),
            category: String(r.category ?? "General"),
            paymentMethod: String(
              r.payment_method ?? "upi",
            ) as TransactionRecord["paymentMethod"],
            referenceNumber: (r.reference_number as string | null) ?? null,
            personId: (r.person_id as string | null) ?? null,
            personName: null,
            projectId: (r.project_id as string | null) ?? null,
            projectName: null,
            propertyId: (r.property_id as string | null) ?? null,
            obligationId: null,
            status: (r.status === "completed"
              ? "recorded"
              : String(r.status ?? "recorded")) as TransactionRecord["status"],
            notes: (r.notes as string | null) ?? null,
            createdAt: String(r.created_at ?? ""),
          });
        }
        setFetching(false);
      });
    return () => {
      cancelled = true;
    };
  }, [existing, txId, workspaces]);

  const tx = existing ?? fetchedTx;
  const cachedTxDocs = React.useMemo(
    () => (tx ? data.documents.filter((d) => d.transactionId === tx.id) : []),
    [data.documents, tx],
  );
  const [fetchedTxDocs, setFetchedTxDocs] = React.useState<
    HydratedMobileData["documents"]
  >([]);

  React.useEffect(() => {
    if (!tx || cachedTxDocs.length > 0) return;
    let cancelled = false;
    const supabase = getMobileSupabase();
    void supabase
      .from("document_metadata")
      .select("id, workspace_id, title, file_name, file_size_bytes, mime_type, category, person_id, transaction_id, project_id, property_id, lead_id, created_at")
      .eq("transaction_id", tx.id)
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .then(({ data: rows }) => {
        if (cancelled || !rows || rows.length === 0) return;
        const ws = workspaces.find((w) => w.id === tx.workspaceId);
        setFetchedTxDocs(
          rows.map((r) => ({
            id: String(r.id),
            workspaceId: String(r.workspace_id ?? tx.workspaceId),
            workspaceName: ws?.name ?? tx.workspaceName,
            title: String(r.title ?? r.file_name ?? "Payment Proof"),
            fileName: String(r.file_name ?? "proof.jpg"),
            fileSizeBytes: Number(r.file_size_bytes ?? 0),
            mimeType: (r.mime_type as string | null) ?? "image/jpeg",
            category: String(r.category ?? "payment_proofs") as HydratedMobileData["documents"][number]["category"],
            storageKey: "",
            r2ObjectKey: "",
            personId: (r.person_id as string | null) ?? null,
            personName: null,
            transactionId: (r.transaction_id as string | null) ?? tx.id,
            projectId: (r.project_id as string | null) ?? null,
            projectName: null,
            propertyId: (r.property_id as string | null) ?? null,
            propertyName: null,
            leadId: (r.lead_id as string | null) ?? null,
            notes: null,
            folderId: null,
            folderPath: null,
            uploadedBy: "",
            createdAt: String(r.created_at ?? ""),
          })),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [tx, cachedTxDocs.length, workspaces]);

  const resolvedDocs = cachedTxDocs.length > 0 ? cachedTxDocs : fetchedTxDocs;

  if (!existing && fetching) {
    return (
      <div className="space-y-3 p-4">
        <div className="h-8 w-44 animate-pulse rounded-lg bg-[var(--surface-subtle)]" />
        <div className="h-44 animate-pulse rounded-2xl bg-[var(--surface-subtle)]" />
      </div>
    );
  }
  if (!tx) {
    return (
      <div className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm text-[var(--muted-foreground)]">
        Transaction #{txId.slice(0, 8)} was not found in your active workspaces.
      </div>
    );
  }

  return (
    <TransactionDetailView
      transaction={tx}
      auditLogs={data.auditLogs.filter((a) => a.entityId === tx.id)}
      documents={resolvedDocs}
      projects={data.projects.map((p) => ({
        id: p.id,
        workspaceId: p.workspaceId,
        name: p.name,
      }))}
    />
  );
}

function MobileRoutedWorkspace({
  user,
  workspaces,
}: {
  user: AuthenticatedUser;
  workspaces: Workspace[];
}) {
  const pathname = usePathname();
  const { scopedWorkspaceIds } = useWorkspace();
  const [data, setData] = React.useState<HydratedMobileData | null>(null);
  const hasHydratedDataRef = React.useRef(false);
  const [loading, setLoading] = React.useState(true);
  const [refreshNonce, setRefreshNonce] = React.useState(0);

  React.useEffect(() => {
    return subscribeMobileRefresh(() => setRefreshNonce((n) => n + 1));
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    const scopeKey = scopedWorkspaceIds.join(",") || "none";

    async function load() {
      if (!hasHydratedDataRef.current) {
        const cached = await loadCachedMobileData(user.id, scopeKey);
        if (!cancelled && cached && !hasHydratedDataRef.current) {
          setMobileApiReportingSnapshot({
            monthlyCashFlow: cached.dashboardSummary.monthlyCashFlow,
            moneyReporting: cached.moneyReporting,
            attentionCounts: cached.attentionCounts,
          });
          setData(cached);
          setLoading(false);
        }
      }

      if (typeof navigator !== "undefined" && !navigator.onLine) {
        if (!cancelled) setLoading(false);
        return;
      }

      const supabase = getMobileSupabase();
      try {
        const store = getMobileOfflineStore();
        await store.init();
        await drainOutbox({
          store,
          transport: createSupabaseSyncTransport(supabase),
          userId: user.id,
          isOnline: true,
        });
      } catch {
        // Non-fatal outbox drain
      }

      const fresh = await fetchHydratedMobileData(
        supabase,
        user.id,
        workspaces,
        scopedWorkspaceIds,
      );
      if (!cancelled) {
        hasHydratedDataRef.current = true;
        setMobileApiReportingSnapshot({
          monthlyCashFlow: fresh.dashboardSummary.monthlyCashFlow,
          moneyReporting: fresh.moneyReporting,
          attentionCounts: fresh.attentionCounts,
        });
        setData(fresh);
        setLoading(false);
      }
    }

    void load();
    return () => {
      cancelled = true;
    };
  }, [user.id, workspaces, scopedWorkspaceIds, refreshNonce]);

  const moduleErrors = data?.moduleErrors ?? {};
  const overviewError =
    moduleErrors.transactions ?? moduleErrors.obligations ?? undefined;
  const moneyError =
    moduleErrors.transactions ?? moduleErrors.obligations ?? undefined;

  function renderPage() {
    if (!data) {
      return (
        <div className="space-y-4 p-4">
          <div className="h-8 w-48 animate-pulse rounded-lg bg-[var(--surface-subtle)]" />
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="h-28 animate-pulse rounded-2xl bg-[var(--surface-subtle)]" />
            <div className="h-28 animate-pulse rounded-2xl bg-[var(--surface-subtle)]" />
            <div className="h-28 animate-pulse rounded-2xl bg-[var(--surface-subtle)]" />
            <div className="h-28 animate-pulse rounded-2xl bg-[var(--surface-subtle)]" />
          </div>
          <div className="h-64 animate-pulse rounded-2xl bg-[var(--surface-subtle)]" />
        </div>
      );
    }

    const cleanPath = pathname === "" ? "/" : pathname;

    if (cleanPath === "/" || cleanPath === "/dashboard") {
      return (
        <OverviewDashboard
          summary={data.dashboardSummary}
          schemaPending={false}
          errorMessage={overviewError}
        />
      );
    }
    if (cleanPath.startsWith("/money/")) {
      const txId = cleanPath.slice("/money/".length).split("/")[0];
      if (txId) {
        return (
          <MobileTransactionDetailLoader
            txId={txId}
            data={data}
            workspaces={workspaces}
          />
        );
      }
    }
    if (cleanPath.startsWith("/money")) {
      return (
        <MoneyManager
          transactions={data.transactions}
          totalTransactionsCount={data.transactions.length}
          obligations={data.obligations}
          people={data.people.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            fullName: p.fullName,
            mobile: p.mobile,
            associatedWorkspaceIds: [p.workspaceId],
          }))}
          projects={data.projects.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            name: p.name,
          }))}
          properties={data.properties.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            name: p.name,
            projectId: p.projectId,
          }))}
          summary={data.moneySummary}
          reporting={data.moneyReporting}
          schemaPending={false}
          errorMessage={moneyError}
        />
      );
    }
    if (cleanPath.startsWith("/leads/")) {
      const leadId = cleanPath.slice("/leads/".length).split("/")[0];
      const lead = data.leads.find((l) => l.id === leadId);
      if (lead) {
        return (
          <LeadDetailView
            lead={lead}
            activities={[]}
            projects={data.projects.map((p) => ({
              id: p.id,
              workspaceId: p.workspaceId,
              name: p.name,
            }))}
            leadDocuments={data.documents.filter((d) => d.leadId === lead.id)}
          />
        );
      }
    }
    if (cleanPath.startsWith("/leads") || cleanPath.startsWith("/crm")) {
      return (
        <LeadsManager
          initialLeads={data.leads}
          initialProjects={data.projects.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            name: p.name,
          }))}
          schemaPending={false}
          errorMessage={moduleErrors.leads}
        />
      );
    }
    if (cleanPath.startsWith("/people/")) {
      const personId = cleanPath.slice("/people/".length).split("/")[0];
      const person = data.people.find((p) => p.id === personId);
      if (person) {
        return (
          <PersonDetailView
            person={person}
            transactions={data.transactions.filter(
              (t) => t.personId === person.id,
            )}
            obligations={data.obligations.filter(
              (o) => o.personId === person.id,
            )}
            leads={data.leads.filter((l) => l.linkedPersonId === person.id)}
            upiAccounts={[]}
            notes={data.notes.filter((n) => n.personId === person.id)}
            documents={data.documents.filter((d) => d.personId === person.id)}
            workspaceBreakdown={[]}
          />
        );
      }
    }
    if (cleanPath.startsWith("/people")) {
      return (
        <PeopleManager
          initialPeople={data.people}
          schemaPending={false}
          errorMessage={moduleErrors.people}
        />
      );
    }
    if (cleanPath.startsWith("/tasks")) {
      return (
        <TasksManager
          initialTasks={data.tasks}
          people={data.people.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            fullName: p.fullName,
          }))}
          leads={data.leads.map((l) => ({
            id: l.id,
            workspaceId: l.workspaceId,
            leadName: l.leadName,
          }))}
          projects={data.projects.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            name: p.name,
          }))}
          schemaPending={false}
          errorMessage={moduleErrors.tasks}
        />
      );
    }
    if (cleanPath.startsWith("/documents")) {
      return (
        <>
          {moduleErrors.documents && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-xl border border-[var(--danger-border)] bg-[var(--danger-bg)] px-3.5 py-2.5 text-xs text-[var(--danger-text)]">
              <span>{moduleErrors.documents}</span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setRefreshNonce((n) => n + 1)}
              >
                Retry
              </Button>
            </div>
          )}
          <DocumentsManager
          documents={data.documents}
          notes={data.notes}
          people={data.people.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            fullName: p.fullName,
          }))}
          leads={data.leads.map((l) => ({
            id: l.id,
            workspaceId: l.workspaceId,
            leadName: l.leadName,
          }))}
          projects={data.projects.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            name: p.name,
          }))}
          transactions={data.transactions.map((t) => ({
            id: t.id,
            workspaceId: t.workspaceId,
            purpose: t.purpose,
            amount: t.amount,
            direction: t.direction,
            transactionDate: t.transactionDate,
          }))}
          schemaPending={false}
          errorMessage={moduleErrors.documents}
          r2Configured={true}
        />
        </>
      );
    }
    if (cleanPath.startsWith("/projects")) {
      return (
        <ProjectsManager
          initialProjects={data.projects}
          schemaPending={false}
          errorMessage={moduleErrors.projects}
        />
      );
    }
    if (cleanPath.startsWith("/properties/")) {
      const propId = cleanPath.slice("/properties/".length).split("/")[0];
      const prop = data.properties.find((p) => p.id === propId);
      if (prop) {
        const propTxs = data.transactions.filter(
          (t) => t.propertyId === prop.id,
        );
        return (
          <PropertyDetailView
            property={prop}
            transactions={propTxs}
            budgets={[]}
            documents={data.documents.filter((d) => d.propertyId === prop.id)}
            auditLogs={data.auditLogs.filter((a) => a.entityId === prop.id)}
            financeSummary={computePropertyLandFinanceSummary({
              transactions: propTxs,
              budgets: [],
            })}
          />
        );
      }
    }
    if (cleanPath.startsWith("/properties")) {
      return (
        <PropertiesManager
          initialProperties={data.properties}
          projects={data.projects.map((p) => ({
            id: p.id,
            workspaceId: p.workspaceId,
            name: p.name,
          }))}
          schemaPending={false}
          errorMessage={moduleErrors.properties}
        />
      );
    }
    if (cleanPath.startsWith("/budgets")) {
      return (
        <BudgetsManager
          initialData={data.budgetsData}
          schemaPending={false}
          errorMessage={moduleErrors.budgets}
        />
      );
    }
    if (cleanPath.startsWith("/approvals")) {
      return (
        <ApprovalsManager
          initialData={data.approvalsData}
          schemaPending={false}
        />
      );
    }
    if (cleanPath.startsWith("/recurring")) {
      return (
        <RecurringManager
          initialData={data.recurringData}
          schemaPending={false}
        />
      );
    }
    if (cleanPath.startsWith("/reports")) {
      return (
        <ReportsView
          data={data.reportsData}
          schemaPending={false}
          errorMessage={moneyError}
          activePreset="month"
          customFrom=""
          customTo=""
          selectedWorkspaceFilter="all"
        />
      );
    }
    if (cleanPath.startsWith("/settings")) {
      return <SettingsShell r2Configured={true} />;
    }
    if (cleanPath.startsWith("/companies")) {
      return <CompaniesManager />;
    }
    if (cleanPath.startsWith("/activity")) {
      return (
        <AuditLogsManager
          initialData={data.auditLogsData}
          schemaPending={false}
        />
      );
    }
    if (cleanPath.startsWith("/notifications")) {
      return (
        <NotificationsManager
          initialData={data.notificationsData}
          schemaPending={false}
        />
      );
    }
    if (cleanPath.startsWith("/recycle-bin")) {
      return (
        <RecycleBinManager
          initialData={data.recycleBinData}
          schemaPending={false}
        />
      );
    }
    if (cleanPath.startsWith("/personal")) {
      return (
        <PersonalOverview
          summary={data.dashboardSummary}
          schemaPending={false}
          errorMessage={overviewError}
        />
      );
    }
    if (cleanPath.startsWith("/invitations")) {
      return <PendingInvitationsView initialInvitations={[]} />;
    }

    return (
      <OverviewDashboard
        summary={data.dashboardSummary}
        schemaPending={false}
        errorMessage={overviewError}
      />
    );
  }

  return (
    <AppShell
      initialAttentionCounts={
        data?.attentionCounts ?? {
          pendingTasksCount: 0,
          attentionLeadsCount: 0,
        }
      }
    >
      {loading && !data ? null : renderPage()}
    </AppShell>
  );
}

export function BizFlowMobileApp() {
  const [user, setUser] = React.useState<AuthenticatedUser | null>(null);
  const [workspaces, setWorkspaces] = React.useState<Workspace[]>([]);
  const [booting, setBooting] = React.useState(true);
  const ensuredWorkspaces = React.useMemo(
    () => withConsolidatedWorkspace(workspaces),
    [workspaces],
  );

  const hydrateUserAndWorkspaces = React.useCallback(
    async (authUser: AuthenticatedUser) => {
      const supabase = getMobileSupabase();
      const { data: wsRows } = await supabase
        .from("workspace_members")
        .select("workspace_id, role, workspaces(id, name, type)")
        .eq("user_id", authUser.id)
        .eq("status", "active");

      const mapped: Workspace[] = [];
      for (const row of wsRows ?? []) {
        const w = row.workspaces as {
          id?: string;
          name?: string;
          type?: string;
        } | null;
        if (w?.id) {
          mapped.push(
            buildWorkspaceFromRow({
              id: w.id,
              name: w.name,
              type: w.type,
            }),
          );
        }
      }

      if (mapped.length > 0) {
        setWorkspaces(mapped);
        try {
          const store = getMobileOfflineStore();
          await store.init();
          await store.saveSession({
            userId: authUser.id,
            email: authUser.email,
            activeWorkspaceId: "all",
            workspaces: mapped.map((w) => ({
              id: w.id,
              name: w.name,
              kind: w.kind,
              role: "owner",
              accentHex: w.accentHex,
            })),
            updatedAt: new Date().toISOString(),
          });
        } catch {
          // Non-fatal session persistence
        }
      }
      setUser(authUser);
    },
    [],
  );

  React.useEffect(() => {
    let cancelled = false;
    async function boot() {
      try {
        const supabase = getMobileSupabase();
        const {
          data: { session },
        } = await supabase.auth.getSession();

        if (session?.user) {
          const authUser: AuthenticatedUser = {
            id: session.user.id,
            email: session.user.email ?? "",
            fullName:
              (session.user.user_metadata?.full_name as string | undefined) ??
              session.user.email ??
              "BizFlow User",
            avatarUrl:
              (session.user.user_metadata?.avatar_url as string | undefined) ??
              null,
            createdAt: session.user.created_at ?? new Date().toISOString(),
          };
          if (!cancelled) await hydrateUserAndWorkspaces(authUser);
          return;
        }

        const store = getMobileOfflineStore();
        await store.init();
        const saved = await store.getLastSession();
        if (saved && !cancelled) {
          setUser({
            id: saved.userId,
            email: saved.email,
            fullName: saved.email || "BizFlow User",
            avatarUrl: null,
            createdAt: saved.updatedAt,
          });
          setWorkspaces(
            withConsolidatedWorkspace(
              saved.workspaces.map((w) =>
                buildWorkspaceFromRow({
                  id: w.id,
                  name: w.name,
                  type: w.kind === "personal" ? "personal" : "business",
                }),
              ),
            ),
          );
        }
      } catch {
        // Non-fatal SQLite / session boot error on web or fresh install
      } finally {
        if (!cancelled) setBooting(false);
      }
    }
    void boot();
    return () => {
      cancelled = true;
    };
  }, [hydrateUserAndWorkspaces]);

  if (booting) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--background)]">
        <div className="flex flex-col items-center gap-3">
          <Image
            src="/brand/bizflow-icon.png"
            alt="BizFlow"
            width={48}
            height={48}
            className="h-12 w-12 rounded-2xl object-contain"
          />
          <p className="text-xs font-medium text-[var(--muted-foreground)]">
            Loading BizFlow...
          </p>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <MobileSignInForm
        onSignedIn={(u) => {
          void hydrateUserAndWorkspaces(u);
        }}
      />
    );
  }

  return (
    <WorkspaceProvider
      initialUser={user}
      initialWorkspaces={ensuredWorkspaces}
      initialActiveWorkspaceId="all-companies"
      r2Configured={true}
    >
      <MobileRoutedWorkspace user={user} workspaces={ensuredWorkspaces} />
    </WorkspaceProvider>
  );
}

const rootEl = document.getElementById("root");
if (typeof window !== "undefined") {
  window.addEventListener("error", (ev) => {
    if (rootEl && rootEl.innerHTML.trim() === "") {
      rootEl.innerHTML = `<div style="padding:24px;font-family:sans-serif;color:#111827;"><h2>BizFlow Startup Error</h2><pre style="white-space:pre-wrap;font-size:12px;color:#b91c1c;">${String(ev.error?.message || ev.message || "Unknown error")}</pre><button onclick="window.location.reload()" style="margin-top:12px;padding:8px 14px;border-radius:8px;border:1px solid #d1d5db;background:#fff;">Retry</button></div>`;
    }
  });
}
if (rootEl) {
  createRoot(rootEl).render(
    <StartupErrorBoundary>
      <BizFlowMobileApp />
    </StartupErrorBoundary>,
  );
}
