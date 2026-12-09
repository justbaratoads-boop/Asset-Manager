import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { customFetch } from "@workspace/api-client-react";
import { useAuth } from "@/lib/auth";
import { useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardHeader, CardTitle, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { Label } from "@/components/ui/label";
import {
  Building2,
  CalendarClock,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Plus,
  Search,
  ShieldAlert,
  Trash2,
  Users,
  XCircle,
} from "lucide-react";

interface BusinessUser {
  id: number;
  name: string;
  email: string;
  role: string;
  phone?: string | null;
  isActive: boolean;
  createdAt: string;
}

interface BusinessAccount {
  id: number;
  name: string;
  adminEmail: string;
  adminName?: string;
  phone?: string | null;
  userCount?: number;
  users?: BusinessUser[];
  isActive: boolean;
  expiresAt?: string | null;
  isExpired?: boolean;
  createdAt: string;
  updatedAt?: string;
}

function toIstDateInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function addDaysIstInput(days: number): string {
  const now = new Date();
  now.setDate(now.getDate() + days);
  return now.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
}

function formatSignupDate(iso: string | null | undefined): string {
  if (!iso) return "-";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "-";
  return d.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function formatExpiryDate(iso: string | null | undefined): string {
  if (!iso) return "No Expiry";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "No Expiry";
  return d.toLocaleDateString("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });
}

function getAccountStatus(b: BusinessAccount): {
  key: "active" | "expiring" | "expired" | "disabled";
  label: string;
  badgeClass: string;
} {
  if (!b.isActive) {
    return { key: "disabled", label: "Disabled", badgeClass: "bg-slate-100 text-slate-700 border-slate-300" };
  }
  if (b.isExpired) {
    return { key: "expired", label: "Expired", badgeClass: "bg-red-100 text-red-700 border-red-300" };
  }
  if (b.expiresAt) {
    const msLeft = new Date(b.expiresAt).getTime() - Date.now();
    const daysLeft = msLeft / (1000 * 60 * 60 * 24);
    if (daysLeft <= 7) {
      return {
        key: "expiring",
        label: `Expiring (${Math.max(1, Math.ceil(daysLeft))}d)`,
        badgeClass: "bg-amber-100 text-amber-800 border-amber-300",
      };
    }
  }
  return { key: "active", label: "Active", badgeClass: "bg-emerald-100 text-emerald-700 border-emerald-300" };
}

export default function SuperAdminDashboard() {
  const { user } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const isSuperadmin = user?.role === "superadmin";

  useEffect(() => {
    if (user && !isSuperadmin) {
      setLocation("/");
    }
  }, [user, isSuperadmin, setLocation]);

  const { data: businesses = [], isLoading } = useQuery<BusinessAccount[]>({
    queryKey: ["/api/superadmin/businesses"],
    queryFn: () => customFetch<BusinessAccount[]>("/api/superadmin/businesses"),
    enabled: isSuperadmin,
  });

  // Filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "active" | "expired" | "disabled">("all");

  // Create business modal
  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState("");
  const [adminName, setAdminName] = useState("");
  const [adminEmail, setAdminEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [createExpiry, setCreateExpiry] = useState("");

  // Edit expiry / status modal
  const [expiryTarget, setExpiryTarget] = useState<BusinessAccount | null>(null);
  const [editExpiryDate, setEditExpiryDate] = useState("");
  const [editIsActive, setEditIsActive] = useState(true);

  // Reset password modal
  const [resetTarget, setResetTarget] = useState<BusinessAccount | null>(null);
  const [resetUserId, setResetUserId] = useState<string>("");
  const [newPassword, setNewPassword] = useState("");
  const [showNewPassword, setShowNewPassword] = useState(false);

  // Delete confirmation modal
  const [deleteTarget, setDeleteTarget] = useState<BusinessAccount | null>(null);

  const createBusiness = useMutation({
    mutationFn: (data: any) =>
      customFetch("/api/superadmin/businesses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }),
    onSuccess: () => {
      toast({ title: "Business account created" });
      queryClient.invalidateQueries({ queryKey: ["/api/superadmin/businesses"] });
      setCreateOpen(false);
      setName("");
      setAdminName("");
      setAdminEmail("");
      setPhone("");
      setAdminPassword("");
      setCreateExpiry("");
    },
    onError: (err: any) => {
      toast({
        title: "Error creating business",
        description: err?.data?.error || err?.message || "Failed to create business",
        variant: "destructive",
      });
    },
  });

  const updateBusiness = useMutation({
    mutationFn: ({ id, payload }: { id: number; payload: any }) =>
      customFetch(`/api/superadmin/businesses/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      }),
    onSuccess: () => {
      toast({ title: "Account settings updated" });
      queryClient.invalidateQueries({ queryKey: ["/api/superadmin/businesses"] });
      setExpiryTarget(null);
    },
    onError: (err: any) => {
      toast({
        title: "Failed to update account",
        description: err?.data?.error || err?.message,
        variant: "destructive",
      });
    },
  });

  const resetPasswordMutation = useMutation({
    mutationFn: ({ id, password, userId }: { id: number; password: string; userId?: number }) =>
      customFetch(`/api/superadmin/businesses/${id}/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ newPassword: password, userId }),
      }),
    onSuccess: () => {
      toast({ title: "Password reset successfully" });
      setResetTarget(null);
      setNewPassword("");
    },
    onError: (err: any) => {
      toast({
        title: "Failed to reset password",
        description: err?.data?.error || err?.message,
        variant: "destructive",
      });
    },
  });

  const deleteBusinessMutation = useMutation({
    mutationFn: (id: number) =>
      customFetch(`/api/superadmin/businesses/${id}`, {
        method: "DELETE",
      }),
    onSuccess: () => {
      toast({ title: "Account permanently deleted" });
      queryClient.invalidateQueries({ queryKey: ["/api/superadmin/businesses"] });
      setDeleteTarget(null);
    },
    onError: (err: any) => {
      toast({
        title: "Failed to delete account",
        description: err?.data?.error || err?.message,
        variant: "destructive",
      });
    },
  });

  const stats = useMemo(() => {
    let active = 0;
    let expired = 0;
    let disabled = 0;
    for (const b of businesses) {
      if (!b.isActive) disabled++;
      else if (b.isExpired) expired++;
      else active++;
    }
    return { total: businesses.length, active, expired, disabled };
  }, [businesses]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return businesses.filter((b) => {
      const st = getAccountStatus(b);
      if (statusFilter === "active" && st.key !== "active" && st.key !== "expiring") return false;
      if (statusFilter === "expired" && st.key !== "expired") return false;
      if (statusFilter === "disabled" && st.key !== "disabled") return false;
      if (!q) return true;
      if (!isSuperadmin) {
    return null;
  }

  return (
        b.name.toLowerCase().includes(q) ||
        b.adminEmail.toLowerCase().includes(q) ||
        (b.adminName || "").toLowerCase().includes(q) ||
        (b.phone || "").toLowerCase().includes(q) ||
        String(b.id) === q
      );
    });
  }, [businesses, search, statusFilter]);

  const openExpiryModal = (b: BusinessAccount) => {
    setExpiryTarget(b);
    setEditExpiryDate(toIstDateInput(b.expiresAt));
    setEditIsActive(b.isActive);
  };

  const openResetModal = (b: BusinessAccount) => {
    setResetTarget(b);
    const primary = b.users?.find((u) => u.email === b.adminEmail) || b.users?.[0];
    setResetUserId(primary ? String(primary.id) : "");
    setNewPassword("");
    setShowNewPassword(false);
  };

  const generatePassword = () => {
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789@#";
    let pwd = "";
    for (let i = 0; i < 10; i++) pwd += chars[Math.floor(Math.random() * chars.length)];
    setNewPassword(pwd);
    setShowNewPassword(true);
  };

  if (!isSuperadmin) {
    return null;
  }

  return (
    <div className="space-y-6 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Superadmin Console</h1>
          <p className="text-sm text-muted-foreground">
            Manage signed-up accounts, subscription expiry dates, passwords, and tenant workspaces.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)} className="gap-2 self-start sm:self-auto">
          <Plus className="h-4 w-4" />
          New Account
        </Button>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Total Accounts</p>
              <p className="text-2xl font-bold mt-1">{stats.total}</p>
            </div>
            <Building2 className="h-8 w-8 text-primary/70" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Active</p>
              <p className="text-2xl font-bold mt-1 text-emerald-600">{stats.active}</p>
            </div>
            <CheckCircle2 className="h-8 w-8 text-emerald-500/80" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Expired</p>
              <p className="text-2xl font-bold mt-1 text-red-600">{stats.expired}</p>
            </div>
            <ShieldAlert className="h-8 w-8 text-red-500/80" />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4 flex items-center justify-between">
            <div>
              <p className="text-xs text-muted-foreground uppercase tracking-wide">Disabled</p>
              <p className="text-2xl font-bold mt-1 text-slate-600">{stats.disabled}</p>
            </div>
            <XCircle className="h-8 w-8 text-slate-400" />
          </CardContent>
        </Card>
      </div>

      {/* Filters */}
      <Card>
        <CardContent className="p-3 sm:p-4 flex flex-col sm:flex-row gap-3 sm:items-center justify-between">
          <div className="relative flex-1 max-w-md">
            <Search className="h-4 w-4 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
            <Input
              placeholder="Search by business, email, name, phone, or ID..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-9"
            />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {(["all", "active", "expired", "disabled"] as const).map((st) => (
              <Button
                key={st}
                size="sm"
                variant={statusFilter === st ? "default" : "outline"}
                onClick={() => setStatusFilter(st)}
                className="capitalize text-xs h-8"
              >
                {st}
              </Button>
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Accounts Table / Cards */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Signed-Up Accounts ({filtered.length})</CardTitle>
        </CardHeader>
        <CardContent className="p-0">
          {isLoading ? (
            <p className="text-center text-muted-foreground py-10">Loading accounts...</p>
          ) : filtered.length === 0 ? (
            <p className="text-center text-muted-foreground py-10">No matching accounts found</p>
          ) : (
            <>
              {/* Mobile view (< md) */}
              <div className="md:hidden divide-y">
                {filtered.map((b) => {
                  const st = getAccountStatus(b);
                  if (!isSuperadmin) {
    return null;
  }

  return (
                    <div key={b.id} className="p-4 space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-mono text-xs text-muted-foreground">#{b.id}</span>
                            <h3 className="font-semibold truncate">{b.name}</h3>
                          </div>
                          <p className="text-xs text-muted-foreground truncate mt-0.5">
                            {b.adminName || "Admin"} · {b.adminEmail}
                          </p>
                          {b.phone && <p className="text-xs text-muted-foreground">{b.phone}</p>}
                        </div>
                        <Badge variant="outline" className={`shrink-0 text-[11px] ${st.badgeClass}`}>
                          {st.label}
                        </Badge>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-xs bg-muted/40 rounded-lg p-2.5">
                        <div>
                          <p className="text-muted-foreground">Signed Up</p>
                          <p className="font-medium mt-0.5">{formatSignupDate(b.createdAt)}</p>
                        </div>
                        <div>
                          <p className="text-muted-foreground">Expiry Date</p>
                          <p className={`font-medium mt-0.5 ${b.isExpired ? "text-red-600" : ""}`}>
                            {formatExpiryDate(b.expiresAt)}
                          </p>
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-2">
                        <Button size="sm" variant="outline" className="h-8 text-xs gap-1 flex-1" onClick={() => openExpiryModal(b)}>
                          <CalendarClock className="h-3.5 w-3.5" />
                          Expiry
                        </Button>
                        <Button size="sm" variant="outline" className="h-8 text-xs gap-1 flex-1" onClick={() => openResetModal(b)}>
                          <KeyRound className="h-3.5 w-3.5" />
                          Password
                        </Button>
                        <Button
                          size="sm"
                          variant="outline"
                          className="h-8 text-xs gap-1 text-red-600 hover:text-red-700 hover:bg-red-50"
                          onClick={() => setDeleteTarget(b)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Desktop view (>= md) */}
              <div className="hidden md:block overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-16">ID</TableHead>
                      <TableHead>Business &amp; Owner</TableHead>
                      <TableHead>Signed Up</TableHead>
                      <TableHead>Expiry Date</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-center">Users</TableHead>
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filtered.map((b) => {
                      const st = getAccountStatus(b);
                      if (!isSuperadmin) {
    return null;
  }

  return (
                        <TableRow key={b.id}>
                          <TableCell className="font-mono text-xs text-muted-foreground">#{b.id}</TableCell>
                          <TableCell>
                            <div className="font-semibold">{b.name}</div>
                            <div className="text-xs text-muted-foreground">
                              {b.adminName || "Admin"} · {b.adminEmail}
                              {b.phone ? ` · ${b.phone}` : ""}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs whitespace-nowrap">{formatSignupDate(b.createdAt)}</TableCell>
                          <TableCell className={`text-xs font-medium whitespace-nowrap ${b.isExpired ? "text-red-600" : ""}`}>
                            {formatExpiryDate(b.expiresAt)}
                          </TableCell>
                          <TableCell>
                            <Badge variant="outline" className={`text-xs ${st.badgeClass}`}>
                              {st.label}
                            </Badge>
                          </TableCell>
                          <TableCell className="text-center">
                            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                              <Users className="h-3.5 w-3.5" />
                              {b.userCount ?? b.users?.length ?? 1}
                            </span>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex items-center justify-end gap-1.5">
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs gap-1"
                                onClick={() => openExpiryModal(b)}
                              >
                                <CalendarClock className="h-3.5 w-3.5" />
                                Expiry
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs gap-1"
                                onClick={() => openResetModal(b)}
                              >
                                <KeyRound className="h-3.5 w-3.5" />
                                Reset Pwd
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-8 text-xs text-red-600 hover:text-red-700 hover:bg-red-50"
                                onClick={() => setDeleteTarget(b)}
                                title="Delete Account"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            </>
          )}
        </CardContent>
      </Card>

      {/* Create Business Account Dialog */}
      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Create Business Account</DialogTitle>
            <DialogDescription>Provision a new isolated business workspace and admin login.</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              createBusiness.mutate({
                name,
                adminName: adminName || "Admin",
                adminEmail,
                phone: phone || null,
                adminPassword,
                expiresAt: createExpiry || null,
              });
            }}
            className="space-y-3.5"
          >
            <div className="space-y-1">
              <Label>Business Name *</Label>
              <Input value={name} onChange={(e) => setName(e.target.value)} required placeholder="Acme Enterprises" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Owner / Admin Name</Label>
                <Input value={adminName} onChange={(e) => setAdminName(e.target.value)} placeholder="Admin" />
              </div>
              <div className="space-y-1">
                <Label>Phone</Label>
                <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+91 98765 43210" />
              </div>
            </div>
            <div className="space-y-1">
              <Label>Admin Email *</Label>
              <Input type="email" value={adminEmail} onChange={(e) => setAdminEmail(e.target.value)} required placeholder="owner@company.com" />
            </div>
            <div className="space-y-1">
              <Label>Admin Password *</Label>
              <Input type="password" value={adminPassword} onChange={(e) => setAdminPassword(e.target.value)} required minLength={6} placeholder="Min 6 characters" />
            </div>
            <div className="space-y-1">
              <Label>Expiry Date <span className="text-xs text-muted-foreground font-normal">(optional)</span></Label>
              <Input type="date" value={createExpiry} onChange={(e) => setCreateExpiry(e.target.value)} />
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Button type="button" size="sm" variant="outline" className="h-6 text-[11px] px-2" onClick={() => setCreateExpiry(addDaysIstInput(7))}>+7 Days</Button>
                <Button type="button" size="sm" variant="outline" className="h-6 text-[11px] px-2" onClick={() => setCreateExpiry(addDaysIstInput(30))}>+1 Month</Button>
                <Button type="button" size="sm" variant="outline" className="h-6 text-[11px] px-2" onClick={() => setCreateExpiry(addDaysIstInput(365))}>+1 Year</Button>
                {createExpiry && (
                  <Button type="button" size="sm" variant="ghost" className="h-6 text-[11px] px-2" onClick={() => setCreateExpiry("")}>Clear</Button>
                )}
              </div>
            </div>
            <DialogFooter className="pt-2">
              <Button type="button" variant="outline" onClick={() => setCreateOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={createBusiness.isPending}>
                {createBusiness.isPending ? "Creating..." : "Create Account"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Set Expiry Date & Status Dialog */}
      <Dialog open={!!expiryTarget} onOpenChange={(v) => !v && setExpiryTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Manage Expiry &amp; Status</DialogTitle>
            <DialogDescription>
              {expiryTarget?.name} ({expiryTarget?.adminEmail})
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-1">
            <div className="flex items-center justify-between rounded-lg border p-3">
              <div>
                <p className="text-sm font-medium">Account Active</p>
                <p className="text-xs text-muted-foreground">Disable to block login completely</p>
              </div>
              <Switch checked={editIsActive} onCheckedChange={setEditIsActive} />
            </div>

            <div className="space-y-1.5">
              <Label>Subscription Expiry Date</Label>
              <Input
                type="date"
                value={editExpiryDate}
                onChange={(e) => setEditExpiryDate(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">
                Account expires at 12:00 AM IST on this date and will display a persistent payment popup until extended.
              </p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs px-2.5" onClick={() => setEditExpiryDate(addDaysIstInput(0))}>
                  Expire Today
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs px-2.5" onClick={() => setEditExpiryDate(addDaysIstInput(7))}>
                  +7 Days
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs px-2.5" onClick={() => setEditExpiryDate(addDaysIstInput(30))}>
                  +1 Month
                </Button>
                <Button type="button" size="sm" variant="outline" className="h-7 text-xs px-2.5" onClick={() => setEditExpiryDate(addDaysIstInput(365))}>
                  +1 Year
                </Button>
                <Button type="button" size="sm" variant="ghost" className="h-7 text-xs px-2.5" onClick={() => setEditExpiryDate("")}>
                  No Expiry
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setExpiryTarget(null)}>Cancel</Button>
            <Button
              disabled={updateBusiness.isPending}
              onClick={() => {
                if (!expiryTarget) return;
                updateBusiness.mutate({
                  id: expiryTarget.id,
                  payload: {
                    isActive: editIsActive,
                    expiresAt: editExpiryDate || null,
                  },
                });
              }}
            >
              {updateBusiness.isPending ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Reset Password Dialog */}
      <Dialog open={!!resetTarget} onOpenChange={(v) => !v && setResetTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Reset Account Password</DialogTitle>
            <DialogDescription>
              Set a new password for {resetTarget?.name}.
            </DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!resetTarget) return;
              resetPasswordMutation.mutate({
                id: resetTarget.id,
                password: newPassword,
                userId: resetUserId ? Number(resetUserId) : undefined,
              });
            }}
            className="space-y-4 py-1"
          >
            {resetTarget?.users && resetTarget.users.length > 0 && (
              <div className="space-y-1.5">
                <Label>User Account</Label>
                <Select value={resetUserId} onValueChange={setResetUserId}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select user" />
                  </SelectTrigger>
                  <SelectContent>
                    {resetTarget.users.map((u) => (
                      <SelectItem key={u.id} value={String(u.id)}>
                        {u.name} ({u.email}) — {u.role}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label>New Password *</Label>
                <Button type="button" variant="ghost" size="sm" className="h-6 text-xs px-2" onClick={generatePassword}>
                  Generate
                </Button>
              </div>
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <Input
                    type={showNewPassword ? "text" : "password"}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    required
                    minLength={6}
                    placeholder="Minimum 6 characters"
                    className="pr-10"
                  />
                  <button
                    type="button"
                    onClick={() => setShowNewPassword((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                    tabIndex={-1}
                  >
                    {showNewPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {newPassword && (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    onClick={() => {
                      navigator.clipboard?.writeText(newPassword);
                      toast({ title: "Password copied to clipboard" });
                    }}
                    title="Copy password"
                  >
                    <Copy className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setResetTarget(null)}>Cancel</Button>
              <Button type="submit" disabled={resetPasswordMutation.isPending}>
                {resetPasswordMutation.isPending ? "Updating..." : "Reset Password"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* Delete Account Confirmation Dialog */}
      <Dialog open={!!deleteTarget} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="text-red-600">Delete Business Account</DialogTitle>
            <DialogDescription>
              Are you sure you want to permanently delete <strong>{deleteTarget?.name}</strong> ({deleteTarget?.adminEmail})?
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-700 dark:text-red-300">
            This will permanently delete all users, invoices, ledgers, stock items, reports, and the tenant database schema for this account. This action cannot be undone.
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteTarget(null)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={deleteBusinessMutation.isPending}
              onClick={() => deleteTarget && deleteBusinessMutation.mutate(deleteTarget.id)}
            >
              {deleteBusinessMutation.isPending ? "Deleting..." : "Delete Permanently"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
