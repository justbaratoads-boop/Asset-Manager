import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { baseDb, tenantContext } from "@workspace/db";
import { businessesTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import {
  ensureBusinessesColumns,
  ensureBusinessSchemaTables,
  isBusinessExpired,
  isSchemaVerified,
} from "./provision-business";

const JWT_SECRET = process.env["SESSION_SECRET"] || "dev-secret-fallback";

export interface JwtPayload {
  userId: number;
  email: string;
  role: string;
  businessId?: number;
}

export function signToken(payload: JwtPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "30d" });
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, JWT_SECRET) as JwtPayload;
}

export async function authMiddleware(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const token = authHeader.slice(7);
  try {
    const payload = verifyToken(token);
    (req as any).user = payload;

    const isAuthOrSuperadmin = req.path.startsWith("/superadmin") || req.path.startsWith("/auth/");

    // Prevent users without businessId (like superadmin) from accessing business routes
    if (!payload.businessId && !isAuthOrSuperadmin) {
      res.status(403).json({ error: "Operation requires an active business context" });
      return;
    }

    if (payload.businessId && !isAuthOrSuperadmin) {
      await ensureBusinessesColumns();
      const [business] = await baseDb
        .select({ isActive: businessesTable.isActive, expiresAt: businessesTable.expiresAt })
        .from(businessesTable)
        .where(eq(businessesTable.id, payload.businessId))
        .limit(1);

      if (!business || !business.isActive) {
        res.status(401).json({ error: "Business account is disabled" });
        return;
      }

      if (isBusinessExpired(business.expiresAt)) {
        res.status(402).json({
          error: "Subscription expired. Please pay to continue using the service.",
          code: "SUBSCRIPTION_EXPIRED",
        });
        return;
      }
    }

    if (payload.businessId && !isSchemaVerified(payload.businessId)) {
      await ensureBusinessSchemaTables(payload.businessId);
    }

    tenantContext.run(payload.businessId || null, () => {
      next();
    });
  } catch {
    res.status(401).json({ error: "Invalid or expired token" });
  }
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const user = (req as any).user as JwtPayload;
    if (!user || !roles.includes(user.role)) {
      res.status(403).json({ error: "Forbidden" });
      return;
    }
    next();
  };
}
