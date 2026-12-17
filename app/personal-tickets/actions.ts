import type { Plan, Ticket } from "./tickets";

export type Changes = Partial<Pick<Ticket, "description" | "subject" | "startDate" | "dueDate" | "statusName" | "estimatedHours" | "tracker" | "priority" | "doneRatio">> & { plan?: Plan };
export type Command =
  | { action: "create"; changes: Changes }
  | { action: "edit"; ids: string[]; changes: Changes }
  | { action: "delete"; ids: string[] }
  | { action: "merge"; ids: string[]; target: string };
export type Save = (command: Command, file?: File) => Promise<boolean>;
export type Proposal = { summary: string; subject?: string; priority?: string; tracker?: string; subtasks?: string[] };

export async function suggest(ids: string[], daily: boolean): Promise<Proposal> {
  const response = await fetch("/api/issues/local/assistant", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids, daily }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Assistant unavailable");
  return data;
}
