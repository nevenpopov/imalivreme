// Има ли време? – API (Supabase Edge Function "api").
//
// Visitor:  POST /ask            -> creates a question, pushes to the admin
//           GET  /ask/:id        -> status (the page polls this)
// Admin:    POST /admin/login    -> { token }  (send it back as x-admin-token)
//           GET  /admin/me, GET /admin/questions, POST /admin/subscribe, POST /admin/test-push
//           POST /answer         -> { id, answer: "yes"|"no", token? }  (admin token OR per-question token)
// Other:    GET  /health         -> touches the DB (used by the keep-alive cron)

import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const env = (k: string, d = "") => Deno.env.get(k) ?? d;

const ADMIN_PASSWORD = env("ADMIN_PASSWORD");
const SECRET_KEY = env("SECRET_KEY");
const VAPID_PUBLIC_KEY = env("VAPID_PUBLIC_KEY");
const VAPID_PRIVATE_KEY = env("VAPID_PRIVATE_KEY");
const VAPID_SUBJECT = env("VAPID_SUBJECT", "https://imalivreme.com");
const QUESTION_TTL = Number(env("QUESTION_TTL", "600")); // seconds
const RATE_LIMIT_PER_HOUR = Number(env("RATE_LIMIT_PER_HOUR", "10"));
const ALLOWED_ORIGINS = env("ALLOWED_ORIGINS", "*").split(",").map((s) => s.trim());

const ANSWER_TEXT: Record<string, string> = { yes: "Има време", no: "Няма време" };

const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false },
});

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
}

// ------------------------------------------------------------------ helpers
type Row = { id: string; created_at: string; answer: string | null; answered_at: string | null };

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

