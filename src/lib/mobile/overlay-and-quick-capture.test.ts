import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  acquireBodyScrollLock,
  beginNativeActivityInteraction,
  dismissTopOverlay,
  getOverlayStackDepth,
  getTopOverlayId,
  hasChildOverlayAbove,
  isNativeActivityPending,
  pushOverlay,
  resetOverlayStackForTests,
} from "./overlay-stack.ts";

describe("Overlay stack, Android Back, body scroll lock & native activity guard", () => {
  it("dismisses only the topmost active overlay on Back/Escape without closing parent", () => {
    resetOverlayStackForTests();
    const closed: string[] = [];

    const popParent = pushOverlay("quick-capture-dialog", () => {
      closed.push("quick-capture-dialog");
    });
    const popChild = pushOverlay("paytm-contact-sheet", () => {
      closed.push("paytm-contact-sheet");
    });

    assert.equal(getOverlayStackDepth(), 2);
    assert.equal(getTopOverlayId(), "paytm-contact-sheet");
    assert.equal(hasChildOverlayAbove("quick-capture-dialog"), true);

    assert.equal(dismissTopOverlay(), true);
    assert.deepEqual(closed, ["paytm-contact-sheet"]);

    // Simulate child unmount cleanup
    popChild();
    assert.equal(getOverlayStackDepth(), 1);
    assert.equal(getTopOverlayId(), "quick-capture-dialog");
    assert.equal(hasChildOverlayAbove("quick-capture-dialog"), false);

    assert.equal(dismissTopOverlay(), true);
    assert.deepEqual(closed, ["paytm-contact-sheet", "quick-capture-dialog"]);

    popParent();
    assert.equal(getOverlayStackDepth(), 0);
    assert.equal(dismissTopOverlay(), false);
  });

  it("ref-counts body scroll lock across nested overlays and restores original overflow", () => {
    resetOverlayStackForTests();
    const fakeBody = { style: { overflow: "auto" } };
    const prevDocument = (globalThis as { document?: unknown }).document;
    (globalThis as { document?: unknown }).document = { body: fakeBody };

    try {
      const release1 = acquireBodyScrollLock();
      assert.equal(fakeBody.style.overflow, "hidden");

      const release2 = acquireBodyScrollLock();
      assert.equal(fakeBody.style.overflow, "hidden");

      // Closing child must keep body locked while parent is open
      release2();
      assert.equal(fakeBody.style.overflow, "hidden");

      // Idempotent second call must not unlock parent
      release2();
      assert.equal(fakeBody.style.overflow, "hidden");

      // Closing last overlay restores original overflow
      release1();
      assert.equal(fakeBody.style.overflow, "auto");
    } finally {
      (globalThis as { document?: unknown }).document = prevDocument;
      resetOverlayStackForTests();
    }
  });

  it("keeps native activity guard active during picker and briefly on return", () => {
    resetOverlayStackForTests();
    assert.equal(isNativeActivityPending(), false);

    const endPicker = beginNativeActivityInteraction();
    assert.equal(isNativeActivityPending(), true);

    endPicker();
    // Grace window protects against Radix Dialog onFocusOutside on resume
    assert.equal(isNativeActivityPending(), true);

    resetOverlayStackForTests();
    assert.equal(isNativeActivityPending(), false);
  });
});

