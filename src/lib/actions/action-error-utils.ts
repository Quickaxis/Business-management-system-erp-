export function isDeploymentMismatchError(err: unknown): boolean {
  const msg =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "";
  return /failed to find server action|older or newer deployment|chunkloaderror|loading chunk \d+ failed/i.test(
    msg,
  );
}

export function getSafeClientActionError(
  err: unknown,
  fallback = "Request failed. Please try again.",
): { message: string; isDeploymentMismatch: boolean } {
  if (isDeploymentMismatchError(err)) {
    return {
      message:
        "A new version of Business ERP is available. Please refresh the page to continue.",
      isDeploymentMismatch: true,
    };
  }
  if (err instanceof Error && err.message.trim()) {
    return { message: err.message, isDeploymentMismatch: false };
  }
  return { message: fallback, isDeploymentMismatch: false };
}

