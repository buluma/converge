import { getSessionUserId } from "@/src/lib/session";
import { PersonalTicketsView } from "./personal-tickets-view";
import { ticketPage } from "../personal-tickets/pages";
import { isDbStatementTimeout, loadPersonalTickets } from "../personal-tickets/queries";
import { defaults } from "../personal-tickets/tickets";

export async function PersonalTicketsDashboard() {
  const userId = await getSessionUserId();
  if (!userId) return null;
  const now = new Date();
  const request = {
    filters: defaults, page: 1, pageSize: 20, today: now.toISOString().slice(0, 10), timeZone: "UTC",
  };
  const initial = await loadPersonalTickets(userId, request).catch(error => {
    if (!isDbStatementTimeout(error)) throw error;
    return { ...ticketPage([], request), timedOut: true };
  });
  return <PersonalTicketsView initial={initial} userId={userId} initialNow={now.getTime()} />;
}
