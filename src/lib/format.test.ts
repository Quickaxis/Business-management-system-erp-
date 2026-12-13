import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createSafeInrFormatter,
  formatCompactCurrency,
  formatCurrency,
  formatCurrencyWithPrecision,
  formatDate,
  formatHeaderDate,
  formatPercentage,
} from "./format.ts";
import { formatScanJobSummary } from "./money/scan-jobs-types.ts";

describe("Chrome 78 Intl.NumberFormat compatibility & currency formatting", () => {
  it("reproduces and avoids Chrome 78 RangeError when maximumFractionDigits < 2 without minimumFractionDigits", () => {
    const RealNumberFormat = Intl.NumberFormat;

    // Simulate Chrome 78 / V8 ECMA-402 behavior: currency INR defaults minimumFractionDigits=2
    // and throws RangeError if maximumFractionDigits < 2 when minimumFractionDigits is omitted.
    const Chrome78NumberFormat = function (
      this: unknown,
      locales?: string | string[],
      options?: Intl.NumberFormatOptions,
    ) {
      if (
        options?.style === "currency" &&
        options.maximumFractionDigits !== undefined &&
        options.minimumFractionDigits === undefined &&
        options.maximumFractionDigits < 2
      ) {
        throw new RangeError("maximumFractionDigits value is out of range.");
      }
      return new RealNumberFormat(locales, options);
    } as unknown as typeof Intl.NumberFormat;

    (Intl as { NumberFormat: typeof Intl.NumberFormat }).NumberFormat =
      Chrome78NumberFormat;

    try {
      // Confirm the simulated Chrome 78 check throws for the old buggy options
      assert.throws(
        () =>
          new Intl.NumberFormat("en-IN", {
            style: "currency",
            currency: "INR",
            maximumFractionDigits: 0,
          }),
        RangeError,
      );

      // Confirm our fixed formatters pass under strict Chrome 78 validation
      const safeFmt = createSafeInrFormatter({ maximumFractionDigits: 0 });
      assert.equal(safeFmt.format(500).includes("500"), true);

      const summary = formatScanJobSummary({
        id: "job-1",
        userId: "user-1",
        workspaceId: "ws-1",
        status: "saved",
        fileName: "proof.jpg",
        mimeType: "image/jpeg",
        fileSizeBytes: 1024,
        contentHash: "hash-1",
        documentId: "doc-1",
        transactionId: "tx-1",
        duplicateTransactionId: null,
        errorCategory: null,
        errorMessage: null,
        retryCount: 0,
        maxAttempts: 5,
        createdAt: "2026-12-13T00:00:00Z",
        startedAt: "2026-12-13T00:00:00Z",
        completedAt: "2026-12-13T00:00:00Z",
        extractedPayload: {
          resolvedPartyName: "Rahul Sharma",
          reviewReasons: [],
          extraction: {
            amount_paise: 50000,
            transaction_direction: "money_out",
          } as NonNullable<
            Parameters<typeof formatScanJobSummary>[0]["extractedPayload"]
          >["extraction"],
        },
      });
      assert.equal(summary.includes("500"), true);
      assert.equal(summary.includes("Rahul Sharma"), true);
    } finally {
      (Intl as { NumberFormat: typeof Intl.NumberFormat }).NumberFormat =
        RealNumberFormat;
    }
  });

  it("formats INR whole, decimal, zero, negative, and large amounts safely", () => {
    assert.equal(formatCurrency(0), "₹0");
    assert.equal(formatCurrency(500), "₹500");
    assert.equal(formatCurrency(-1250), "-₹1,250");
    assert.equal(formatCurrency(1245000), "₹12,45,000");
    assert.equal(formatCurrency(Number.NaN), "₹0");
    assert.equal(formatCurrency(Number.POSITIVE_INFINITY), "₹0");

    assert.equal(
      formatCurrencyWithPrecision(1250.75, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
      "₹1,250.75",
    );
  });

  it("sanitizes invalid precision inputs (NaN, Infinity, negative, min > max) and formats percentages/compact/dates", () => {
    assert.equal(
      formatCurrencyWithPrecision(999, {
        minimumFractionDigits: 4,
        maximumFractionDigits: 1,
      }),
      "₹999.0",
    );
    assert.equal(
      formatCurrencyWithPrecision(999, {
        minimumFractionDigits: Number.NaN,
        maximumFractionDigits: -5,
      }),
      "₹999",
    );
    assert.equal(
      formatCurrencyWithPrecision(999, {
        minimumFractionDigits: Number.POSITIVE_INFINITY,
        maximumFractionDigits: undefined,
      }),
      "₹999",
    );

    assert.equal(formatPercentage(45), "45%");
    assert.equal(formatPercentage(12.345, 1), "12.3%");
    assert.equal(formatPercentage(Number.NaN, -2), "0%");

    assert.equal(formatCompactCurrency(0), "₹0");
    assert.equal(formatCompactCurrency(-2500), "-₹2.5k");
    assert.equal(formatCompactCurrency(150000), "₹1.50L");
    assert.equal(formatCompactCurrency(15000000), "₹1.50Cr");

    assert.equal(
      formatHeaderDate(new Date("2026-12-13T10:00:00Z")).includes("2026"),
      true,
    );
    assert.equal(formatDate("2026-12-13").includes("2026"), true);
    assert.equal(formatDate("invalid-date"), "invalid-date");
  });
});
