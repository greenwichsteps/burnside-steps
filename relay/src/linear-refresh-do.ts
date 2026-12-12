import type { DurableObjectState } from "@cloudflare/workers-types";
import type { Env } from "./types";
import { mintTenantId } from "./storage/types";
import { refreshLinearConnection, singleFlight } from "./linear-oauth";
import { oneAtATime, readSignInRequest, signInObjectName, storeLinearSignIn, SIGNIN_PATH, type SignInPointer } from "./linear-signin";

/**
 * One Durable Object per Linear connection (named `<tenant>:<id>`), so refreshing its
 * sign-in is serialized across every isolate. Linear retires a refresh token the moment it issues
 * the next, so two refreshes racing would have the loser refused and the connection wrongly marked
 * for reconnecting. A Durable Object lets another request in while it awaits a fetch, so the work
 * is also wrapped in `singleFlight`: a second request arriving mid-call shares the first's answer.
 *
 * Request: POST https://refresh/<tenantId>/<id>, both segments percent-encoded, with `?force=1`
 * to refresh a sign-in Linear refused though its record reads fresh. Answer: the JSON
 * RefreshOutcome. No token appears in a log line or in anything but that answer, which only the
 * Worker (never a browser) reads.
 *
 * The same class also stores one person's finished sign-ins, one at a time, in
 * an object named `signin:<tenantId>:<orgId>:<userId>` (see linear-signin.ts). Request: POST
 * https://refresh/signin with the JSON `{ tenantId, signIn }`. Answer: the JSON StoredSignIn. The
 * object's own storage keeps one value, under `signin`: the id of the connection it stored this
 * person's sign-in in last. Nothing that names the person, so deleting a tenant leaves nothing
 * personal behind here; findLinearSignIn confirms the id against the record before using it.
 */
export class LinearRefresh {
  constructor(private readonly state: DurableObjectState, private readonly env: Env) {}

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === SIGNIN_PATH) return this.storeSignIn(req);
    const parts = url.pathname.split("/").filter(Boolean);
    const force = url.searchParams.get("force") === "1";
    let tenantId: ReturnType<typeof mintTenantId>, id: string;
    try {
      if (parts.length !== 2) throw new Error("shape");
      tenantId = mintTenantId(decodeURIComponent(parts[0]!));
      id = decodeURIComponent(parts[1]!);
    } catch {
      return new Response(JSON.stringify({ error: "bad request" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    const outcome = await singleFlight(`${tenantId}:${id}`, () => refreshLinearConnection(this.env, tenantId, id, Date.now(), force));
    return new Response(JSON.stringify(outcome), { headers: { "Content-Type": "application/json" } });
  }

  private async storeSignIn(req: Request): Promise<Response> {
    let body: ReturnType<typeof readSignInRequest>;
    let tenantId: ReturnType<typeof mintTenantId>;
    try {
      body = readSignInRequest(await req.json());
      if (!body) throw new Error("shape");
      tenantId = mintTenantId(body.tenantId);
    } catch {
      return new Response(JSON.stringify({ error: "bad request" }), { status: 400, headers: { "Content-Type": "application/json" } });
    }
    const { signIn } = body;
    const storage = this.state.storage;
    const pointer: SignInPointer = {
      read: async () => { const v = await storage.get<string>("signin"); return typeof v === "string" ? v : undefined; },
      write: (id) => storage.put("signin", id),
    };
    // The object lets another request in while it awaits KV or Linear, so the work is queued too.
    const stored = await oneAtATime(signInObjectName(tenantId, signIn.oauth), () => storeLinearSignIn(this.env, tenantId, signIn, pointer));
    return new Response(JSON.stringify(stored), { headers: { "Content-Type": "application/json" } });
  }
}
