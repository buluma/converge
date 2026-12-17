import { z } from "zod";
import { getAuthenticatedUserId } from "@/src/lib/auth";
import { jsonError } from "@/src/lib/http";
import { views } from "@/app/personal-tickets/tickets";
import { loadPersonalTickets, loadTicket, parentChoices } from "@/app/personal-tickets/queries";

const timeZone = z.string().max(100).refine(zone => {
  try { new Intl.DateTimeFormat("en", { timeZone: zone }); return true; } catch { return false; }
});
const text = z.string().max(500);
const query = z.union([
  z.object({ ticket: text, timeZone }),
  z.object({ parents: text }),
  z.object({
    today: z.string().date(), timeZone, page: z.number().int().positive(), pageSize: z.number().int().min(1).max(100),
    filters: z.object({
      view: z.enum(views), search: text, status: text, tracker: text, priority: text, source: text,
      tag: text, due: text, sort: text, group: z.boolean(),
    }),
  }),
]);

export async function POST(request: Request) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return jsonError("Unauthorized", 401);
  const parsed = query.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid ticket query");
  const input = parsed.data;
  if ("parents" in input) return Response.json(await parentChoices(userId, input.parents));
  if ("ticket" in input) {
    const result = await loadTicket(userId, input.ticket, input.timeZone);
    return result ? Response.json(result) : jsonError("Ticket unavailable", 404);
  }
  return Response.json(await loadPersonalTickets(userId, input));
}
