import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildDirectPersonUpiIntent,
  buildUpiPaymentUri,
  selectPreferredUpiAccount,
} from "./upi.ts";
import type { PersonUpiRecord } from "../../types/workspace.ts";

function makeUpi(overrides: Partial<PersonUpiRecord>): PersonUpiRecord {
  return {
    id: "upi-1",
    workspaceId: "ws-1",
    personId: "person-1",
    upiId: "rajesh@okicici",
    displayName: null,
    label: null,
    isActive: true,
    isDefault: false,
    qrDocumentId: null,
    createdAt: "2026-11-27T00:00:00Z",
    ...overrides,
  };
}

describe("Direct People UPI initiation", () => {
  it("constructs standard upi://pay URI with pa, pn, and cu=INR while keeping amount & note optional", () => {
    const uriNoAmount = buildUpiPaymentUri({
      upiId: "rajesh@okicici",
      payeeName: "Rajesh Sharma",
    });
    assert.equal(
      uriNoAmount,
      "upi://pay?pa=rajesh%40okicici&pn=Rajesh%20Sharma&cu=INR",
    );
    assert.equal(uriNoAmount?.includes("am="), false);
    assert.equal(uriNoAmount?.includes("tn="), false);

    const uriWithOptional = buildUpiPaymentUri({
      upiId: "rajesh@okicici",
      payeeName: "Rajesh Sharma",
      amount: 1250,
      note: "Steel supply advance",
    });
    assert.equal(
      uriWithOptional,
      "upi://pay?pa=rajesh%40okicici&pn=Rajesh%20Sharma&am=1250.00&cu=INR&tn=Steel%20supply%20advance",
    );
  });

  it("picks preferred/default active UPI account when multiple UPI IDs exist", () => {
    const accounts: PersonUpiRecord[] = [
      makeUpi({
        id: "u-inactive",
        workspaceId: "ws-a",
        upiId: "old@upi",
        isActive: false,
        isDefault: true,
      }),
      makeUpi({
        id: "u-secondary",
        workspaceId: "ws-a",
        upiId: "secondary@okaxis",
        isActive: true,
        isDefault: false,
      }),
      makeUpi({
        id: "u-default",
        workspaceId: "ws-a",
        upiId: "primary@okhdfcbank",
        isActive: true,
        isDefault: true,
      }),
      makeUpi({
        id: "u-other-ws",
        workspaceId: "ws-b",
        upiId: "otherws@ybl",
        isActive: true,
        isDefault: true,
      }),
    ];

    const selected = selectPreferredUpiAccount(accounts, "ws-a");
    assert.equal(selected?.id, "u-default");
    assert.equal(selected?.upiId, "primary@okhdfcbank");
  });

  it("returns missing_upi fallback when contact has no active UPI ID and performs no write", () => {
    const result = buildDirectPersonUpiIntent({
      fullName: "Meera Nair",
      upiAccounts: [makeUpi({ isActive: false, upiId: "inactive@upi" })],
    });

    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "missing_upi");
    }

    const noAccountsResult = buildDirectPersonUpiIntent({
      fullName: "Meera Nair",
      upiAccounts: [],
    });
    assert.deepEqual(noAccountsResult, { ok: false, reason: "missing_upi" });
  });

  it("builds direct launch result from preferred UPI without requiring amount or note", () => {
    const result = buildDirectPersonUpiIntent(
      {
        fullName: "Rohan Suppliers",
        upiAccounts: [
          makeUpi({
            id: "u-1",
            workspaceId: "ws-a",
            upiId: "rohan@ybl",
            isDefault: false,
          }),
          makeUpi({
            id: "u-2",
            workspaceId: "ws-a",
            upiId: "rohan.biz@okicici",
            isDefault: true,
          }),
        ],
      },
      "ws-a",
    );

    assert.equal(result.ok, true);
    if (result.ok) {
      assert.equal(result.upiAccount.upiId, "rohan.biz@okicici");
      assert.equal(
        result.uri,
        "upi://pay?pa=rohan.biz%40okicici&pn=Rohan%20Suppliers&cu=INR",
      );
    }
  });

  it("ignores archived UPI IDs cleanly while preserving historical data", () => {
    const archivedOnly = buildDirectPersonUpiIntent({
      fullName: "Meera Nair",
      upiAccounts: [
        makeUpi({
          id: "u-archived",
          upiId: "old@okicici",
          isActive: false,
          isDefault: true,
        }),
      ],
    });
    assert.deepEqual(archivedOnly, { ok: false, reason: "missing_upi" });

    const withRestored = buildDirectPersonUpiIntent({
      fullName: "Meera Nair",
      upiAccounts: [
        makeUpi({
          id: "u-archived",
          upiId: "old@okicici",
          isActive: false,
          isDefault: true,
        }),
        makeUpi({
          id: "u-new",
          upiId: "new@ybl",
          isActive: true,
          isDefault: false,
        }),
      ],
    });
    assert.equal(withRestored.ok, true);
    if (withRestored.ok) {
      assert.equal(withRestored.upiAccount.upiId, "new@ybl");
    }
  });
});

