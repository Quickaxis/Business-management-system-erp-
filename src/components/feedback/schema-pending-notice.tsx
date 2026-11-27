import { Database } from "lucide-react";

export function SchemaPendingNotice({ moduleName }: { moduleName: string }) {
  return (
    <div className="flex items-start gap-3 rounded-[14px] border border-[var(--pending-border)] bg-[var(--pending-bg)] px-4 py-3 text-xs text-[var(--pending-text)]">
      <Database className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pending-accent)]" />
      <div className="space-y-0.5">
        <div className="font-semibold text-[var(--foreground)]">
          {moduleName} database connection is unavailable
        </div>
        <p className="leading-relaxed">
          We could not load live records for this section right now. Refresh the
          page or check your database status if the problem persists.
        </p>
      </div>
    </div>
  );
}
