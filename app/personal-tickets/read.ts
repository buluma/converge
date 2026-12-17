import type { PageRequest, TicketPage, ListRows } from "./pages";
import type { Ticket } from "./tickets";

export type Parent = Pick<Ticket, "id" | "localIssueNumber" | "subject">;
export type Detail = { ticket: Ticket; related: Ticket[] };

export async function readTickets(input: PageRequest, signal: AbortSignal): Promise<TicketPage | ListRows>;
export async function readTickets(input: { ticket: string; timeZone: string }, signal?: AbortSignal): Promise<Detail>;
export async function readTickets(input: { parents: string }, signal: AbortSignal): Promise<Parent[]>;
export async function readTickets(input: object, signal?: AbortSignal) {
  const response = await fetch("/api/issues/local/list", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input), signal,
  });
  if (!response.ok) throw new Error("Could not load personal tickets");
  return response.json();
}
