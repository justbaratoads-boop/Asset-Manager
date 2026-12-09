import { Router } from "express";
import bcrypt from "bcryptjs";
import { baseDb, closeTenantDb } from "@workspace/db";
import { usersTable, businessesTable } from "@workspace/db/schema";
import { and, desc, eq, sql } from "drizzle-orm";
import { requireRole, authMiddleware } from "../lib/auth";
import {
  ensureBusinessesColumns,
  isBusinessExpired,
  parseExpiryDateInput,
  provisionBusinessSchema,
} from "../lib/provision-business";

const router = Router();

router.post("/superadmin/businesses", authMiddleware, requireRole("superadmin"), async (req, res) => {
  await ensureBusinessesColumns();
  let { name, adminName, adminEmail, adminPassword, phone, expiresAt } = req.body;
  if (!name || !adminEmail || !adminPassword) {
    return res.status(400).json({ error: "Missing required fields" });
  }
  name = String(name).trim();
  adminName = adminName ? String(adminName).trim() : "Admin";
  adminEmail = String(adminEmail).toLowerCase().trim();
  phone = phone ? String(phone).trim() : null;
  const parsedExpiry = parseExpiryDateInput(expiresAt);

  try {
    const existing = await baseDb
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.email, adminEmail))
      .limit(1);
    if (existing.length > 0) {
      return res.status(409).json({ error: "An account with this admin email already exists" });
    }

    const [business] = await baseDb.insert(businessesTable).values({
      name,
      adminEmail,
      isActive: true,
      expiresAt: parsedExpiry,
    }).returning();

    let createdUserId: number | null = null;
    try {
      const passwordHash = await bcrypt.hash(adminPassword, 10);
      const [u] = await baseDb.insert(usersTable).values({
        name: adminName,
        email: adminEmail,
        passwordHash,
        role: "admin",
        phone,
        businessId: business.id,
      }).returning({ id: usersTable.id });
      createdUserId = u.id;

      await provisionBusinessSchema(business.id, {
        companyName: name,
        email: adminEmail,
        phone,
      });

      return res.json(business);
    } catch (innerErr) {
      try { await baseDb.execute(sql.raw(`DROP SCHEMA IF EXISTS "business_${business.id}" CASCADE`)); } catch {}
      if (createdUserId) {
        try { await baseDb.delete(usersTable).where(eq(usersTable.id, createdUserId)); } catch {}
      }
      try { await baseDb.delete(businessesTable).where(eq(businessesTable.id, business.id)); } catch {}
      throw innerErr;
    }
  } catch (error: any) {
    console.error(error);
    return res.status(500).json({ error: error.message });
  }
});

router.get("/superadmin/businesses", authMiddleware, requireRole("superadmin"), async (_req, res) => {
  await ensureBusinessesColumns();
  const businesses = await baseDb
    .select()
    .from(businessesTable)
    .orderBy(desc(businessesTable.createdAt));

  const allUsers = await baseDb
    .select({
      id: usersTable.id,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      phone: usersTable.phone,
      isActive: usersTable.isActive,
      businessId: usersTable.businessId,
      createdAt: usersTable.createdAt,
    })
    .from(usersTable);

  const usersByBiz = new Map<number, typeof allUsers>();
  for (const u of allUsers) {
    if (!u.businessId) continue;
    const list = usersByBiz.get(u.businessId) || [];
    list.push(u);
    usersByBiz.set(u.businessId, list);
  }

  const enriched = businesses.map((b) => {
    const bizUsers = usersByBiz.get(b.id) || [];
    const primaryAdmin = bizUsers.find((u) => u.email === b.adminEmail) || bizUsers.find((u) => u.role === "admin") || bizUsers[0];
    return {
      ...b,
      adminName: primaryAdmin?.name || "Admin",
      phone: primaryAdmin?.phone || null,
      userCount: bizUsers.length,
      users: bizUsers,
      isExpired: isBusinessExpired(b.expiresAt),
    };
  });

  return res.json(enriched);
});

