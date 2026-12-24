"use client";

import { REGEXP_ONLY_DIGITS } from "input-otp";
import { Copy, Download, KeyRound, ShieldCheck } from "lucide-react";
import { type FormEvent, useState } from "react";
import QRCode from "react-qr-code";
import { toast } from "sonner";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSeparator,
  InputOTPSlot,
} from "@/components/ui/input-otp";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { authClient } from "@/lib/auth-client";
import { downloadText } from "@/lib/csv";
import { userMessage } from "@/lib/errors";
import {
  backupCodesText,
  formatSetupKey,
  totpSetupKey,
  twoFactorAction,
} from "@/lib/two-factor";

export function SecurityCard() {
  // Offer a 2FA action only once the session has resolved: while it loads,
  // twoFactorEnabled reads false and Enable would replace an existing secret
  // (R4-02).
  const session = authClient.useSession();
  const action = twoFactorAction(session);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Security</CardTitle>
        <CardDescription>
          Password and two-factor authentication.
        </CardDescription>
      </CardHeader>
      <CardContent className="divide-y rounded-lg border">
        <Row
          icon={<KeyRound className="size-4 text-muted-foreground" />}
          title="Password"
          subtitle="Change your account password."
          action={<ChangePasswordDialog />}
        />
        <Row
          icon={<ShieldCheck className="size-4 text-muted-foreground" />}
          title="Two-factor authentication"
          subtitle={
            action === "loading"
              ? "Checking…"
              : action === "error"
                ? "Couldn't load your account's 2FA status."
                : action === "disable"
                  ? "Enabled — an authenticator code is required at sign-in."
                  : "Add a TOTP authenticator app for extra security."
          }
          badge={
            action === "loading" || action === "error"
              ? undefined
              : action === "disable"
                ? "On"
                : "Off"
          }
          action={
            action === "loading" ? (
              <Skeleton className="h-7 w-16" />
            ) : action === "error" ? (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  session.refetch().catch(() => {
                    toast.error("Still couldn't load your account. Try again.");
                  });
                }}
              >
                Retry
              </Button>
            ) : (
              <div className="flex items-center gap-2">
                {action === "disable" && <BackupCodesDialog />}
                <TwoFactorDialog enabled={action === "disable"} />
              </div>
            )
          }
        />
      </CardContent>
    </Card>
  );
}

function Row({
  icon,
  title,
  subtitle,
  badge,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle: string;
  badge?: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 p-4">
      <div className="flex min-w-0 items-start gap-3">
        <span className="mt-0.5">{icon}</span>
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-sm">{title}</span>
            {badge && (
              <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground text-xs">
                {badge}
              </span>
            )}
          </div>
          <p className="text-muted-foreground text-sm">{subtitle}</p>
        </div>
      </div>
      <div className="shrink-0">{action}</div>
    </div>
  );
}

