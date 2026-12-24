"use client";

import { ConvexBetterAuthProvider } from "@convex-dev/better-auth/react";
import { ConvexReactClient } from "convex/react";
import { ThemeProvider } from "next-themes";
import { useState } from "react";
import { Toaster } from "sonner";
import { ParticleBackground } from "@/components/effects/particle-background";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { authClient } from "@/lib/auth-client";
import { checkConvexUrl } from "@/lib/convex-url";

export function Providers({
  children,
  convexUrl,
}: {
  children: React.ReactNode;
  convexUrl: string;
}) {
  // Created once; URL is provided at runtime by the server layout so a single
  // built image works against any self-hosted Convex backend. Without a usable
  // URL the client would throw during render, so the operator gets an
  // explicit configuration page instead (R3-22).
  const check = checkConvexUrl(convexUrl);
  const [convex] = useState(() =>
    check.ok ? new ConvexReactClient(check.url) : null,
  );

  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {convex ? (
        <ConvexBetterAuthProvider client={convex} authClient={authClient}>
          <ParticleBackground />
          <div className="relative z-10">{children}</div>
          <Toaster richColors closeButton />
        </ConvexBetterAuthProvider>
      ) : (
        <ConfigurationError problem={check.ok ? "" : check.problem} />
      )}
    </ThemeProvider>
  );
}

function ConfigurationError({ problem }: { problem: string }) {
  return (
    <main className="flex min-h-dvh items-center justify-center p-6">
      <Card className="max-w-lg">
        <CardHeader>
          <CardTitle>GigFin isn&apos;t configured yet</CardTitle>
          <CardDescription>{problem}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            Set <code>CONVEX_PUBLIC_URL</code> (or{" "}
            <code>NEXT_PUBLIC_CONVEX_URL</code>) to the address browsers use to
            reach your Convex backend, for example{" "}
            <code>http://192.168.1.10:3210</code>, then restart GigFin.
          </p>
          <p className="text-muted-foreground">
            This page is shown to everyone until the URL is set.
          </p>
        </CardContent>
      </Card>
    </main>
  );
}
