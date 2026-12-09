"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  ArrowDownLeft,
  ArrowLeft,
  ArrowUpRight,
  Building2,
  Calendar,
  FileText,
  FolderKanban,
  History,
  Loader2,
  MapPin,
  Plus,
  Ruler,
  UploadCloud,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useWorkspace } from "@/context/workspace-context";
import {
  recordTransactionAction,
  upsertPropertyBudgetAction,
} from "@/lib/actions/business-actions";
import { formatCurrency, formatDate } from "@/lib/format";
import type { PropertyLandFinanceSummary } from "@/lib/properties/land-finance";
import { uploadDocumentToR2Client } from "@/lib/r2/upload-proof-client";
import { SELECT_CONTROL_CLASS } from "@/lib/theme/palette";
import { cn } from "@/lib/utils";
import {
  PAYMENT_METHODS,
  PROPERTY_EXPENSE_CATEGORIES,
  PROPERTY_INCOME_CATEGORIES,
} from "@/lib/validation/business-constants";
import type {
  AuditLogItem,
  DocumentCategory,
  DocumentMetadataRecord,
  PaymentMethod,
  PaymentStatus,
  PropertyBudgetRecord,
  PropertyRecord,
  TransactionRecord,
} from "@/types/workspace";

export function PropertyDetailView({
  property,
  transactions,
  documents,
  auditLogs,
  financeSummary,
}: {
  property: PropertyRecord;
  transactions: TransactionRecord[];
  budgets: PropertyBudgetRecord[];
  documents: DocumentMetadataRecord[];
  auditLogs: AuditLogItem[];
  financeSummary: PropertyLandFinanceSummary;
}) {
  const router = useRouter();
  const { r2Configured } = useWorkspace();
  const [txModalOpen, setTxModalOpen] = React.useState(false);
  const [txDirection, setTxDirection] = React.useState<"in" | "out">("out");
  const [txAmount, setTxAmount] = React.useState("");
  const [txPurpose, setTxPurpose] = React.useState("");
  const [txCategory, setTxCategory] = React.useState<string>(
    PROPERTY_EXPENSE_CATEGORIES[0],
  );
  const [txMethod, setTxMethod] = React.useState<PaymentMethod>("bank_transfer");
  const [txStatus, setTxStatus] = React.useState<PaymentStatus>("recorded");
  const [txDate, setTxDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [txNotes, setTxNotes] = React.useState("");
  const [txProofFile, setTxProofFile] = React.useState<File | null>(null);
  const [txSaving, setTxSaving] = React.useState(false);
  const [txErr, setTxErr] = React.useState<string | null>(null);

  const [budgetOpen, setBudgetOpen] = React.useState(false);
  const [budgetCategory, setBudgetCategory] = React.useState<string>(
    PROPERTY_EXPENSE_CATEGORIES[0],
  );
  const [budgetAmount, setBudgetAmount] = React.useState("");
  const [budgetSaving, setBudgetSaving] = React.useState(false);
  const [budgetErr, setBudgetErr] = React.useState<string | null>(null);

  const [docOpen, setDocOpen] = React.useState(false);
  const [docTitle, setDocTitle] = React.useState("");
  const [docCategory, setDocCategory] =
    React.useState<DocumentCategory>("property_documents");
  const [docFile, setDocFile] = React.useState<File | null>(null);
  const [docUploading, setDocUploading] = React.useState(false);
  const [docErr, setDocErr] = React.useState<string | null>(null);

  function openTxModal(dir: "in" | "out") {
    setTxDirection(dir);
    setTxCategory(
      dir === "out"
        ? PROPERTY_EXPENSE_CATEGORIES[0]
        : PROPERTY_INCOME_CATEGORIES[0],
    );
    setTxAmount("");
    setTxPurpose("");
    setTxNotes("");
    setTxProofFile(null);
    setTxStatus("recorded");
    setTxErr(null);
    setTxModalOpen(true);
  }

  async function handleSaveTx(e: React.FormEvent) {
    e.preventDefault();
    if (txSaving) return;
    setTxSaving(true);
    setTxErr(null);

    const res = await recordTransactionAction({
      workspaceId: property.workspaceId,
      propertyId: property.id,
      projectId: property.projectId ?? undefined,
      direction: txDirection,
      amount: Number(txAmount),
      transactionDate: txDate,
      purpose: txPurpose.trim() || `${txCategory} — ${property.name}`,
      category: txCategory,
      paymentMethod: txMethod,
      status: txProofFile && r2Configured ? "proof_attached" : txStatus,
      notes: txNotes || undefined,
    });

    if (res.status === "error" || !res.data) {
      setTxSaving(false);
      setTxErr(res.message ?? "Unable to save property transaction.");
      return;
    }

    if (txProofFile && r2Configured && res.data.id) {
      await uploadDocumentToR2Client({
        workspaceId: property.workspaceId,
        category: "payment_proofs",
        title: `Proof: ${txPurpose.trim() || txCategory}`,
        file: txProofFile,
        transactionId: res.data.id,
        propertyId: property.id,
        projectId: property.projectId,
        docSection: "financial_proof",
      });
    }

    setTxSaving(false);
    setTxModalOpen(false);
    router.refresh();
  }

  async function handleSaveBudget(e: React.FormEvent) {
    e.preventDefault();
    if (budgetSaving) return;
    setBudgetSaving(true);
    setBudgetErr(null);
    const res = await upsertPropertyBudgetAction({
      workspaceId: property.workspaceId,
      propertyId: property.id,
      category: budgetCategory,
      budgetAmount: Number(budgetAmount),
    });
    setBudgetSaving(false);
    if (res.status === "error") {
      setBudgetErr(res.message ?? "Unable to save budget.");
      return;
    }
    setBudgetOpen(false);
    router.refresh();
  }

  async function handleUploadPropertyDoc(e: React.FormEvent) {
    e.preventDefault();
    if (docUploading || !docFile) return;
    setDocUploading(true);
    setDocErr(null);
    const res = await uploadDocumentToR2Client({
      workspaceId: property.workspaceId,
      category: docCategory,
      title: docTitle.trim() || docFile.name,
      file: docFile,
      propertyId: property.id,
      projectId: property.projectId,
      docSection: "property",
      isPersonalVault: false,
    });
    setDocUploading(false);
    if (!res.ok) {
      setDocErr(res.error ?? "Upload failed.");
      return;
    }
    setDocOpen(false);
    setDocFile(null);
    setDocTitle("");
    router.refresh();
  }

  const categoryChoices =
    txDirection === "out"
      ? PROPERTY_EXPENSE_CATEGORIES
      : PROPERTY_INCOME_CATEGORIES;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <Link
            href="/properties"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Properties
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[var(--foreground)]">
              {property.name}
            </h1>
            <Badge variant="outline" className="capitalize">
              {property.status.replace(/_/g, " ")}
            </Badge>
            <Badge variant="neutral" className="capitalize">
              {property.propertyType.replace(/_/g, " ")}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--muted-foreground)]">
            <span className="inline-flex items-center gap-1">
              <Building2 className="h-3.5 w-3.5" />
              {property.workspaceName}
            </span>
            {property.projectName && (
              <span className="inline-flex items-center gap-1">
                <FolderKanban className="h-3.5 w-3.5 text-[var(--primary)]" />
                {property.projectName}
              </span>
            )}
            {property.location && (
              <span className="inline-flex items-center gap-1">
                <MapPin className="h-3.5 w-3.5" />
                {property.location}
              </span>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openTxModal("out")}
          >
            <ArrowUpRight className="h-3.5 w-3.5 text-[var(--money-out-text)]" />
            Record Expense
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={() => openTxModal("in")}
          >
            <ArrowDownLeft className="h-3.5 w-3.5" />
            Record Income
          </Button>
        </div>
      </div>

      <Tabs defaultValue="land-finance" className="space-y-4">
        <TabsList>
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="land-finance">Land Finance</TabsTrigger>
          <TabsTrigger value="documents">
            Documents ({documents.length})
          </TabsTrigger>
          <TabsTrigger value="activity">
            Activity ({auditLogs.length})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle className="text-sm">Property Overview</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 gap-4 pt-4 text-xs sm:grid-cols-2 lg:grid-cols-3">
              <div>
                <div className="text-[var(--muted-foreground)]">Company</div>
                <div className="mt-0.5 font-semibold">{property.workspaceName}</div>
              </div>
              <div>
                <div className="text-[var(--muted-foreground)]">Parent Project</div>
                <div className="mt-0.5 font-semibold">
                  {property.projectName ?? "Standalone"}
                </div>
              </div>
              <div>
                <div className="text-[var(--muted-foreground)]">Property Type</div>
                <div className="mt-0.5 font-semibold capitalize">
                  {property.propertyType.replace(/_/g, " ")}
                </div>
              </div>
              <div>
                <div className="text-[var(--muted-foreground)]">Area</div>
                <div className="mt-0.5 flex items-center gap-1 font-semibold tabular-nums">
                  <Ruler className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                  {property.areaValue !== null
                    ? `${property.areaValue} ${property.areaUnit ?? ""}`
                    : "Not specified"}
                </div>
              </div>
              <div>
                <div className="text-[var(--muted-foreground)]">Ownership Status</div>
                <div className="mt-0.5 font-semibold">
                  {property.ownershipStatus ?? "Not specified"}
                </div>
              </div>
              <div>
                <div className="text-[var(--muted-foreground)]">Acquisition Date</div>
                <div className="mt-0.5 flex items-center gap-1 font-semibold">
                  <Calendar className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                  {property.acquisitionDate
                    ? formatDate(property.acquisitionDate)
                    : "—"}
                </div>
              </div>
              {property.address && (
                <div className="sm:col-span-2 lg:col-span-3">
                  <div className="text-[var(--muted-foreground)]">Address</div>
                  <div className="mt-0.5 font-medium">{property.address}</div>
                </div>
              )}
              {property.notes && (
                <div className="sm:col-span-2 lg:col-span-3">
                  <div className="text-[var(--muted-foreground)]">Notes</div>
                  <div className="mt-0.5 whitespace-pre-wrap">{property.notes}</div>
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="land-finance" className="space-y-5">
          {/* Metrics derived strictly from linked Money In/Out transactions */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="p-4">
              <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                Total Recorded Expenses
              </div>
              <div className="mt-1 text-lg font-bold tabular-nums text-[var(--money-out-text)]">
                {formatCurrency(financeSummary.totalRecordedExpenses)}
              </div>
              <div className="mt-1 text-[11px] text-[var(--muted-foreground)] tabular-nums">
                Paid {formatCurrency(financeSummary.paidExpenses)} · Pending{" "}
                {formatCurrency(financeSummary.pendingPayables)}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                Total Recorded Income
              </div>
              <div className="mt-1 text-lg font-bold tabular-nums text-[var(--money-in-text)]">
                {formatCurrency(financeSummary.totalRecordedIncome)}
              </div>
              <div className="mt-1 text-[11px] text-[var(--muted-foreground)] tabular-nums">
                Received {formatCurrency(financeSummary.receivedIncome)} · Pending{" "}
                {formatCurrency(financeSummary.pendingReceivables)}
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                Net Cash Flow (Settled)
              </div>
              <div
                className={cn(
                  "mt-1 text-lg font-bold tabular-nums",
                  financeSummary.netCashFlow >= 0
                    ? "text-[var(--money-in-text)]"
                    : "text-[var(--money-out-text)]",
                )}
              >
                {formatCurrency(financeSummary.netCashFlow)}
              </div>
              <div className="mt-1 text-[11px] text-[var(--muted-foreground)]">
                Settled Money In minus settled Money Out
              </div>
            </Card>
            <Card className="p-4">
              <div className="text-[11px] font-medium text-[var(--muted-foreground)]">
                Budget vs Committed
              </div>
              <div className="mt-1 text-lg font-bold tabular-nums text-[var(--foreground)]">
                {formatCurrency(financeSummary.totalBudgetRemaining)}
              </div>
              <div className="mt-1 text-[11px] text-[var(--muted-foreground)] tabular-nums">
                Budget {formatCurrency(financeSummary.totalBudget)} · Committed{" "}
                {formatCurrency(financeSummary.totalBudgetCommitted)}
              </div>
            </Card>
          </div>

          {/* Category-wise Budgets */}
          <Card>
            <CardHeader className="flex flex-row items-center justify-between border-b border-[var(--border)] pb-3">
              <div>
                <CardTitle className="text-sm">Property Budget vs Actual</CardTitle>
                <p className="text-[11px] text-[var(--muted-foreground)]">
                  Remaining = Category Budget − (Paid + Pending committed expenses)
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setBudgetCategory(PROPERTY_EXPENSE_CATEGORIES[0]);
                  setBudgetAmount("");
                  setBudgetErr(null);
                  setBudgetOpen(true);
                }}
              >
                <Plus className="h-3.5 w-3.5" />
                Set Category Budget
              </Button>
            </CardHeader>
            <CardContent className="pt-4">
              {financeSummary.budgetRows.length === 0 ? (
                <p className="text-xs text-[var(--muted-foreground)]">
                  No category budgets configured yet for this property.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border)] text-[var(--muted-foreground)]">
                        <th className="py-2 pr-3 font-medium">Category</th>
                        <th className="py-2 px-3 font-medium">Budget</th>
                        <th className="py-2 px-3 font-medium">Paid</th>
                        <th className="py-2 px-3 font-medium">Pending</th>
                        <th className="py-2 px-3 font-medium">Remaining</th>
                        <th className="py-2 pl-3 font-medium">Used</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {financeSummary.budgetRows.map((row) => (
                        <tr key={row.category}>
                          <td className="py-2 pr-3 font-medium">{row.category}</td>
                          <td className="py-2 px-3 tabular-nums">
                            {formatCurrency(row.budgetAmount)}
                          </td>
                          <td className="py-2 px-3 tabular-nums">
                            {formatCurrency(row.paidAmount)}
                          </td>
                          <td className="py-2 px-3 tabular-nums">
                            {formatCurrency(row.pendingAmount)}
                          </td>
                          <td
                            className={cn(
                              "py-2 px-3 font-semibold tabular-nums",
                              row.overBudget
                                ? "text-[var(--money-out-text)]"
                                : "text-[var(--money-in-text)]",
                            )}
                          >
                            {formatCurrency(row.remainingAmount)}
                          </td>
                          <td className="py-2 pl-3 tabular-nums">
                            {row.utilizationPct}%
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </CardContent>
          </Card>

          {/* Linked Money Transactions */}
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle className="text-sm">
                Linked Money In / Out Entries ({transactions.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-3">
              {transactions.length === 0 ? (
                <p className="text-xs text-[var(--muted-foreground)]">
                  No expenses or income recorded for this property yet.
                </p>
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {transactions.map((tx) => (
                    <Link
                      key={tx.id}
                      href={`/money/${tx.id}`}
                      className="flex flex-col gap-1 py-2.5 text-xs hover:bg-[var(--surface-subtle)]/50 px-2 rounded-lg sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="min-w-0">
                        <div className="font-semibold text-[var(--foreground)]">
                          {tx.purpose}
                        </div>
                        <div className="text-[11px] text-[var(--muted-foreground)]">
                          {tx.category} · {formatDate(tx.transactionDate)} ·{" "}
                          <span className="capitalize">{tx.status}</span>
                        </div>
                      </div>
                      <div
                        className={cn(
                          "font-bold tabular-nums shrink-0",
                          tx.direction === "in"
                            ? "text-[var(--money-in-text)]"
                            : "text-[var(--money-out-text)]",
                        )}
                      >
                        {tx.direction === "in" ? "+" : "-"}
                        {formatCurrency(tx.amount)}
                      </div>
                    </Link>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="documents" className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-[var(--muted-foreground)]">
              Documents here share the exact underlying records shown in Documents → Properties.
            </p>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                setDocTitle("");
                setDocFile(null);
                setDocErr(null);
                setDocOpen(true);
              }}
            >
              <UploadCloud className="h-3.5 w-3.5" />
              Upload Property Document
            </Button>
          </div>
          {documents.length === 0 ? (
            <Card className="p-6 text-center text-xs text-[var(--muted-foreground)]">
              No documents linked to {property.name} yet.
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {documents.map((doc) => (
                <Card key={doc.id} className="p-4 text-xs">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <FileText className="h-4 w-4 shrink-0 text-[var(--primary)]" />
                      <div className="min-w-0">
                        <div className="truncate font-semibold">{doc.title}</div>
                        <div className="truncate text-[11px] text-[var(--muted-foreground)]">
                          {doc.fileName}
                        </div>
                      </div>
                    </div>
                    <Badge variant="outline" className="shrink-0">
                      {doc.category.replace(/_/g, " ")}
                    </Badge>
                  </div>
                  <div className="mt-3 flex items-center justify-between text-[11px] text-[var(--muted-foreground)]">
                    <span>{formatDate(doc.createdAt)}</span>
                    <a
                      href={`/api/documents/${doc.id}/content`}
                      target="_blank"
                      rel="noreferrer"
                      className="font-medium text-[var(--primary)] hover:underline"
                    >
                      Open
                    </a>
                  </div>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="activity" className="space-y-3">
          <Card>
            <CardHeader className="border-b border-[var(--border)] pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <History className="h-4 w-4" />
                Property Activity &amp; Audit History
              </CardTitle>
            </CardHeader>
            <CardContent className="pt-3">
              {auditLogs.length === 0 ? (
                <p className="text-xs text-[var(--muted-foreground)]">
                  No recent property audit events recorded.
                </p>
              ) : (
                <div className="divide-y divide-[var(--border)] text-xs">
                  {auditLogs.map((log) => (
                    <div key={log.id} className="py-2.5">
                      <div className="font-medium text-[var(--foreground)]">
                        {log.summary}
                      </div>
                      <div className="text-[11px] text-[var(--muted-foreground)]">
                        {formatDate(log.createdAt)}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* Record Property Expense / Income Modal */}
      <Dialog open={txModalOpen} onOpenChange={setTxModalOpen}>
        <DialogContent className="max-w-lg max-h-[92dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Record Property {txDirection === "out" ? "Expense" : "Income"}
            </DialogTitle>
            <DialogDescription>
              Saved directly to the Money In/Out ledger and linked to{" "}
              <strong>{property.name}</strong> ({property.workspaceName}).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveTx} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block font-medium">Category *</label>
                <select
                  value={txCategory}
                  onChange={(e) => setTxCategory(e.target.value)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {categoryChoices.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Amount (₹) *</label>
                <Input
                  type="number"
                  required
                  min="1"
                  step="any"
                  value={txAmount}
                  onChange={(e) => setTxAmount(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Payment Method</label>
                <select
                  value={txMethod}
                  onChange={(e) => setTxMethod(e.target.value as PaymentMethod)}
                  className={SELECT_CONTROL_CLASS}
                >
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>
                      {m.replace(/_/g, " ").toUpperCase()}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">
                  Settlement Status
                </label>
                <select
                  value={txStatus}
                  onChange={(e) => setTxStatus(e.target.value as PaymentStatus)}
                  className={SELECT_CONTROL_CLASS}
                >
                  <option value="recorded">Settled (Recorded)</option>
                  <option value="reconciled">Settled (Reconciled)</option>
                  <option value="pending">
                    Pending ({txDirection === "out" ? "Payable" : "Receivable"})
                  </option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-medium">Date *</label>
                <Input
                  type="date"
                  required
                  value={txDate}
                  onChange={(e) => setTxDate(e.target.value)}
                />
              </div>
              <div>
                <label className="mb-1 block font-medium">Purpose</label>
                <Input
                  placeholder={`${txCategory} for ${property.name}`}
                  value={txPurpose}
                  onChange={(e) => setTxPurpose(e.target.value)}
                />
              </div>
            </div>

            <div>
              <label className="mb-1 block font-medium">Notes</label>
              <Input
                placeholder="Optional notes..."
                value={txNotes}
                onChange={(e) => setTxNotes(e.target.value)}
              />
            </div>

            {r2Configured && (
              <div>
                <label className="mb-1 block font-medium">
                  Supporting Proof (optional)
                </label>
                <input
                  type="file"
                  accept="image/*,application/pdf"
                  onChange={(e) => setTxProofFile(e.target.files?.[0] ?? null)}
                  className="block w-full text-xs text-[var(--muted-foreground)]"
                />
              </div>
            )}

            {txErr && (
              <p className="rounded-xl border border-[var(--money-out-border)] bg-[var(--money-out-bg)] px-3 py-2 text-xs text-[var(--money-out-text)]">
                {txErr}
              </p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setTxModalOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={txSaving}>
                {txSaving ? "Saving..." : "Save Entry"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Budget Modal */}
      <Dialog open={budgetOpen} onOpenChange={setBudgetOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Set Property Category Budget</DialogTitle>
            <DialogDescription>
              Track category-wise spend + pending commitments against this target.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveBudget} className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block font-medium">Expense Category</label>
              <select
                value={budgetCategory}
                onChange={(e) => setBudgetCategory(e.target.value)}
                className={SELECT_CONTROL_CLASS}
              >
                {PROPERTY_EXPENSE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block font-medium">Budget Target (₹)</label>
              <Input
                type="number"
                required
                min="0"
                step="any"
                value={budgetAmount}
                onChange={(e) => setBudgetAmount(e.target.value)}
              />
            </div>
            {budgetErr && (
              <p className="text-xs text-[var(--money-out-text)]">{budgetErr}</p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setBudgetOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={budgetSaving}>
                {budgetSaving ? "Saving..." : "Save Budget"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Property Document Upload Modal */}
      <Dialog open={docOpen} onOpenChange={setDocOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Upload Property Document</DialogTitle>
            <DialogDescription>
              Preselected for <strong>{property.name}</strong> ({property.workspaceName}).
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleUploadPropertyDoc} className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block font-medium">Title</label>
              <Input
                placeholder="e.g., Sale Deed / Mutation Record"
                value={docTitle}
                onChange={(e) => setDocTitle(e.target.value)}
              />
            </div>
            <div>
              <label className="mb-1 block font-medium">Document Type</label>
              <select
                value={docCategory}
                onChange={(e) =>
                  setDocCategory(e.target.value as DocumentCategory)
                }
                className={SELECT_CONTROL_CLASS}
              >
                <option value="property_documents">Property Documents</option>
                <option value="agreements">Agreements</option>
                <option value="contracts">Contracts</option>
                <option value="project_photos">Photographs</option>
                <option value="other">Other</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-medium">File *</label>
              <input
                type="file"
                required
                onChange={(e) => setDocFile(e.target.files?.[0] ?? null)}
                className="block w-full text-xs text-[var(--muted-foreground)]"
              />
            </div>
            {docErr && (
              <p className="text-xs text-[var(--money-out-text)]">{docErr}</p>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="ghost"
                onClick={() => setDocOpen(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={docUploading || !docFile}>
                {docUploading ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Uploading...
                  </>
                ) : (
                  "Upload"
                )}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
