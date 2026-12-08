import { Router } from "express";
import bcrypt from "bcryptjs";
import { baseDb } from "@workspace/db";
import { usersTable, businessesTable } from "@workspace/db/schema";
import { eq, sql } from "drizzle-orm";
import { requireRole, authMiddleware } from "../lib/auth";
import { provisionBusinessSchema } from "../lib/provision-business";

const router = Router();

router.post("/superadmin/businesses", authMiddleware, requireRole("superadmin"), async (req, res) => {
  let { name, adminEmail, adminPassword } = req.body;
  if (!name || !adminEmail || !adminPassword) {
    return res.status(400).json({ error: "Missing required fields" });
  }
  name = String(name).trim();
  adminEmail = String(adminEmail).toLowerCase().trim();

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
    }).returning();

    let createdUserId: number | null = null;
    try {
      const passwordHash = await bcrypt.hash(adminPassword, 10);
      const [u] = await baseDb.insert(usersTable).values({
        name: "Admin",
        email: adminEmail,
        passwordHash,
        role: "admin",
        businessId: business.id,
      }).returning({ id: usersTable.id });
      createdUserId = u.id;

      await provisionBusinessSchema(business.id, {
        companyName: name,
        email: adminEmail,
      });

      res.json(business);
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
    res.status(500).json({ error: error.message });
  }
});

router.get("/superadmin/businesses", authMiddleware, requireRole("superadmin"), async (_req, res) => {
  const businesses = await baseDb.select().from(businessesTable);
  res.json(businesses);
});

export default router;
