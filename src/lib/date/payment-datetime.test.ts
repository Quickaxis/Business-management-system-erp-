import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  combineIstDateAndTime,
  extractTimeFromLegacyNotes,
  formatPaymentDateOnly,
  formatPaymentDateTime,
  normalizeTransactionDateForStorage,
  parsePaymentDateTime,
  toIstDateInputValue,
} from "./payment-datetime.ts";

describe("Asia/Kolkata Payment Date & Time Formatting", () => {
  it("preserves date-only YYYY-MM-DD without shifting UTC midnight to 05:30 AM", () => {
    assert.equal(formatPaymentDateTime("2026-12-01"), "01 Dec 2026");
    assert.equal(formatPaymentDateOnly("2026-12-01"), "01 Dec 2026");
    assert.equal(parsePaymentDateTime("2026-12-01").timeLabel, null);

    // Date-only sentinel stored as UTC midnight in Postgres timestamptz
    const stored = normalizeTransactionDateForStorage("2026-12-01");
    assert.equal(stored, "2026-12-01T00:00:00.000Z");
    assert.equal(formatPaymentDateTime(stored), "01 Dec 2026");
    assert.equal(toIstDateInputValue(stored), "2026-12-01");
  });

  it("combines 2026-12-01 + 10:03 PM into exact IST timestamp and formats as 01 Dec 2026, 10:03 PM", () => {
    const combined = combineIstDateAndTime("2026-12-01", "10:03 PM");
    assert.equal(combined, "2026-12-01T22:03:00+05:30");

    const stored = normalizeTransactionDateForStorage(combined);
    assert.equal(stored, "2026-12-01T16:33:00.000Z");

    assert.equal(formatPaymentDateTime(combined), "01 Dec 2026, 10:03 PM");
    assert.equal(formatPaymentDateTime(stored), "01 Dec 2026, 10:03 PM");
    assert.equal(toIstDateInputValue(stored), "2026-12-01");
  });

  it("converts explicit UTC timestamps to Asia/Kolkata accurately", () => {
    assert.equal(
      formatPaymentDateTime("2026-12-01T16:33:00Z"),
      "01 Dec 2026, 10:03 PM",
    );
    assert.equal(
      formatPaymentDateTime("2026-12-01T20:00:00Z"),
      "02 Dec 2026, 01:30 AM",
    );
  });

  it("does not double-convert explicit +05:30 timestamps", () => {
    assert.equal(
      formatPaymentDateTime("2026-12-01T22:03:00+05:30"),
      "01 Dec 2026, 10:03 PM",
    );
  });

  it("handles IST midnight, noon, and missing time cases cleanly", () => {
    // Explicit IST midnight (12:00 AM)
    const istMidnight = combineIstDateAndTime("2026-12-01", "12:00 AM");
    assert.equal(istMidnight, "2026-12-01T00:00:00+05:30");
    assert.equal(
      formatPaymentDateTime(normalizeTransactionDateForStorage(istMidnight)),
      "01 Dec 2026, 12:00 AM",
    );
    assert.equal(
      toIstDateInputValue(normalizeTransactionDateForStorage(istMidnight)),
      "2026-12-01",
    );

    // Explicit IST noon (12:00 PM)
    const istNoon = combineIstDateAndTime("2026-12-01", "12:00 PM");
    assert.equal(istNoon, "2026-12-01T12:00:00+05:30");
    assert.equal(
      formatPaymentDateTime(normalizeTransactionDateForStorage(istNoon)),
      "01 Dec 2026, 12:00 PM",
    );

    // Missing time
    assert.equal(combineIstDateAndTime("2026-12-01", null), "2026-12-01");
    assert.equal(combineIstDateAndTime("2026-12-01", ""), "2026-12-01");
  });

  it("recovers Time from legacy AI-generated notes when stored timestamp is date-only sentinel", () => {
    const legacyNotes =
      "App: Google Pay · Party UPI: dev@okicici · Time: 10:03 PM";
    const extracted = extractTimeFromLegacyNotes(legacyNotes);
    assert.equal(extracted?.label, "10:03 PM");

    assert.equal(
      formatPaymentDateTime("2026-12-01T00:00:00+00:00", legacyNotes),
      "01 Dec 2026, 10:03 PM",
    );
    assert.equal(
      formatPaymentDateTime("2026-12-01", legacyNotes),
      "01 Dec 2026, 10:03 PM",
    );
  });
});

