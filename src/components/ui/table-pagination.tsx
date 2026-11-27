"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";

interface TablePaginationProps {
  page: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  onPageChange: (nextPage: number) => void;
  loading?: boolean;
  label?: string;
}

export function TablePagination({
  page,
  totalPages,
  totalItems,
  pageSize,
  onPageChange,
  loading = false,
  label = "items",
}: TablePaginationProps) {
  if (totalItems <= pageSize && totalPages <= 1) {
    return null;
  }

  const safeTotalPages = Math.max(1, totalPages);
  const safePage = Math.min(Math.max(1, page), safeTotalPages);
  const start = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const end = Math.min(totalItems, safePage * pageSize);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-[14px] border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs text-[var(--muted-foreground)]">
      <span className="tabular-nums">
        Showing <strong className="font-medium text-[var(--foreground)]">{start}–{end}</strong> of{" "}
        <strong className="font-medium text-[var(--foreground)]">{totalItems}</strong> {label}
      </span>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading || safePage <= 1}
          onClick={() => onPageChange(safePage - 1)}
          className="h-7 px-2 text-[11px]"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
          Prev
        </Button>
        <span className="px-2 text-[11px] font-medium text-[var(--foreground)] tabular-nums">
          {safePage} / {safeTotalPages}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={loading || safePage >= safeTotalPages}
          onClick={() => onPageChange(safePage + 1)}
          className="h-7 px-2 text-[11px]"
        >
          Next
          <ChevronRight className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}

