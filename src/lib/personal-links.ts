import type { Prisma } from "@/src/generated/prisma/client";

// These links point to Issue IDs without foreign keys. Detach them in the deletion transaction.
export async function detachPersonalLinks(tx: Prisma.TransactionClient, userId: string, ids: string[]) {
  const issue = { userId };
  await tx.personalPlan.updateMany({ where: { issue, parentId: { in: ids } }, data: { parentId: null } });
  await tx.personalPlan.updateMany({ where: { issue, mergedInto: { in: ids } }, data: { mergedInto: null, archived: false } });
  await tx.personalPlan.updateMany({ where: { issue, nextId: { in: ids } }, data: { nextId: null } });
}