const enc = new TextEncoder();
const hmacKey = SECRET_KEY
  ? crypto.subtle.importKey("raw", enc.encode(SECRET_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  : null;

async function hmac(msg: string): Promise<string> {
  if (!hmacKey) throw new HttpError(500, "SECRET_KEY is not set");
  const sig = await crypto.subtle.sign("HMAC", await hmacKey, enc.encode(msg));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

const adminToken = () => hmac(`admin:${ADMIN_PASSWORD}`);
const answerToken = (id: string) => hmac(`answer:${id}`);

async function requireAdmin(req: Request) {
  const tok = req.headers.get("x-admin-token") ?? "";
  if (!ADMIN_PASSWORD || !tok || !safeEqual(tok, await adminToken())) {
    throw new HttpError(401, "Не си влязъл.");
  }
}

const secs = (ts: string | null) => (ts ? Date.parse(ts) / 1000 : null);

function statusOf(r: Row): "answered" | "expired" | "pending" {
  if (r.answer) return "answered";
  if (Date.now() / 1000 - secs(r.created_at)! > QUESTION_TTL) return "expired";
  return "pending";
}

function pub(r: Row) {
  return {
    id: r.id,
    status: statusOf(r),
    answer: r.answer,
    text: r.answer ? ANSWER_TEXT[r.answer] : null,
    created_at: secs(r.created_at),
    answered_at: secs(r.answered_at),
  };
}

function check<T>(res: { data: T; error: { message: string } | null }): T {
  if (res.error) throw new HttpError(500, res.error.message);
  return res.data;
}

async function getQuestion(id: string): Promise<Row | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return check(await db.from("questions").select("*").eq("id", id).maybeSingle()) as Row | null;
}

async function sendPushAll(payload: Record<string, unknown>): Promise<number> {
  const subs = check(await db.from("push_subscriptions").select("endpoint, data")) as {
    endpoint: string;
    data: webpush.PushSubscription;
  }[];
  const body = JSON.stringify(payload);
  const results = await Promise.all(subs.map(async (s) => {
    try {
      // web-push builds the encrypted, VAPID-signed request; Deno's fetch sends it.
      const d = webpush.generateRequestDetails(s.data, body, { TTL: QUESTION_TTL, urgency: "high" });
      const r = await fetch(d.endpoint, {
        method: d.method,
        headers: d.headers as Record<string, string>,
        body: d.body,
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) return 1;
      if (r.status === 404 || r.status === 410) {
        console.log("Removing expired push subscription");
        await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
      } else {
        console.warn("Push failed", r.status, await r.text());
      }
    } catch (e) {
      console.warn("Push failed", e);
    }
    return 0;
  }));
  return results.reduce((a: number, b: number) => a + b, 0);
}

function background(p: Promise<unknown>) {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p);
  else p.catch((e) => console.warn(e));
}

async function clientIpHash(req: Request): Promise<string> {
  const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() ||
    req.headers.get("cf-connecting-ip") || "unknown";
  return (await hmac(`ip:${ip}`)).slice(0, 32);
}

async function json<T>(req: Request): Promise<T> {
  try { return await req.json(); } catch { throw new HttpError(400, "Невалидни данни."); }
}

// ------------------------------------------------------------------ routes
async function route(req: Request, path: string): Promise<unknown> {
  const m = req.method;

  if (m === "GET" && path === "/health") {
    check(await db.from("questions").select("id").limit(1));
    return { ok: true };
  }

  if (m === "POST" && path === "/ask") {
    const ip = await clientIpHash(req);
    const now = Date.now();

    // One open question per visitor: return it instead of pushing again.
    const open = check(
      await db.from("questions").select("*").eq("ip_hash", ip).is("answer", null)
        .gt("created_at", new Date(now - QUESTION_TTL * 1000).toISOString())
        .order("created_at", { ascending: false }).limit(1),
    ) as Row[];
    if (open.length) return pub(open[0]);

    const { count, error } = await db.from("questions").select("id", { count: "exact", head: true })
      .eq("ip_hash", ip).gt("created_at", new Date(now - 3600_000).toISOString());
    if (error) throw new HttpError(500, error.message);
    if ((count ?? 0) >= RATE_LIMIT_PER_HOUR) {
      throw new HttpError(429, "Твърде много въпроси. Опитай пак по-късно.");
    }

    const row = check(await db.from("questions").insert({ ip_hash: ip }).select().single()) as Row;
    background(sendPushAll({
      id: row.id,
      token: await answerToken(row.id),
      title: "Има ли време?",
      body: "Някой пита дали има време.",
    }));
    return pub(row);
  }

  const ask = path.match(/^\/ask\/([^/]+)$/);
  if (m === "GET" && ask) {
    const row = await getQuestion(ask[1]);
    if (!row) throw new HttpError(404, "Няма такъв въпрос.");
    return pub(row);
  }

  if (m === "POST" && path === "/admin/login") {
    const { password } = await json<{ password?: string }>(req);
    if (!ADMIN_PASSWORD || typeof password !== "string" || !safeEqual(password, ADMIN_PASSWORD)) {
      await new Promise((r) => setTimeout(r, 1000)); // slow down brute force
      throw new HttpError(401, "Грешна парола.");
    }
    return { token: await adminToken() };
  }

  if (m === "GET" && path === "/admin/me") {
    await requireAdmin(req);
    const { count } = await db.from("push_subscriptions").select("endpoint", { count: "exact", head: true });
    return { ok: true, vapidPublicKey: VAPID_PUBLIC_KEY, subscriptions: count ?? 0 };
  }

  if (m === "POST" && path === "/admin/subscribe") {
    await requireAdmin(req);
    const { subscription: sub } = await json<{ subscription?: { endpoint?: string; keys?: unknown } }>(req);
    if (!sub?.endpoint || !sub.keys) throw new HttpError(400, "Невалиден абонамент.");
    check(await db.from("push_subscriptions").upsert({ endpoint: sub.endpoint, data: sub }));
    return { ok: true };
  }

  if (m === "POST" && path === "/admin/test-push") {
    await requireAdmin(req);
    return { sent: await sendPushAll({ title: "Тест", body: "Известията работят ✅" }) };
  }

  if (m === "GET" && path === "/admin/questions") {
    await requireAdmin(req);
    const rows = check(
      await db.from("questions").select("*").order("created_at", { ascending: false }).limit(50),
    ) as Row[];
    const items = rows.map(pub);
    const pending = await Promise.all(
      items.filter((i) => i.status === "pending").map(async (i) => ({ ...i, token: await answerToken(i.id) })),
    );
    return { pending, history: items.filter((i) => i.status !== "pending").slice(0, 15) };
  }

  if (m === "POST" && path === "/answer") {
    const body = await json<{ id?: string; answer?: string; token?: string }>(req);
    const id = body.id ?? "";
    if (!body.answer || !(body.answer in ANSWER_TEXT)) {
      throw new HttpError(400, "Отговорът трябва да е 'yes' или 'no'.");
    }
    // Either the admin token, or the per-question token from the notification.
    if (!(body.token && safeEqual(body.token, await answerToken(id)))) await requireAdmin(req);

    const row = await getQuestion(id);
    if (!row) throw new HttpError(404, "Няма такъв въпрос.");
    const st = statusOf(row);
    if (st === "expired") throw new HttpError(410, "Въпросът е изтекъл.");
    if (st === "pending") {
      check(await db.from("questions").update({ answer: body.answer, answered_at: new Date().toISOString() })
        .eq("id", id).is("answer", null));
    }
    return pub((await getQuestion(id))!);
  }

  throw new HttpError(404, "Not found");
}

Deno.serve(async (req) => {
  const origin = req.headers.get("origin") ?? "";
  const allow = ALLOWED_ORIGINS.includes("*") ? "*" : (ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0]);
  const cors = {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "content-type, x-admin-token, authorization, apikey, x-client-info",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

  // URL looks like /api/ask or /functions/v1/api/ask depending on the environment.
  const path = new URL(req.url).pathname.replace(/^.*?\/api(?=\/|$)/, "") || "/";
  try {
    const data = await route(req, path);
    return Response.json(data, { headers: { ...cors, "Cache-Control": "no-store" } });
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status === 500) console.error(e);
    const detail = e instanceof HttpError ? e.message : "Server error";
    return Response.json({ detail }, { status, headers: cors });
  }
});
