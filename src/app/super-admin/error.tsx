"use client";

import * as React from "react";
import Link from "next/link";
import { RotateCcw, ShieldAlert } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";

export default function SuperAdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  React.useEffect(() => {
    console.error("Super Admin route error:", error);
  }, [error]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center p-4">
      <Card className="w-full max-w-md border-slate-800 bg-[#141923] text-slate-100">
        <CardHeader className="border-b border-slate-800">
          <div className="flex items-center gap-2.5 text-amber-400">
            <ShieldAlert className="h-5 w-5 shrink-0" />
            <CardTitle className="text-base text-slate-100">
              Platform Control Temporarily Unavailable
            </CardTitle>
          </div>
          <CardDescription className="text-slate-400">
            An unexpected error occurred while loading Platform Super Admin data. No tenant or platform configuration was altered.
          </CardDescription>
        </CardHeader>
        <CardContent className="pt-4 flex flex-wrap items-center gap-2.5">
          <Button
            type="button"
            size="sm"
            onClick={reset}
            className="bg-amber-400 text-slate-950 hover:bg-amber-300"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Retry
          </Button>
          <Link
            href="/super-admin"
            className={buttonVariants({
              variant: "outline",
              size: "sm",
              className: "border-slate-700 bg-slate-800 text-slate-200 hover:bg-slate-700",
            })}
          >
            Return to Overview
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
