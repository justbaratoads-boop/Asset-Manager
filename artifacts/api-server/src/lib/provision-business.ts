import { baseDb, getTenantDb, tenantContext } from "@workspace/db";
import { accountGroupsTable, companySettingsTable, ledgersTable } from "@workspace/db/schema";
import { and, eq, sql } from "drizzle-orm";

export const DEFAULT_ACCOUNT_GROUPS: {
  name: string;
  nature: string;
  statement: string;
  parentGroup: string;
}[] = [
  { name: "Bank Accounts",             nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Cash-in-Hand",              nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Current Assets",            nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Customer (Sundry Debtors)", nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Deposits (Asset)",          nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Fixed Assets",              nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Investments",               nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Loans & Advances (Asset)",  nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Misc. Expenses (ASSET)",    nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Stock-in-Hand",             nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Sundry Debtors",            nature: "Asset",     statement: "Balance Sheet",  parentGroup: "assets" },
  { name: "Capital Account",           nature: "Equity",    statement: "Balance Sheet",  parentGroup: "equity" },
  { name: "Reserves & Surplus",        nature: "Equity",    statement: "Balance Sheet",  parentGroup: "equity" },
  { name: "Retained Earnings",         nature: "Equity",    statement: "Balance Sheet",  parentGroup: "equity" },
  { name: "Current Liabilities",       nature: "Liability", statement: "Balance Sheet",  parentGroup: "liabilities" },
  { name: "Duties & Taxes",            nature: "Liability", statement: "Balance Sheet",  parentGroup: "liabilities" },
  { name: "Loans (Liability)",         nature: "Liability", statement: "Balance Sheet",  parentGroup: "liabilities" },
  { name: "Provisions",                nature: "Liability", statement: "Balance Sheet",  parentGroup: "liabilities" },
  { name: "Secured Loans",             nature: "Liability", statement: "Balance Sheet",  parentGroup: "liabilities" },
  { name: "Sundry Creditors",          nature: "Liability", statement: "Balance Sheet",  parentGroup: "liabilities" },
  { name: "Unsecured Loans",           nature: "Liability", statement: "Balance Sheet",  parentGroup: "liabilities" },
  { name: "Direct Expenses",           nature: "Expense",   statement: "Profit & Loss",  parentGroup: "expenses" },
  { name: "Indirect Expenses",         nature: "Expense",   statement: "Profit & Loss",  parentGroup: "expenses" },
  { name: "Purchase Accounts",         nature: "Expense",   statement: "Profit & Loss",  parentGroup: "expenses" },
  { name: "Direct Incomes",            nature: "Income",    statement: "Profit & Loss",  parentGroup: "income" },
  { name: "Indirect Incomes",          nature: "Income",    statement: "Profit & Loss",  parentGroup: "income" },
  { name: "Sales Accounts",            nature: "Income",    statement: "Profit & Loss",  parentGroup: "income" },
];

export const SYSTEM_LEDGERS = [
  { name: "Cash",            group: "Cash-in-Hand",      nature: "dr" },
  { name: "CGST",            group: "Duties & Taxes",    nature: "cr" },
  { name: "SGST",            group: "Duties & Taxes",    nature: "cr" },
  { name: "IGST",            group: "Duties & Taxes",    nature: "cr" },
  { name: "Round Off",       group: "Indirect Expenses", nature: "dr" },
  { name: "Sales",           group: "Sales Accounts",    nature: "cr" },
  { name: "Purchase",        group: "Purchase Accounts", nature: "dr" },
  { name: "Capital Account", group: "Capital Account",   nature: "cr" },
] as const;

const verifiedSchemas = new Set<number>();
let businessesColumnsEnsured = false;

export function isSchemaVerified(businessId: number): boolean {
  return verifiedSchemas.has(businessId);
}

/**
 * Ensures `public.businesses` has columns added after initial deployment (e.g. `expires_at`).
 */
export async function ensureBusinessesColumns(): Promise<void> {
  if (businessesColumnsEnsured) return;
  try {
    await baseDb.execute(sql.raw(`ALTER TABLE public.businesses ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;`));
    businessesColumnsEnsured = true;
  } catch (err) {
    console.error("Failed ensuring public.businesses columns:", err);
  }
}

export function isBusinessExpired(expiresAt: Date | string | null | undefined): boolean {
  if (!expiresAt) return false;
  const d = new Date(expiresAt);
  if (Number.isNaN(d.getTime())) return false;
  return Date.now() >= d.getTime();
}

export function parseExpiryDateInput(value: string | null | undefined): Date | null {
  if (!value) return null;
  const trimmed = String(value).trim();
  if (!trimmed) return null;
  // If YYYY-MM-DD date string is passed, expire at 12:00 AM IST on that date
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    return new Date(`${trimmed}T00:00:00+05:30`);
  }
  const d = new Date(trimmed);
  return Number.isNaN(d.getTime()) ? null : d;
}