describe("Quick Capture, Contact Picker & Modal architecture guarantees", () => {
  const repoRoot = process.cwd();

  it("wires BizFlowBottomSheet with pointer-events-auto, focusin guard, and visualViewport sizing", () => {
    const sheetSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/ui/bizflow-bottom-sheet.tsx"),
      "utf8",
    );
    assert.ok(sheetSrc.includes('data-bizflow-overlay="true"'));
    assert.ok(sheetSrc.includes("pointer-events-auto"));
    assert.ok(sheetSrc.includes("acquireBodyScrollLock"));
    assert.ok(sheetSrc.includes("pushOverlay"));
    assert.ok(sheetSrc.includes("window.visualViewport"));
    assert.ok(sheetSrc.includes("focusin"));
    assert.ok(sheetSrc.includes("focusout"));
    assert.ok(sheetSrc.includes("ev.relatedTarget"));
    assert.ok(sheetSrc.includes("ev.stopPropagation()"));
  });

  it("guards Radix DialogContent against closing on child portal taps or native activity return", () => {
    const dialogSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/ui/dialog.tsx"),
      "utf8",
    );
    assert.ok(dialogSrc.includes("isBizFlowOverlayTarget"));
    assert.ok(dialogSrc.includes("isNativeActivityPending"));
    assert.ok(dialogSrc.includes("onPointerDownOutside"));
    assert.ok(dialogSrc.includes("onFocusOutside"));
    assert.ok(dialogSrc.includes("onInteractOutside"));
    assert.ok(dialogSrc.includes("onEscapeKeyDown"));
  });

  it("removes competing CapApp backButton listener from NewPaymentForm and uses BizFlowBottomSheet", () => {
    const formSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/money/new-payment-form.tsx"),
      "utf8",
    );
    assert.ok(!formSrc.includes('CapApp.addListener("backButton"'));
    assert.ok(formSrc.includes("BizFlowBottomSheet"));
    assert.ok(formSrc.includes("PaytmContactSheet"));
    assert.ok(formSrc.includes("WorkspaceDestinationField"));
    assert.ok(formSrc.includes("PaymentSuccessReceiptScreen"));
    assert.ok(formSrc.includes("readOnly={false}"));
    assert.ok(formSrc.includes('enterKeyHint="done"'));
    assert.ok(formSrc.includes("scrollInputIntoView(e.currentTarget)"));
  });

  it("routes CapacitorShellBoot hardware Back through keyboard blur then dismissTopOverlay before router.back", () => {
    const bridgeSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/mobile/capacitor-bridge.tsx"),
      "utf8",
    );
    assert.ok(bridgeSrc.includes("keyboardLikelyOpen"));
    assert.ok(bridgeSrc.includes("activeEl.blur()"));
    assert.ok(bridgeSrc.includes("if (dismissTopOverlay())"));
    assert.ok(bridgeSrc.includes("router.back()"));
  });

  it("preserves QuickCaptureDialog state and supports all 5 categories", () => {
    const qcSrc = fs.readFileSync(
      path.join(repoRoot, "src/components/quick-capture/quick-capture-dialog.tsx"),
      "utf8",
    );
    assert.ok(qcSrc.includes('pushOverlay("quick-capture-dialog"'));
    assert.ok(qcSrc.includes("isNativeActivityPending()"));
    assert.ok(qcSrc.includes('hasChildOverlayAbove("quick-capture-dialog")'));
    assert.ok(qcSrc.includes('label: "Payment"'));
    assert.ok(qcSrc.includes('label: "Expense"'));
    assert.ok(qcSrc.includes('label: "Lead"'));
    assert.ok(qcSrc.includes('label: "Task"'));
    assert.ok(qcSrc.includes('label: "Note"'));
    assert.ok(qcSrc.includes("QuickCaptureAiPayment"));
    assert.ok(qcSrc.includes("QuickCaptureAiLead"));
    assert.ok(qcSrc.includes("SpeakToFillButton"));
  });

  it("resolves NativePermissionsPlugin contact picker cancellation cleanly without error", () => {
    const javaSrc = fs.readFileSync(
      path.join(
        repoRoot,
        "android/app/src/main/java/com/quickaxis/bizflow/NativePermissionsPlugin.java",
      ),
      "utf8",
    );
    assert.ok(javaSrc.includes("pickSingleContact"));
    assert.ok(javaSrc.includes("onSingleContactPicked"));
    assert.ok(javaSrc.includes('ret.put("status", "cancelled")'));

    const permsSrc = fs.readFileSync(
      path.join(repoRoot, "src/lib/mobile/permissions.ts"),
      "utf8",
    );
    assert.ok(permsSrc.includes("beginNativeActivityInteraction"));
    assert.ok(permsSrc.includes("pickSingleAndroidContact"));
  });
});
