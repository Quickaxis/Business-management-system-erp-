"use client";

import type { TransactionRecord } from "@/types/workspace";

const GENERATED_RECEIPTS_KEY = "bizflow_generated_receipts_v1";
const LATEST_TX_KEY = "bizflow_latest_recorded_tx_v1";
const TX_RECORDED_EVENT = "bizflow:transaction-recorded";
const RECEIPT_GENERATED_EVENT = "bizflow:receipt-generated";

function readReceiptSet(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(GENERATED_RECEIPTS_KEY);
    if (!raw) return new Set();
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? new Set(parsed.filter((v): v is string => typeof v === "string"))
      : new Set();
  } catch {
    return new Set();
  }
}

export function hasGeneratedReceipt(txId: string): boolean {
  return readReceiptSet().has(txId);
}

export function markReceiptGenerated(txId: string): void {
  if (typeof window === "undefined" || !txId) return;
  try {
    const set = readReceiptSet();
    set.add(txId);
    const trimmed = Array.from(set).slice(-100);
    window.localStorage.setItem(GENERATED_RECEIPTS_KEY, JSON.stringify(trimmed));
    window.dispatchEvent(
      new CustomEvent(RECEIPT_GENERATED_EVENT, { detail: { txId } }),
    );
  } catch {
    // Non-fatal storage error
  }
}

export function subscribeReceiptGenerated(
  listener: (txId: string) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<{ txId?: string }>).detail;
    if (detail?.txId) listener(detail.txId);
  };
  window.addEventListener(RECEIPT_GENERATED_EVENT, handler);
  return () => window.removeEventListener(RECEIPT_GENERATED_EVENT, handler);
}

export function dispatchTransactionRecorded(tx: TransactionRecord): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(LATEST_TX_KEY, JSON.stringify(tx));
  } catch {
    // Non-fatal
  }
  window.dispatchEvent(new CustomEvent(TX_RECORDED_EVENT, { detail: tx }));
}

export function readLatestRecordedTransaction(): TransactionRecord | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(LATEST_TX_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as TransactionRecord;
  } catch {
    return null;
  }
}

export function subscribeTransactionRecorded(
  listener: (tx: TransactionRecord) => void,
): () => void {
  if (typeof window === "undefined") return () => {};
  const handler = (ev: Event) => {
    const detail = (ev as CustomEvent<TransactionRecord>).detail;
    if (detail?.id) listener(detail);
  };
  window.addEventListener(TX_RECORDED_EVENT, handler);
  return () => window.removeEventListener(TX_RECORDED_EVENT, handler);
}