router.put("/superadmin/businesses/:id", authMiddleware, requireRole("superadmin"), async (req, res) => {
  await ensureBusinessesColumns();
  const id = Number(req.params.id);
  if (!id || Number.isNaN(id)) {
    return res.status(400).json({ error: "Invalid business ID" });
  }

  const { name, isActive, expiresAt } = req.body || {};
  const updates: Partial<typeof businessesTable.$inferInsert> = {};

  if (typeof name === "string" && name.trim()) {
    updates.name = name.trim();
  }
  if (typeof isActive === "boolean") {
    updates.isActive = isActive;
  }
  if (expiresAt !== undefined) {
    updates.expiresAt = expiresAt === null || expiresAt === "" ? null : parseExpiryDateInput(expiresAt);
  }

  const [updated] = await baseDb
    .update(businessesTable)
    .set(updates)
    .where(eq(businessesTable.id, id))
    .returning();

  if (!updated) {
    return res.status(404).json({ error: "Business account not found" });
  }

  return res.json({
    ...updated,
    isExpired: isBusinessExpired(updated.expiresAt),
  });
});

router.post("/superadmin/businesses/:id/reset-password", authMiddleware, requireRole("superadmin"), async (req, res) => {
  const businessId = Number(req.params.id);
  const { newPassword, userId } = req.body || {};

  if (!businessId || Number.isNaN(businessId)) {
    return res.status(400).json({ error: "Invalid business ID" });
  }
  if (!newPassword || typeof newPassword !== "string" || newPassword.length < 6) {
    return res.status(400).json({ error: "Password must be at least 6 characters" });
  }

  const [business] = await baseDb
    .select()
    .from(businessesTable)
    .where(eq(businessesTable.id, businessId))
    .limit(1);
  if (!business) {
    return res.status(404).json({ error: "Business account not found" });
  }

  let targetUserId = userId ? Number(userId) : undefined;
  if (!targetUserId) {
    const bizUsers = await baseDb
      .select({ id: usersTable.id, email: usersTable.email, role: usersTable.role })
      .from(usersTable)
      .where(eq(usersTable.businessId, businessId));
    const adminUser =
      bizUsers.find((u) => u.email === business.adminEmail) ||
      bizUsers.find((u) => u.role === "admin") ||
      bizUsers[0];
    targetUserId = adminUser?.id;
  }

  if (!targetUserId) {
    return res.status(404).json({ error: "No user found for this business account" });
  }

  const passwordHash = await bcrypt.hash(newPassword, 10);
  const [updatedUser] = await baseDb
    .update(usersTable)
    .set({ passwordHash })
    .where(and(eq(usersTable.id, targetUserId), eq(usersTable.businessId, businessId)))
    .returning({ id: usersTable.id, email: usersTable.email, name: usersTable.name });

  if (!updatedUser) {
    return res.status(404).json({ error: "User not found in this business" });
  }

  return res.json({ ok: true, user: updatedUser });
});

router.delete("/superadmin/businesses/:id", authMiddleware, requireRole("superadmin"), async (req, res) => {
  const businessId = Number(req.params.id);
  if (!businessId || Number.isNaN(businessId)) {
    return res.status(400).json({ error: "Invalid business ID" });
  }

  const [existing] = await baseDb
    .select()
    .from(businessesTable)
    .where(eq(businessesTable.id, businessId))
    .limit(1);

  if (!existing) {
    return res.status(404).json({ error: "Business account not found" });
  }

  try {
    await closeTenantDb(businessId);
    await baseDb.execute(sql.raw(`DROP SCHEMA IF EXISTS "business_${businessId}" CASCADE`));
    await baseDb.delete(usersTable).where(eq(usersTable.businessId, businessId));
    await baseDb.delete(businessesTable).where(eq(businessesTable.id, businessId));
    return res.json({ ok: true });
  } catch (err: any) {
    console.error("Delete business error:", err);
    return res.status(500).json({ error: err?.message || "Failed to delete business account" });
  }
});

export default router;
