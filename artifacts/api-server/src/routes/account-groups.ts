import { Router } from "express";
import { db } from "@workspace/db";
import { accountGroupsTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { authMiddleware } from "../lib/auth";
import { DEFAULT_ACCOUNT_GROUPS } from "../lib/provision-business";

const router = Router();

async function ensureSeeded() {
  const existing = await db.select().from(accountGroupsTable).limit(1);
  if (existing.length === 0) {
    await db.insert(accountGroupsTable).values(
      DEFAULT_ACCOUNT_GROUPS.map(g => ({ ...g, isSystem: "true" }))
    );
  }
}

router.get("/account-groups", authMiddleware, async (req, res) => {
  await ensureSeeded();
  const groups = await db.select().from(accountGroupsTable)
    .where(eq(accountGroupsTable.isDeleted, "false"))
    .orderBy(accountGroupsTable.name);
  res.json(groups);
});

router.post("/account-groups", authMiddleware, async (req, res) => {
  const { name, nature, statement, parentGroup } = req.body;
  if (!name?.trim()) return res.status(400).json({ error: "Name is required" });
  const [group] = await db.insert(accountGroupsTable).values({
    name: name.trim(),
    nature: nature || "Asset",
    statement: statement || "Balance Sheet",
    parentGroup: parentGroup || "assets",
    isSystem: "false",
  }).returning();
  res.status(201).json(group);
});

router.put("/account-groups/:id", authMiddleware, async (req, res) => {
  const { id } = req.params;
  const { name, nature, statement, parentGroup } = req.body;
  const [group] = await db.update(accountGroupsTable).set({
    name: name?.trim(),
    nature,
    statement,
    parentGroup,
  }).where(eq(accountGroupsTable.id, Number(id))).returning();
  if (!group) return res.status(404).json({ error: "Not found" });
  res.json(group);
});

router.delete("/account-groups/:id", authMiddleware, async (req, res) => {
  const { id } = req.params;
  const [grp] = await db.select().from(accountGroupsTable).where(eq(accountGroupsTable.id, Number(id))).limit(1);
  if (!grp) return res.status(404).json({ error: "Not found" });
  if (grp.isSystem === "true") return res.status(400).json({ error: "System groups cannot be deleted" });
  await db.update(accountGroupsTable).set({ isDeleted: "true" }).where(eq(accountGroupsTable.id, Number(id)));
  res.json({ ok: true });
});

export default router;
