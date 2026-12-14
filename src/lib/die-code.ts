import type { Prisma } from "@prisma/client";
import { prisma } from "./db";

// Dies are numbered in the order they are bought: Die 1, Die 2, Die 3…
// Highest existing number + 1, not count + 1: after deleting Die 2 of three,
// count + 1 handed out "Die 3" again and the unique code refused the save.
export async function nextDieCode(db: Prisma.TransactionClient | typeof prisma = prisma): Promise<string> {
  const [row] = await db.$queryRaw<{ n: number }[]>`
    SELECT COALESCE(MAX(CAST(SUBSTRING(code FROM 5) AS INTEGER)), 0)::int AS n
    FROM "Die" WHERE code ~ '^Die [0-9]+$'`;
  return `Die ${(row?.n ?? 0) + 1}`;
}
