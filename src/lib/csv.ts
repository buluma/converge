export function encodeCsvCell(value: unknown, { alwaysQuote = false } = {}): string {
  const text = typeof value === "string" && /^\s*[=+@\t\r-]/.test(value)
    ? "'" + value
    : String(value ?? "");

  return alwaysQuote || /[,"\r\n]/.test(text)
    ? `"${text.replace(/"/g, '""')}"`
    : text;
}
