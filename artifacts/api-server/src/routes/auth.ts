import { Router } from "express";
import bcrypt from "bcryptjs";
import { baseDb, db } from "@workspace/db";
import { businessesTable, usersTable } from "@workspace/db/schema";
import { eq, sql } from "drizzle-orm";
import { signToken, authMiddleware } from "../lib/auth";
import {
  ensureBusinessesColumns,
  ensureBusinessSchemaTables,
  isBusinessExpired,
  provisionBusinessSchema,
} from "../lib/provision-business";

const router = Router();

router.post("/auth/signup", async (req, res) => {
  try {
    await ensureBusinessesColumns();
    let { name, businessName, email, phone, password } = req.body || {};

    name = typeof name === "string" ? name.trim() : "";
    businessName = typeof businessName === "string" ? businessName.trim() : "";
    email = typeof email === "string" ? email.toLowerCase().trim() : "";
    phone = typeof phone === "string" ? phone.trim() : "";
    password = typeof password === "string" ? password : "";

    if (!name || !businessName || !email || !password) {
      return res.status(400).json({ error: "Name, business name, email, and password are required" });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return res.status(400).json({ error: "Please enter a valid email address" });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: "Password must be at least 6 characters" });
    }

    const existingUser = await baseDb
      .select({ id: usersTable.id })
      .from(usersTable)
      .where(eq(usersTable.email, email))
      .limit(1);

    if (existingUser.length > 0) {
      return res.status(409).json({ error: "An account with this email already exists" });
    }

    const passwordHash = await bcrypt.hash(password, 10);

    const [business] = await baseDb
      .insert(businessesTable)
      .values({
        name: businessName,
        adminEmail: email,
        isActive: true,
      })
      .returning();

    let createdUser: typeof usersTable.$inferSelect | undefined;
    try {
      const [user] = await baseDb
        .insert(usersTable)
        .values({
          name,
          email,
          passwordHash,
          role: "admin",
          phone: phone || null,
          isActive: true,
          businessId: business.id,
        })
        .returning();
      createdUser = user;

      await provisionBusinessSchema(business.id, {
        companyName: businessName,
        email,
        phone: phone || null,
      });

      const token = signToken({
        userId: user.id,
        email: user.email,
        role: user.role,
        businessId: business.id,
      });

      return res.status(201).json({
        token,
        user: {
          id: user.id,
          name: user.name,
          email: user.email,
          role: user.role,
          businessId: user.businessId,
          businessName: business.name,
          expiresAt: business.expiresAt ? business.expiresAt.toISOString() : null,
          subscriptionExpired: false,
        },
      });
    } catch (provErr) {
      try {
        await baseDb.execute(sql.raw(`DROP SCHEMA IF EXISTS "business_${business.id}" CASCADE`));
      } catch {}
      if (createdUser) {
        try {
          await baseDb.delete(usersTable).where(eq(usersTable.id, createdUser.id));
        } catch {}
      }
      try {
        await baseDb.delete(businessesTable).where(eq(businessesTable.id, business.id));
      } catch {}
      throw provErr;
    }
  } catch (err: any) {
    console.error("Signup error:", err);
    return res.status(500).json({ error: err?.message || "Failed to create account" });
  }
});

router.post("/auth/login", async (req, res) => {
  await ensureBusinessesColumns();
  let { email, password } = req.body || {};
  if (!email || !password) {
    return res.status(400).json({ error: "Email and password required" });
  }
  email = String(email).toLowerCase().trim();

  const users = await baseDb
    .select()
    .from(usersTable)
    .where(eq(usersTable.email, email))
    .limit(1);

  if (users.length === 0) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  const user = users[0];
  if (!user.isActive) {
    return res.status(401).json({ error: "Account disabled" });
  }

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) {
    return res.status(401).json({ error: "Invalid credentials" });
  }

  let businessName: string | null = null;
  let expiresAt: string | null = null;
  let subscriptionExpired = false;

  if (user.role !== "superadmin") {
    if (!user.businessId) {
      return res.status(403).json({ error: "Account is not linked to an active business" });
    }
    const [business] = await baseDb
      .select()
      .from(businessesTable)
      .where(eq(businessesTable.id, user.businessId))
      .limit(1);
    if (!business || !business.isActive) {
      return res.status(401).json({ error: "Business account is disabled" });
    }
    await ensureBusinessSchemaTables(user.businessId);
    businessName = business.name;
    expiresAt = business.expiresAt ? business.expiresAt.toISOString() : null;
    subscriptionExpired = isBusinessExpired(business.expiresAt);
  }

  const token = signToken({
    userId: user.id,
    email: user.email,
    role: user.role,
    businessId: user.businessId ?? undefined,
  });
  return res.json({
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      businessId: user.businessId,
      businessName,
      expiresAt,
      subscriptionExpired,
    },
  });
});

router.get("/auth/me", authMiddleware, async (req, res) => {
  await ensureBusinessesColumns();
  const userId = (req as any).user.userId;
  const users = await (baseDb || db)
    .select()
    .from(usersTable)
    .where(eq(usersTable.id, userId))
    .limit(1);

  if (users.length === 0) {
    return res.status(404).json({ error: "User not found" });
  }

  const u = users[0];
  let businessName: string | null = null;
  let expiresAt: string | null = null;
  let subscriptionExpired = false;

  if (u.role !== "superadmin" && u.businessId) {
    const [business] = await baseDb
      .select()
      .from(businessesTable)
      .where(eq(businessesTable.id, u.businessId))
      .limit(1);
    if (business) {
      businessName = business.name;
      expiresAt = business.expiresAt ? business.expiresAt.toISOString() : null;
      subscriptionExpired = isBusinessExpired(business.expiresAt);
    }
  }

  return res.json({
    id: u.id,
    name: u.name,
    email: u.email,
    role: u.role,
    phone: u.phone,
    isActive: u.isActive,
    permissions: u.permissions ?? null,
    businessId: u.businessId,
    businessName,
    expiresAt,
    subscriptionExpired,
  });
});

router.post("/auth/logout", (_req, res) => {
  res.json({ ok: true });
});

export default router;
