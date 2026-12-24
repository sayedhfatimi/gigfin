import { withSignedClientIp } from "@/lib/auth-client-ip";
import { handler } from "@/lib/auth-server";

// Proxies Better Auth to the Convex HTTP-actions site, stamping a signed client
// IP for the backend's rate limiter (see lib/auth-client-ip.ts). The IP comes
// only from the header the operator names in GIGFIN_CLIENT_IP_HEADER; read per
// request so a test or a restart with new env takes effect.
const stamp = (request: Request) =>
  withSignedClientIp(request, {
    headerName: process.env.GIGFIN_CLIENT_IP_HEADER,
    secret: process.env.BETTER_AUTH_SECRET,
  });

export async function GET(request: Request) {
  return handler.GET(await stamp(request));
}

export async function POST(request: Request) {
  return handler.POST(await stamp(request));
}
