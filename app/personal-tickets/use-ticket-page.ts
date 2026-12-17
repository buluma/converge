import { useEffect, useState } from "react";
import { defaults } from "./tickets";
import type { PageRequest, TicketPage } from "./pages";
import { readTickets } from "./read";

export function useTicketPage(initial: TicketPage, initialNow: number, request: PageRequest) {
  const key = JSON.stringify(request);
  const [attempt, retry] = useState(0);
  const initialKey = JSON.stringify({ filters: defaults, today: new Date(initialNow).toISOString().slice(0, 10), timeZone: "UTC", layout: "List", page: 1, pageSize: 20 });
  const [response, setResponse] = useState({
    initialNow, attempt, error: false, data: initial, today: request.today, timeZone: request.timeZone,
    key: initialKey,
  });
  const fromServer = key === initialKey;
  const loading = !fromServer && (key !== response.key || initialNow !== response.initialNow || attempt !== response.attempt);
  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    const input: PageRequest = JSON.parse(key);
    // Reuse the account overview for page and filter changes until refresh or local midnight.
    input.rowsOnly = initialNow === response.initialNow && input.today === response.today && input.timeZone === response.timeZone;
    const timer = setTimeout(async () => {
      try {
        const data = await readTickets(input, controller.signal);
        if (!controller.signal.aborted) setResponse(prev => ({
          key, data: { ...prev.data, ...data }, initialNow, attempt, error: false,
          today: input.today, timeZone: input.timeZone,
        }));
      } catch {
        if (!controller.signal.aborted) setResponse(prev => ({ ...prev, key, initialNow, attempt, timeZone: "", error: true }));
      }
    }, input.filters.search ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [loading, key, initialNow, attempt, response.initialNow, response.today, response.timeZone]);
  return { data: fromServer ? initial : response.data, loading, failed: !fromServer && response.error, retry: () => retry(n => n + 1) };
}
