import * as React from "react";
import { AlertCircle, ShieldCheck } from "lucide-react";
import Image from "next/image";
import { Card, CardContent } from "@/components/ui/card";

export function AuthShell({
  title,
  description,
  missingEnvVars,
  children,
  footer,
}: {
  title: string;
  description: string;
  missingEnvVars?: string[];
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center bg-[var(--background)] px-4 py-12">
      <div className="w-full max-w-[396px] space-y-6">
        {/* Brand Header */}
        <div className="flex flex-col items-center text-center">
          <div className="relative h-14 w-14 overflow-hidden rounded-[18px] shadow-[0_8px_26px_rgba(81,69,255,0.22)]">
            <Image src="/icons/icon.svg" alt="BizFlow" fill sizes="56px" className="object-cover" priority />
          </div>
          <div className="mt-3 text-lg font-bold tracking-tight"><span className="text-[var(--foreground)]">Biz</span><span className="bg-[linear-gradient(100deg,#5145ff,#a855f7)] bg-clip-text text-transparent">Flow</span></div>
          <h1 className="mt-5 text-[22px] font-semibold leading-tight tracking-[-0.02em] text-[var(--foreground)]">
            {title}
          </h1>
          <p className="mt-1.5 text-[13px] leading-relaxed text-[var(--muted-foreground)]">
            {description}
          </p>
        </div>

        {/* Explicit Missing Environment Variable Notice */}
        {missingEnvVars && missingEnvVars.length > 0 && (
          <div className="rounded-2xl border border-[var(--pending-border)] bg-[var(--pending-bg)] p-3.5 text-xs text-[var(--pending-text)]">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-[var(--pending-text)]" />
              <div className="space-y-1">
                <div className="font-semibold">
                  Authentication configuration required
                </div>
                <p className="leading-relaxed">
                  Set the missing environment variables in{" "}
                  <code className="rounded bg-[var(--surface)] px-1 py-0.5 font-mono text-[11px] text-[var(--foreground)]">
                    .env.local
                  </code>{" "}
                  to enable sign in:
                </p>
                <ul className="list-disc pl-4 font-mono text-[11px]">
                  {missingEnvVars.map((envName) => (
                    <li key={envName}>{envName}</li>
                  ))}
                </ul>
              </div>
            </div>
          </div>
        )}

        {/* Auth Form Card */}
        <Card className="border-[var(--border-strong)] shadow-[0_12px_32px_-12px_rgba(37,35,31,0.12)]">
          <CardContent className="p-6 sm:p-7">{children}</CardContent>
        </Card>

        {footer && (
          <div className="text-center text-xs text-[var(--muted-foreground)]">{footer}</div>
        )}

        <div className="flex items-center justify-center gap-1.5 text-[11px] text-[var(--muted-foreground)]">
          <ShieldCheck className="h-3.5 w-3.5" />
          <span>Private workspace · Access by invitation only</span>
        </div>
      </div>
    </div>
  );
}

