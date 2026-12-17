import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedUserId } from "@/src/lib/auth";
import { jsonError } from "@/src/lib/http";
import { personalQuerySchema } from "@/src/lib/schemas";
import { isDbStatementTimeout, loadPersonalTickets, loadTicket, parentChoices } from "@/app/personal-tickets/queries";

export async function POST(request: NextRequest) {
  const userId = await getAuthenticatedUserId();
  if (!userId) return jsonError("Unauthorized", 401);
  const parsed = personalQuerySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return jsonError("Invalid ticket query");
  const input = parsed.data;
  try {
    if ("parents" in input) return NextResponse.json(await parentChoices(userId, input.parents));
    if ("ticket" in input) {
      const result = await loadTicket(userId, input.ticket, input.timeZone);
      return result ? NextResponse.json(result) : jsonError("Ticket unavailable", 404);
    }
    return NextResponse.json(await loadPersonalTickets(userId, input));
  } catch (error) {
    if (isDbStatementTimeout(error)) return jsonError("Ticket query timed out. Retry shortly.", 503);
    throw error;
  }
}
