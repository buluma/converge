// Compare at the same precision as the report displays, after summing entries.
function roundedHours(value: number) {
  return Number(value.toFixed(2));
}

export function hours(value: number) {
  return roundedHours(value) + "h";
}

export function isOverEstimate(spent: number | null, estimate: number | null) {
  return estimate != null && estimate > 0 && roundedHours(spent ?? 0) > roundedHours(estimate);
}
