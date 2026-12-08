import { Router } from "express";
import bcrypt from "bcryptjs";
import { baseDb, db } from "@workspace/db";
import { usersTable, companySettingsTable } from "@workspace/db/schema";
import { and, eq } from "drizzle-orm";
import { authMiddleware } from "../lib/auth";

const router = Router();

router.get("/users", authMiddleware, async (req, res) => {
  const businessId = (req as any).user?.businessId;
  if (!businessId) return res.status(403).json({ error: "Active business context required" });

  const users = await baseDb.select({
    id: usersTable.id,
    name: usersTable.name,
    email: usersTable.email,
    role: usersTable.role,
    permissions: usersTable.permissions,
    phone: usersTable.phone,
    isActive: usersTable.isActive,
    createdAt: usersTable.createdAt,
  }).from(usersTable)
    .where(eq(usersTable.businessId, businessId))
    .orderBy(usersTable.name);
  res.json(users);
});

router.post("/users", authMiddleware, async (req, res) => {
  const businessId = (req as any).user?.businessId;
  if (!businessId) return res.status(403).json({ error: "Active business context required" });

  const data = req.body;
  const email = (data.email || "").toLowerCase().trim();
  if (!data.name || !email) {
    return res.status(400).json({ error: "Name and email are required" });
  }

  const existing = await baseDb
    .select({ id: usersTable.id })
    .from(usersTable)
    .where(eq(usersTable.email, email))
    .limit(1);
  if (existing.length > 0) {
    return res.status(409).json({ error: "A user with this email already exists" });
  }

  const passwordHash = await bcrypt.hash(data.password || "Password@123", 10);
  const [user] = await baseDb.insert(usersTable).values({
    name: data.name,
    email,
    passwordHash,
    role: data.role || "sales_staff",
    permissions: data.permissions ?? null,
    phone: data.phone || null,
    isActive: true,
    businessId,
  }).returning({
    id: usersTable.id,
    name: usersTable.name,
    email: usersTable.email,
    role: usersTable.role,
    phone: usersTable.phone,
    isActive: usersTable.isActive,
  });
  res.status(201).json(user);
});

router.get("/users/:id", authMiddleware, async (req, res) => {
  const businessId = (req as any).user?.businessId;
  if (!businessId) return res.status(403).json({ error: "Active business context required" });

  const [user] = await baseDb.select({
    id: usersTable.id,
    name: usersTable.name,
    email: usersTable.email,
    role: usersTable.role,
    phone: usersTable.phone,
    isActive: usersTable.isActive,
  }).from(usersTable)
    .where(and(eq(usersTable.id, Number(req.params.id)), eq(usersTable.businessId, businessId)))
    .limit(1);
  if (!user) return res.status(404).json({ error: "Not found" });
  res.json(user);
});

router.put("/users/:id", authMiddleware, async (req, res) => {
  const businessId = (req as any).user?.businessId;
  if (!businessId) return res.status(403).json({ error: "Active business context required" });

  const data = req.body;
  const updates: Partial<typeof usersTable.$inferInsert> = {
    name: data.name,
    email: data.email ? String(data.email).toLowerCase().trim() : undefined,
    role: data.role,
    permissions: data.permissions !== undefined ? data.permissions : undefined,
    phone: data.phone,
    isActive: data.isActive,
  };
  if (data.password) {
    updates.passwordHash = await bcrypt.hash(data.password, 10);
  }
  const [user] = await baseDb.update(usersTable).set(updates)
    .where(and(eq(usersTable.id, Number(req.params.id)), eq(usersTable.businessId, businessId)))
    .returning({
      id: usersTable.id,
      name: usersTable.name,
      email: usersTable.email,
      role: usersTable.role,
      permissions: usersTable.permissions,
      isActive: usersTable.isActive,
    });
  if (!user) return res.status(404).json({ error: "Not found" });
  res.json(user);
});