function ChangePasswordDialog() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (next.length < 8) {
      toast.error("New password must be at least 8 characters.");
      return;
    }
    if (next !== confirm) {
      toast.error("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const res = await authClient.changePassword({
        currentPassword: current,
        newPassword: next,
        revokeOtherSessions: true,
      });
      if (res.error) {
        toast.error(res.error.message ?? "Failed to change password");
      } else {
        toast.success("Password updated");
        setOpen(false);
        setCurrent("");
        setNext("");
        setConfirm("");
      }
    } catch (err) {
      toast.error(userMessage(err, "Failed to change password"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
            Change
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Change password</DialogTitle>
          <DialogDescription>
            Other sessions will be signed out.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="cur-pw">Current password</Label>
            <Input
              id="cur-pw"
              type="password"
              autoComplete="current-password"
              value={current}
              onChange={(e) => setCurrent(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-pw">New password</Label>
            <Input
              id="new-pw"
              type="password"
              autoComplete="new-password"
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="confirm-pw">Confirm new password</Label>
            <Input
              id="confirm-pw"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="submit" disabled={busy}>
              {busy ? "Saving…" : "Update password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function TwoFactorDialog({ enabled }: { enabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [setup, setSetup] = useState<{
    totpURI: string;
    backupCodes: string[];
  } | null>(null);

  function reset() {
    setPassword("");
    setCode("");
    setSetup(null);
  }

  async function startEnable(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      // Enabling again would silently replace the secret and backup codes, so
      // re-check the server's view first and refuse if 2FA is already on
      // (R4-02).
      const fresh = await authClient.getSession({
        query: { disableCookieCache: true },
      });
      if (fresh.error || !fresh.data) {
        toast.error("Couldn't check your account. Try again.");
        return;
      }
      if (fresh.data.user.twoFactorEnabled) {
        toast.error("Two-factor is already on. Reload the page to manage it.");
        return;
      }
      const res = await authClient.twoFactor.enable({ password });
      if (res.error || !res.data) {
        toast.error(res.error?.message ?? "Failed to start setup");
      } else {
        setSetup({
          totpURI: res.data.totpURI,
          backupCodes: res.data.backupCodes,
        });
      }
    } catch (err) {
      toast.error(userMessage(err, "Failed to start setup"));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(value: string) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await authClient.twoFactor.verifyTotp({ code: value });
      if (res.error) {
        toast.error(res.error.message ?? "Invalid code");
        setCode("");
        setBusy(false);
      } else {
        // Enabling 2FA rotates the session; reload so the app adopts the new
        // session token cleanly instead of erroring on a stale one.
        window.location.reload();
      }
    } catch (err) {
      toast.error(userMessage(err, "Unexpected error"));
      setBusy(false);
    }
  }

  function verify(e: FormEvent) {
    e.preventDefault();
    submitCode(code);
  }

  async function disable(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await authClient.twoFactor.disable({ password });
      if (res.error) {
        toast.error(res.error.message ?? "Failed to disable");
        setBusy(false);
      } else {
        // Disabling also rotates the session — reload to adopt it cleanly.
        window.location.reload();
      }
    } catch (err) {
      toast.error(userMessage(err, "Unexpected error"));
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) reset();
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
            {enabled ? "Disable" : "Enable"}
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {enabled ? "Disable two-factor" : "Enable two-factor"}
          </DialogTitle>
          <DialogDescription>
            {enabled
              ? "Enter your password to turn off 2FA."
              : setup
                ? "Scan the QR with your authenticator (or enter the setup key), then enter a code."
                : "Confirm your password to begin setup."}
          </DialogDescription>
        </DialogHeader>

        {enabled ? (
          <form onSubmit={disable} className="space-y-4">
            <PasswordField value={password} onChange={setPassword} />
            <DialogFooter>
              <Button type="submit" variant="destructive" disabled={busy}>
                {busy ? "Disabling…" : "Disable 2FA"}
              </Button>
            </DialogFooter>
          </form>
        ) : setup ? (
          <form onSubmit={verify} className="space-y-4">
            <div className="flex justify-center rounded-lg border bg-white p-4">
              <QRCode value={setup.totpURI} size={160} />
            </div>
            <SetupKey totpURI={setup.totpURI} />
            <div className="space-y-1.5">
              <Label>Backup codes</Label>
              <BackupCodesList codes={setup.backupCodes} />
              <p className="text-muted-foreground text-xs">
                Save these somewhere safe — they let you sign in if you lose
                your device.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label>Authenticator code</Label>
              <div className="flex justify-center">
                <InputOTP
                  maxLength={6}
                  pattern={REGEXP_ONLY_DIGITS}
                  value={code}
                  onChange={setCode}
                  onComplete={submitCode}
                  disabled={busy}
                >
                  <InputOTPGroup>
                    <InputOTPSlot index={0} />
                    <InputOTPSlot index={1} />
                    <InputOTPSlot index={2} />
                  </InputOTPGroup>
                  <InputOTPSeparator />
                  <InputOTPGroup>
                    <InputOTPSlot index={3} />
                    <InputOTPSlot index={4} />
                    <InputOTPSlot index={5} />
                  </InputOTPGroup>
                </InputOTP>
              </div>
            </div>
            <DialogFooter>
              <Button type="submit" disabled={busy}>
                {busy ? "Verifying…" : "Verify & enable"}
              </Button>
            </DialogFooter>
          </form>
        ) : (
          <form onSubmit={startEnable} className="space-y-4">
            <PasswordField value={password} onChange={setPassword} />
            <DialogFooter>
              <Button type="submit" disabled={busy}>
                {busy ? "…" : "Continue"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

function PasswordField({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="confirm-password">Password</Label>
      <Input
        id="confirm-password"
        type="password"
        autoComplete="current-password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

async function copyText(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`${what} copied`);
  } catch {
    toast.error(`Couldn't copy the ${what.toLowerCase()}. Select it instead.`);
  }
}

// The secret behind the QR code, for an authenticator on the same phone that
// can't scan it (R4-15): typed by hand, or opened via the otpauth:// link.
function SetupKey({ totpURI }: { totpURI: string }) {
  const secret = totpSetupKey(totpURI);
  if (!secret) return null;
  return (
    <div className="space-y-1.5">
      <Label>Can&apos;t scan? Setup key</Label>
      <div className="flex items-center gap-2">
        <code className="flex-1 select-all break-all rounded-md border px-2 py-1.5 font-mono text-xs">
          {formatSetupKey(secret)}
        </code>
        <Button
          type="button"
          variant="outline"
          size="icon-sm"
          aria-label="Copy setup key"
          onClick={() => copyText(secret, "Setup key")}
        >
          <Copy className="size-4" />
        </Button>
      </div>
      <a
        href={totpURI}
        className={buttonVariants({ variant: "link", size: "sm" })}
      >
        Open in authenticator app
      </a>
    </div>
  );
}

function BackupCodesList({ codes }: { codes: string[] }) {
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-1.5 rounded-md border p-2 font-mono text-xs">
        {codes.map((c) => (
          <span key={c}>{c}</span>
        ))}
      </div>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => copyText(codes.join("\n"), "Backup codes")}
        >
          <Copy className="size-4" />
          Copy
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            downloadText(
              "gigfin-backup-codes.txt",
              backupCodesText(codes),
              "text/plain;charset=utf-8",
            )
          }
        >
          <Download className="size-4" />
          Download
        </Button>
      </div>
    </div>
  );
}

// Replace the backup codes behind a password prompt (R4-16). Better Auth
// stores them encrypted, so new ones are generated rather than shown again.
function BackupCodesDialog() {
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState<string[] | null>(null);

  async function regenerate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await authClient.twoFactor.generateBackupCodes({ password });
      if (res.error || !res.data) {
        toast.error(res.error?.message ?? "Failed to generate backup codes");
      } else {
        setCodes(res.data.backupCodes);
        setPassword("");
      }
    } catch (err) {
      toast.error(userMessage(err, "Failed to generate backup codes"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) {
          setPassword("");
          setCodes(null);
        }
      }}
    >
      <DialogTrigger
        render={
          <Button variant="outline" size="sm">
            Backup codes
          </Button>
        }
      />
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Regenerate backup codes</DialogTitle>
          <DialogDescription>
            {codes
              ? "Your new backup codes. The old ones no longer work."
              : "New codes replace your current ones, which stop working. Confirm your password to continue."}
          </DialogDescription>
        </DialogHeader>
        {codes ? (
          <div className="space-y-4">
            <BackupCodesList codes={codes} />
            <DialogFooter>
              <Button onClick={() => setOpen(false)}>Done</Button>
            </DialogFooter>
          </div>
        ) : (
          <form onSubmit={regenerate} className="space-y-4">
            <PasswordField value={password} onChange={setPassword} />
            <DialogFooter>
              <Button type="submit" disabled={busy}>
                {busy ? "Generating…" : "Regenerate codes"}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
