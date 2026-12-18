function normalizeStatus(status: string): string {
  return status.trim().toLowerCase();
}

export function isDoneStatus(status: string): boolean {
  const s = normalizeStatus(status);
  return s.includes("closed") || s.includes("resolved") || s.includes("success") || s.includes("done");
}

export function isBlockedStatus(status: string): boolean {
  const s = normalizeStatus(status);
  return s.includes("blocked") || s.includes("hold") || s.includes("pause") || s.includes("waiting");
}

export function isInProgressStatus(status: string): boolean {
  const s = normalizeStatus(status);
  return s.includes("progress") || s.includes("review") || s.includes("testing") || s.includes("redev");
}