router.delete("/users/:id", authMiddleware, async (req, res) => {
  const businessId = (req as any).user?.businessId;
  if (!businessId) return res.status(403).json({ error: "Active business context required" });

  await baseDb.update(usersTable)
    .set({ isActive: false })
    .where(and(eq(usersTable.id, Number(req.params.id)), eq(usersTable.businessId, businessId)));
  res.json({ ok: true });
});

// Company settings (both paths for compatibility)
router.get("/company-settings", authMiddleware, async (_req, res) => {
  const settings = await db.select().from(companySettingsTable).limit(1);
  if (settings.length === 0) {
    const [s] = await db.insert(companySettingsTable).values({ companyName: "My Company" }).returning();
    return res.json(s);
  }
  res.json(settings[0]);
});

router.put("/company-settings", authMiddleware, async (req, res) => {
  const data = req.body;
  const existing = await db.select().from(companySettingsTable).limit(1);
  if (existing.length === 0) {
    const [s] = await db.insert(companySettingsTable).values(data).returning();
    return res.json(s);
  }
  const [s] = await db.update(companySettingsTable).set({
    companyName: data.name || data.companyName,
    address: data.address,
    city: data.city,
    state: data.state,
    pincode: data.pincode,
    gstin: data.gstin,
    pan: data.pan,
    cin: data.cin,
    phone: data.phone,
    email: data.email,
    website: data.website,
    logoUrl: data.logoUrl,
    bankName: data.bankName,
    bankAccount: data.bankAccount,
    bankIfsc: data.bankIfsc,
    upiId: data.upiId,
    billFooter: data.billFooter,
    invoicePrefix: data.invoicePrefix,
    enableGst: data.enableGst,
    enableDiscount: data.enableDiscount,
    defaultPrintFormat: data.defaultPrintFormat,
    financialYearStart: data.financialYearStart ? Number(data.financialYearStart) : 4,
    enableDualLedger: data.enableDualLedger,
    autoRoundOff: data.autoRoundOff,
    dualLedgerPassword: data.dualLedgerPassword,
    kacchaInvoiceName: data.kacchaInvoiceName,
    kacchaInvoicePrefix: data.kacchaInvoicePrefix,
  }).where(eq(companySettingsTable.id, existing[0].id)).returning();
  res.json(s);
});

router.get("/settings/company", authMiddleware, async (_req, res) => {
  const settings = await db.select().from(companySettingsTable).limit(1);
  if (settings.length === 0) {
    const [s] = await db.insert(companySettingsTable).values({ companyName: "My Company" }).returning();
    return res.json(s);
  }
  res.json(settings[0]);
});

router.put("/settings/company", authMiddleware, async (req, res) => {
  const data = req.body;
  const existing = await db.select().from(companySettingsTable).limit(1);

  if (existing.length === 0) {
    const [s] = await db.insert(companySettingsTable).values(data).returning();
    return res.json(s);
  }

  const [s] = await db.update(companySettingsTable).set({
    companyName: data.name || data.companyName,
    address: data.address,
    city: data.city,
    state: data.state,
    pincode: data.pincode,
    gstin: data.gstin,
    pan: data.pan,
    cin: data.cin,
    phone: data.phone,
    email: data.email,
    website: data.website,
    logoUrl: data.logoUrl,
    bankName: data.bankName,
    bankAccount: data.bankAccount,
    bankIfsc: data.bankIfsc,
    upiId: data.upiId,
    billFooter: data.billFooter,
    invoicePrefix: data.invoicePrefix,
    enableGst: data.enableGst,
    enableDiscount: data.enableDiscount,
    defaultPrintFormat: data.defaultPrintFormat,
    financialYearStart: data.financialYearStart ? Number(data.financialYearStart) : 4,
    enableDualLedger: data.enableDualLedger,
    autoRoundOff: data.autoRoundOff,
    dualLedgerPassword: data.dualLedgerPassword,
    kacchaInvoiceName: data.kacchaInvoiceName,
    kacchaInvoicePrefix: data.kacchaInvoicePrefix,
  }).where(eq(companySettingsTable.id, existing[0].id)).returning();
  res.json(s);
});

export default router;