async function applyRlsToSchema(schemaName: string) {
  const kacchaTables = [
    "journal_entries",
    "payments",
    "receipts",
    "sale_invoices",
    "orders",
    "purchase_invoices",
    "purchase_orders",
    "stock_batches",
  ];

  for (const table of kacchaTables) {
    try {
      await baseDb.execute(sql.raw(`ALTER TABLE ${schemaName}."${table}" ENABLE ROW LEVEL SECURITY;`));
      await baseDb.execute(sql.raw(`ALTER TABLE ${schemaName}."${table}" FORCE ROW LEVEL SECURITY;`));
      await baseDb.execute(sql.raw(`DROP POLICY IF EXISTS hide_kaccha ON ${schemaName}."${table}";`));
      await baseDb.execute(sql.raw(`
        CREATE POLICY hide_kaccha ON ${schemaName}."${table}" FOR SELECT USING (
          is_kaccha = false OR
          COALESCE((SELECT enable_dual_ledger FROM ${schemaName}.company_settings LIMIT 1), 'false') = 'true'
        );
      `));
    } catch {
      // Ignore if table doesn't carry is_kaccha column
    }
  }

  try {
    await baseDb.execute(sql.raw(`ALTER TABLE ${schemaName}.stock_items ENABLE ROW LEVEL SECURITY;`));
    await baseDb.execute(sql.raw(`ALTER TABLE ${schemaName}.stock_items FORCE ROW LEVEL SECURITY;`));
    await baseDb.execute(sql.raw(`DROP POLICY IF EXISTS hide_kaccha ON ${schemaName}.stock_items;`));
    await baseDb.execute(sql.raw(`
      CREATE POLICY hide_kaccha ON ${schemaName}.stock_items FOR SELECT USING (
        is_tax_liability = true OR
        COALESCE((SELECT enable_dual_ledger FROM ${schemaName}.company_settings LIMIT 1), 'false') = 'true'
      );
    `));
  } catch {
    // Ignore if table doesn't carry is_tax_liability column
  }
}

async function copyMissingTablesFromPublic(schemaName: string, rawSchemaName: string) {
  const { rows: publicTables } = await baseDb.execute(sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      AND table_name NOT IN ('users', 'businesses', '__drizzle_migrations')
  `);

  const { rows: existingTables } = await baseDb.execute(sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = ${rawSchemaName}
      AND table_type = 'BASE TABLE'
  `);

  const existingSet = new Set((existingTables as any[]).map((r) => r.table_name));
  const createdAny = [];

  for (const row of publicTables as any[]) {
    const tableName = row.table_name as string;
    if (!existingSet.has(tableName)) {
      await baseDb.execute(
        sql.raw(`CREATE TABLE IF NOT EXISTS ${schemaName}."${tableName}" (LIKE public."${tableName}" INCLUDING ALL)`)
      );
      createdAny.push(tableName);
    }
  }

  return createdAny;
}

/**
 * Ensures an existing business schema has all tables present in `public` so tenant queries
 * never fall back to `public.<table>` via search_path.
 */
export async function ensureBusinessSchemaTables(businessId: number): Promise<void> {
  if (!businessId || verifiedSchemas.has(businessId)) return;

  const rawSchemaName = `business_${businessId}`;
  const schemaName = `"${rawSchemaName}"`;

  try {
    await baseDb.execute(sql.raw(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`));
    const created = await copyMissingTablesFromPublic(schemaName, rawSchemaName);
    if (created.length > 0) {
      await applyRlsToSchema(schemaName);
    }
    verifiedSchemas.add(businessId);
  } catch (err) {
    console.error(`Failed verifying schema ${rawSchemaName}:`, err);
  }
}

/**
 * Creates and seeds a brand-new isolated PostgreSQL schema `business_<id>` for a newly signed up or created business.
 */
export async function provisionBusinessSchema(
  businessId: number,
  options?: {
    companyName?: string;
    email?: string;
    phone?: string | null;
  }
): Promise<void> {
  const rawSchemaName = `business_${businessId}`;
  const schemaName = `"${rawSchemaName}"`;

  await baseDb.execute(sql.raw(`CREATE SCHEMA IF NOT EXISTS ${schemaName}`));
  await copyMissingTablesFromPublic(schemaName, rawSchemaName);
  await applyRlsToSchema(schemaName);

  const tenantDb = getTenantDb(businessId);

  await tenantContext.run(businessId, async () => {
    const existingSettings = await tenantDb.select().from(companySettingsTable).limit(1);
    if (existingSettings.length === 0) {
      await tenantDb.insert(companySettingsTable).values({
        companyName: options?.companyName || "My Company",
        email: options?.email || null,
        phone: options?.phone || null,
        invoicePrefix: "INV",
        enableGst: true,
        defaultPrintFormat: "a4",
        financialYearStart: 4,
      });
    }

    const existingGroups = await tenantDb.select().from(accountGroupsTable).limit(1);
    if (existingGroups.length === 0) {
      await tenantDb.insert(accountGroupsTable).values(
        DEFAULT_ACCOUNT_GROUPS.map((g) => ({ ...g, isSystem: "true" }))
      );
    }

    for (const seed of SYSTEM_LEDGERS) {
      const existing = await tenantDb
        .select()
        .from(ledgersTable)
        .where(and(eq(ledgersTable.name, seed.name), eq(ledgersTable.isDeleted, "false")))
        .limit(1);

      if (existing.length === 0) {
        await tenantDb.insert(ledgersTable).values({
          name: seed.name,
          group: seed.group,
          nature: seed.nature,
          openingBalance: "0",
          isSystem: "true",
        });
      }
    }
  });

  verifiedSchemas.add(businessId);
}
