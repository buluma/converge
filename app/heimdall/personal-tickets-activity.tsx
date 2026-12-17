import { getSessionUserId } from "@/src/lib/session";
import { PersonalTicketsView } from "./personal-tickets-view";
import { loadPersonalTickets } from "../personal-tickets/queries";
import { defaults } from "../personal-tickets/tickets";

export async function PersonalTicketsDashboard() {
  const userId = await getSessionUserId();
  if (!userId) return null;
  const now = new Date();
  const initial = await loadPersonalTickets(userId, {
    filters: defaults, page: 1, pageSize: 20, today: now.toISOString().slice(0, 10), timeZone: "UTC",
  });
  return <PersonalTicketsView initial={initial} userId={userId} initialNow={now.getTime()} />;
}
