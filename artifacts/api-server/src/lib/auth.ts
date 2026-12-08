import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";

const JWT_SECRET = process.env["SESSION_SECRET"] || "dev-secret-fallback";

import { tenantContext } from "@workspace/db";
import { ensureBusinessSchemaTables, isSchemaVerified } from "./provision-business";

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

export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const authHeader = req.headers["authorization"];
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized" });
    return;
  }
  const token = authHeader.slice(7);
  try {
    const payload = verifyToken(token);
    (req as any).user = payload;

    // Prevent users without businessId (like superadmin) from accessing business routes
    if (!payload.businessId && !req.path.startsWith("/superadmin") && !req.path.startsWith("/auth/")) {
      res.status(403).json({ error: "Operation requires an active business context" });
      return;
    }

    const runNext = () => {
      tenantContext.run(payload.businessId || null, () => {
        next();
      });
    };

    if (payload.businessId && !isSchemaVerified(payload.businessId)) {
      ensureBusinessSchemaTables(payload.businessId)
        .then(runNext)
        .catch(() => runNext());
      return;
    }

    runNext();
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
