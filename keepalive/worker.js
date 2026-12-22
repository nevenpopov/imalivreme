// Pings the API every few days so the free Supabase project is never paused for inactivity.
export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(ping(env));
  },
  async fetch(_req, env) {
    const r = await ping(env);
    return new Response(`health: ${r.status}`);
  },
};

async function ping(env) {
  const r = await fetch(`${env.API_BASE}/health`);
  console.log("health", r.status);
  return r;
}
