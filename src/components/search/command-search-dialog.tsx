"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Building2,
  FolderKanban,
  Loader2,
  Search,
  Target,
  User,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { useWorkspace } from "@/context/workspace-context";
import { formatCurrency } from "@/lib/format";
import {
  DESKTOP_BOTTOM_NAV,
  DESKTOP_PRIMARY_NAV,
  MOBILE_MORE_NAV,
} from "@/lib/navigation";
import { cn } from "@/lib/utils";

interface LiveSearchResults {
  people: {
    id: string;
    fullName: string;
    mobile: string | null;
    workspaceId: string;
    role: string;
  }[];
  transactions: {
    id: string;
    purpose: string;
    amount: number;
    direction: "in" | "out";
    status: string;
    workspaceId: string;
    transactionDate: string;
  }[];
  leads: {
    id: string;
    leadName: string;
    mobile: string | null;
    stage: string;
    workspaceId: string;
  }[];
  projects: {
    id: string;
    name: string;
    location: string | null;
    status: string;
    workspaceId: string;
  }[];
}

const EMPTY_RESULTS: LiveSearchResults = {
  people: [],
  transactions: [],
  leads: [],
  projects: [],
};

export function CommandSearchDialog() {
  const router = useRouter();
  const {
    workspaces,
    activeWorkspace,
    scopedWorkspaceIds,
    setActiveWorkspaceId,
    isSearchOpen,
    setIsSearchOpen,
  } = useWorkspace();

  const [query, setQuery] = React.useState("");
  const [searching, setSearching] = React.useState(false);
  const [liveResults, setLiveResults] =
    React.useState<LiveSearchResults>(EMPTY_RESULTS);

  const normalized = query.trim().toLowerCase();

  const wsNameMap = React.useMemo(() => {
    const m = new Map<string, string>();
    for (const w of workspaces) {
      if (w.kind !== "consolidated") m.set(w.id, w.name);
    }
    return m;
  }, [workspaces]);

  React.useEffect(() => {
    if (
      !isSearchOpen ||
      query.trim().length < 2 ||
      scopedWorkspaceIds.length === 0
    ) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      if (!cancelled) setSearching(true);
      fetch(
        `/api/search?q=${encodeURIComponent(
          query.trim(),
        )}&workspaceIds=${encodeURIComponent(scopedWorkspaceIds.join(","))}`,
      )
        .then((r) => (r.ok ? r.json() : EMPTY_RESULTS))
        .then((data: LiveSearchResults) => {
          if (!cancelled) {
            setLiveResults({
              people: data.people ?? [],
              transactions: data.transactions ?? [],
              leads: data.leads ?? [],
              projects: data.projects ?? [],
            });
            setSearching(false);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setLiveResults(EMPTY_RESULTS);
            setSearching(false);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isSearchOpen, query, scopedWorkspaceIds]);

  const effectiveLiveResults =
    query.trim().length >= 2 ? liveResults : EMPTY_RESULTS;

  const matchedWorkspaces = React.useMemo(
    () =>
      workspaces
        .filter(
          (w) =>
            w.kind !== "consolidated" &&
            (!normalized ||
              w.name.toLowerCase().includes(normalized) ||
              (w.businessType ?? "").toLowerCase().includes(normalized)),
        )
        .slice(0, 5),
    [workspaces, normalized],
  );

  const matchedModules = React.useMemo(() => {
    const unique = new Map<string, (typeof DESKTOP_PRIMARY_NAV)[number]>();
    for (const item of [
      ...DESKTOP_PRIMARY_NAV,
      ...DESKTOP_BOTTOM_NAV,
      ...MOBILE_MORE_NAV,
    ]) {
      if (!unique.has(item.href)) {
        unique.set(item.href, item);
      }
    }
    return Array.from(unique.values())
      .filter((item) => item.label.toLowerCase().includes(normalized))
      .slice(0, 8);
  }, [normalized]);

  function navigateTo(href: string) {
    setQuery("");
    setLiveResults(EMPTY_RESULTS);
    setIsSearchOpen(false);
    router.push(href);
  }

  const hasLiveHits =
    effectiveLiveResults.people.length > 0 ||
    effectiveLiveResults.transactions.length > 0 ||
    effectiveLiveResults.leads.length > 0 ||
    effectiveLiveResults.projects.length > 0;

  return (
    <Dialog
      open={isSearchOpen}
      onOpenChange={(open) => {
        if (!open) {
          setQuery("");
          setLiveResults(EMPTY_RESULTS);
        }
        setIsSearchOpen(open);
      }}
    >
      <DialogContent className="max-w-xl overflow-hidden" hideClose>
        <DialogTitle className="sr-only">Global Search</DialogTitle>
        <DialogDescription className="sr-only">
          Search people, transactions, leads, projects, workspaces, and modules.
        </DialogDescription>

        {/* Search Input Header */}
        <div className="flex items-center gap-2.5 border-b border-[var(--border)] px-4 py-3">
          {searching ? (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--muted-foreground)]" />
          ) : (
            <Search className="h-4 w-4 shrink-0 text-[var(--muted-foreground)]" />
          )}
          <input
            type="text"
            value={query}
            onChange={(e) => {
              const next = e.target.value;
              setQuery(next);
              if (next.trim().length < 2) {
                setLiveResults(EMPTY_RESULTS);
                setSearching(false);
              }
            }}
            placeholder={`Search people, payments, leads in ${activeWorkspace.name}...`}
            autoFocus
            className="w-full bg-transparent text-sm text-[var(--foreground)] placeholder:text-[#8E8677] focus:outline-none"
          />
          <Badge variant="outline" className="shrink-0">
            Esc
          </Badge>
        </div>

        {/* Results */}
        <div className="max-h-[420px] overflow-y-auto p-3 space-y-4">
          {/* Live People */}
          {effectiveLiveResults.people.length > 0 && (
            <div>
              <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                People
              </div>
              <div className="space-y-0.5">
                {effectiveLiveResults.people.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => navigateTo(`/people/${p.id}`)}
                    className="flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-left text-sm text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Users className="h-4 w-4 shrink-0 text-[#6E2E4E]" />
                      <span className="truncate font-medium">{p.fullName}</span>
                      {p.mobile && (
                        <span className="text-xs text-[var(--muted-foreground)] tabular-nums">
                          {p.mobile}
                        </span>
                      )}
                    </span>
                    <Badge variant="pink">
                      {wsNameMap.get(p.workspaceId) ?? "Workspace"}
                    </Badge>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Transactions */}
          {effectiveLiveResults.transactions.length > 0 && (
            <div>
              <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                Transactions
              </div>
              <div className="space-y-0.5">
                {effectiveLiveResults.transactions.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => navigateTo(`/money/${t.id}`)}
                    className="flex w-full items-center justify-between gap-2 rounded-[10px] px-2.5 py-2 text-left text-sm text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      {t.direction === "in" ? (
                        <ArrowDownLeft className="h-4 w-4 shrink-0 text-[var(--money-in-accent)]" />
                      ) : (
                        <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--money-out-accent)]" />
                      )}
                      <span className="truncate font-medium">{t.purpose}</span>
                    </span>
                    <span
                      className={cn(
                        "shrink-0 text-xs font-semibold tabular-nums",
                        t.direction === "in"
                          ? "text-[var(--money-in-text)]"
                          : "text-[var(--money-out-text)]",
                      )}
                    >
                      {t.direction === "in" ? "+" : "-"}
                      {formatCurrency(t.amount)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Leads */}
          {effectiveLiveResults.leads.length > 0 && (
            <div>
              <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                Leads & Follow-ups
              </div>
              <div className="space-y-0.5">
                {effectiveLiveResults.leads.map((l) => (
                  <button
                    key={l.id}
                    type="button"
                    onClick={() => navigateTo(`/leads/${l.id}`)}
                    className="flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-left text-sm text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <Target className="h-4 w-4 shrink-0 text-[#6E2E4E]" />
                      <span className="truncate font-medium">{l.leadName}</span>
                    </span>
                    <Badge variant="pink">{l.stage.replace("_", " ")}</Badge>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Live Projects */}
          {effectiveLiveResults.projects.length > 0 && (
            <div>
              <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                Projects
              </div>
              <div className="space-y-0.5">
                {effectiveLiveResults.projects.map((pr) => (
                  <button
                    key={pr.id}
                    type="button"
                    onClick={() => navigateTo("/projects")}
                    className="flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-left text-sm text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <FolderKanban className="h-4 w-4 shrink-0 text-[var(--net-accent)]" />
                      <span className="truncate font-medium">{pr.name}</span>
                    </span>
                    <Badge variant="info">{pr.status.replace("_", " ")}</Badge>
                  </button>
                ))}
              </div>
            </div>
          )}

          {matchedWorkspaces.length > 0 && (
            <div>
              <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                Switch Workspace
              </div>
              <div className="space-y-0.5">
                {matchedWorkspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    onClick={() => {
                      setActiveWorkspaceId(ws.id);
                      setQuery("");
                      setIsSearchOpen(false);
                    }}
                    className="flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-left text-sm text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                  >
                    <span className="flex items-center gap-2.5">
                      {ws.kind === "personal" ? (
                        <User className="h-4 w-4 text-[var(--net-accent)]" />
                      ) : (
                        <Building2 className="h-4 w-4 text-[#79591C]" />
                      )}
                      <span className="font-medium">{ws.name}</span>
                    </span>
                    <Badge
                      variant={ws.kind === "personal" ? "info" : "yellow"}
                    >
                      {ws.kind === "personal" ? "Personal" : "Switch"}
                    </Badge>
                  </button>
                ))}
              </div>
            </div>
          )}

          {matchedModules.length > 0 && (
            <div>
              <div className="px-2 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--muted-foreground)]">
                Pages
              </div>
              <div className="space-y-0.5">
                {matchedModules.map((mod) => {
                  const Icon = mod.icon;
                  return (
                    <button
                      key={mod.id}
                      type="button"
                      onClick={() => navigateTo(mod.href)}
                      className="flex w-full items-center justify-between rounded-[10px] px-2.5 py-2 text-left text-sm text-[var(--foreground)] transition-colors hover:bg-[var(--surface-subtle)] cursor-pointer"
                    >
                      <span className="flex items-center gap-2.5">
                        <Icon className="h-4 w-4 text-[var(--muted-foreground)]" />
                        <span className="font-medium">{mod.label}</span>
                      </span>
                      <ArrowRight className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {!hasLiveHits &&
            matchedModules.length === 0 &&
            matchedWorkspaces.length === 0 &&
            !searching && (
              <div className="py-8 text-center text-xs text-[var(--muted-foreground)]">
                No matching people, transactions, leads, or workspaces for &ldquo;
                {query}&rdquo;.
              </div>
            )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--border)] bg-[var(--surface-subtle)] px-4 py-2 text-[11px] text-[var(--muted-foreground)]">
          <span>Scoped to: {activeWorkspace.name}</span>
          <span>Ctrl / Cmd + K</span>
        </div>
      </DialogContent>
    </Dialog>
  );
}
