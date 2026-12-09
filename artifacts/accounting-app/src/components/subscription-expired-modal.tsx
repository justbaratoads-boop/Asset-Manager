import { useState } from "react";
import { useAuth } from "@/lib/auth";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { CreditCard, Lock, LogOut, RefreshCw } from "lucide-react";

export function SubscriptionExpiredModal() {
  const { user, logout, refreshUser } = useAuth();
  const [gatewayNotice, setGatewayNotice] = useState(false);
  const [checking, setChecking] = useState(false);

  if (!user || user.role === "superadmin" || !user.subscriptionExpired) {
    return null;
  }

  const expiryText = user.expiresAt
    ? new Date(user.expiresAt).toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      })
    : "Expired";

  const handleRefresh = async () => {
    setChecking(true);
    try {
      await refreshUser();
    } finally {
      setChecking(false);
    }
  };

  return (
    <Dialog open={true} onOpenChange={() => {}}>
      <DialogContent
        hideCloseButton
        data-persistent-modal="true"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
        className="max-w-md w-[94vw] rounded-xl p-6"
      >
        <DialogHeader className="text-center sm:text-center space-y-3">
          <div className="mx-auto w-14 h-14 rounded-full bg-red-100 dark:bg-red-950/60 flex items-center justify-center text-red-600">
            <Lock className="h-7 w-7" />
          </div>
          <DialogTitle className="text-xl font-bold">Subscription Expired</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            Your subscription validity has ended. Please pay to renew your plan and continue using the service.
          </DialogDescription>
        </DialogHeader>

        <div className="rounded-lg border bg-muted/40 p-3.5 text-sm space-y-1.5 my-1">
          {user.businessName && (
            <div className="flex justify-between gap-2">
              <span className="text-muted-foreground">Business</span>
              <span className="font-semibold text-right">{user.businessName}</span>
            </div>
          )}
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Account</span>
            <span className="font-medium text-right truncate">{user.email}</span>
          </div>
          <div className="flex justify-between gap-2">
            <span className="text-muted-foreground">Expired On</span>
            <span className="font-semibold text-red-600">{expiryText}</span>
          </div>
        </div>

        {gatewayNotice && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/40 px-3.5 py-2.5 text-xs text-amber-800 dark:text-amber-300">
            Online payment gateway integration is coming soon. Please contact the administrator to renew your subscription and extend your validity date.
          </div>
        )}

        <div className="flex flex-col gap-2.5 mt-2">
          <Button
            type="button"
            className="w-full gap-2"
            onClick={() => setGatewayNotice(true)}
          >
            <CreditCard className="h-4 w-4" />
            Pay to Continue Using Service
          </Button>

          <Button
            type="button"
            variant="outline"
            className="w-full gap-2"
            onClick={handleRefresh}
            disabled={checking}
          >
            <RefreshCw className={`h-4 w-4 ${checking ? "animate-spin" : ""}`} />
            {checking ? "Checking status..." : "Refresh Subscription Status"}
          </Button>

          <Button
            type="button"
            variant="ghost"
            className="w-full gap-2 text-muted-foreground"
            onClick={logout}
          >
            <LogOut className="h-4 w-4" />
            Sign Out
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
