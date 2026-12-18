// Reserve an equal share for each lookup. Drop complete fields or list entries
// before encoding so the model can parse every result and see what was omitted.
export function budgetObservation(value: unknown, limit: number) {
  const full = JSON.stringify({ result: value });
  if (full.length <= limit) return { result: value, content: full };

  const result: Record<string, unknown> = {};
  const encode = () => JSON.stringify({ truncated: true, result });
  const fields = Array.isArray(value) ? { records: value } : value;
  if (fields && typeof fields === "object") {
    for (const [key, field] of Object.entries(fields)) {
      if (Array.isArray(field)) {
        const entries: unknown[] = [];
        result[key] = entries;
        for (const entry of field) {
          entries.push(entry);
          if (encode().length > limit) { entries.pop(); break; }
        }
      } else {
        result[key] = field;
      }
      if (encode().length > limit) delete result[key];
    }
  }
  return { result: Array.isArray(value) ? result.records : result, content: encode() };
}
