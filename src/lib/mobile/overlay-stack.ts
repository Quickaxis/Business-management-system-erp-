/**
 * Shared overlay stack, ref-counted body scroll lock, and native activity guard.
 *
 * Ensures:
 * 1. Android hardware Back and Escape always dismiss ONLY the topmost active overlay.
 * 2. Nested portals/sheets never fight over document.body.style.overflow.
 * 3. Returning from native Android activities (Contact Picker, Camera, File Picker,
 *    App Settings) never causes Radix Dialog onFocusOutside/onInteractOutside to close
 *    the parent modal or reset form state.
 */

export interface OverlayEntry {
  id: string;
  onClose: () => void;
  label?: string;
}

const overlayStack: OverlayEntry[] = [];
let bodyScrollLockCount = 0;
let savedBodyOverflow: string | null = null;
let nativeActivityDepth = 0;
let nativeActivityGraceUntil = 0;

/**
 * Registers an open overlay on the stack. Returns an unregister function.
 * Re-registering an existing id moves it to the top and updates its onClose callback.
 */
export function pushOverlay(
  id: string,
  onClose: () => void,
  label?: string,
): () => void {
  const existingIdx = overlayStack.findIndex((item) => item.id === id);
  if (existingIdx !== -1) {
    overlayStack.splice(existingIdx, 1);
  }
  overlayStack.push({ id, onClose, label });

  return () => {
    const idx = overlayStack.findIndex((item) => item.id === id);
    if (idx !== -1) {
      overlayStack.splice(idx, 1);
    }
  };
}

/**
 * Dismisses only the topmost active overlay on the stack.
 * Returns true if an overlay was dismissed, false if the stack was empty.
 */
export function dismissTopOverlay(): boolean {
  const top = overlayStack[overlayStack.length - 1];
  if (!top) return false;
  top.onClose();
  return true;
}

export function getOverlayStackDepth(): number {
  return overlayStack.length;
}

export function getTopOverlayId(): string | null {
  return overlayStack[overlayStack.length - 1]?.id ?? null;
}

export function hasChildOverlayAbove(parentId: string): boolean {
  const parentIdx = overlayStack.findIndex((item) => item.id === parentId);
  if (parentIdx === -1) return overlayStack.length > 0;
  return overlayStack.length - 1 > parentIdx;
}

/**
 * Ref-counted body scroll lock so nested overlays never prematurely unlock
 * or clobber document.body.style.overflow.
 */
export function acquireBodyScrollLock(): () => void {
  if (typeof document === "undefined") {
    return () => {};
  }
  if (bodyScrollLockCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
  }
  bodyScrollLockCount += 1;

  let released = false;
  return () => {
    if (released) return;
    released = true;
    bodyScrollLockCount = Math.max(0, bodyScrollLockCount - 1);
    if (bodyScrollLockCount === 0 && typeof document !== "undefined") {
      document.body.style.overflow = savedBodyOverflow ?? "";
      savedBodyOverflow = null;
    }
  };
}

/**
 * Marks a native Android activity interaction (contact picker, camera, file picker,
 * app settings) as active so parent Radix Dialogs do not treat window blur/resume
 * as an outside dismissal.
 */
export function beginNativeActivityInteraction(): () => void {
  nativeActivityDepth += 1;
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    nativeActivityDepth = Math.max(0, nativeActivityDepth - 1);
    if (nativeActivityDepth === 0) {
      nativeActivityGraceUntil = Date.now() + 900;
    }
  };
}

export function isNativeActivityPending(): boolean {
  return nativeActivityDepth > 0 || Date.now() < nativeActivityGraceUntil;
}

export function isBizFlowOverlayTarget(target: EventTarget | null): boolean {
  if (typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest('[data-bizflow-overlay="true"]'));
}

export function resetOverlayStackForTests(): void {
  overlayStack.length = 0;
  bodyScrollLockCount = 0;
  savedBodyOverflow = null;
  nativeActivityDepth = 0;
  nativeActivityGraceUntil = 0;
}
