import { useEffect, useRef, useState } from "react";
import { defaults } from "./tickets";
import type { PageRequest, TicketPage } from "./pages";
import { readTickets } from "./read";

export function useTicketPage(initial: TicketPage, initialNow: number, request: PageRequest) {
  const key = JSON.stringify(request);
  const [attempt, retry] = useState(0);
  // Set by reload(): the next read rebuilds the overview instead of reusing it.
  const stale = useRef(false);
  const initialKey = JSON.stringify({ filters: defaults, today: new Date(initialNow).toISOString().slice(0, 10), timeZone: initial.zoneSensitive ? "UTC" : request.timeZone, layout: "List", page: 1, pageSize: 20 });
  const [response, setResponse] = useState({
    initialNow, attempt, error: false, data: initial, today: request.today, timeZone: request.timeZone,
    key: initialKey,
  });
  // Only the unchanged initial request waits for Retry; any other request loads at once.
  // Retry and reload both leave the server result behind.
  const fromServer = attempt === 0 && key === initialKey;
  const timedOut = fromServer && !!initial.timedOut;
  const loading = !fromServer && (key !== response.key || initialNow !== response.initialNow || attempt !== response.attempt);
  useEffect(() => {
    if (!loading) return;
    const controller = new AbortController();
    const input: PageRequest = JSON.parse(key);
    // Reuse the account overview for page and filter changes until reload, refresh or local midnight.
    input.rowsOnly = !stale.current && !response.data.timedOut && !response.error && initialNow === response.initialNow
      && input.today === response.today && (!response.data.zoneSensitive || input.timeZone === response.timeZone);
    const timer = setTimeout(async () => {
      try {
        const data = await readTickets(input, controller.signal);
        if (controller.signal.aborted) return;
        if (!input.rowsOnly) stale.current = false;
        setResponse(prev => ({
          key, data: { ...prev.data, ...data, timedOut: false }, initialNow, attempt, error: false,
          today: input.today, timeZone: input.timeZone,
        }));
      } catch {
        if (!controller.signal.aborted) setResponse(prev => ({ ...prev, key, initialNow, attempt, timeZone: "", error: true }));
      }
    }, input.filters.search ? 180 : 0);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [loading, key, initialNow, attempt, response.initialNow, response.today, response.timeZone, response.data, response.error]);
  return {
    data: fromServer ? initial : response.data, loading, failed: fromServer ? timedOut : response.error,
    retry: () => retry(n => n + 1),
    // After a save: one read of the current request, with a fresh overview.
    reload: () => {
      stale.current = true;
      // Keep showing the server result while it loads, not an older response.
      if (fromServer) setResponse(prev => ({ ...prev, data: initial }));
      retry(n => n + 1);
    },
  };
}
