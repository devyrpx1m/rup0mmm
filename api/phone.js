const KEY = "phone:status";
const TTL_SECONDS = 600; // auto-expire after 10 minutes of no updates

function getRedisConfig() {
  const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

function clean(val, max = 120) {
  return String(val ?? "").replace(/[\r\n\t]+/g, " ").trim().slice(0, max);
}

async function redisGet(cfg) {
  const r = await fetch(`${cfg.url}/get/${encodeURIComponent(KEY)}`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
  });
  if (!r.ok) throw new Error(`Redis GET failed: ${r.status}`);
  const data = await r.json();
  if (!data?.result) return null;
  return typeof data.result === "string" ? JSON.parse(data.result) : data.result;
}

async function redisSet(cfg, value) {
  const payload = JSON.stringify(value);
  const r = await fetch(
    `${cfg.url}/set/${encodeURIComponent(KEY)}/${encodeURIComponent(payload)}?EX=${TTL_SECONDS}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${cfg.token}` },
    }
  );
  if (!r.ok) throw new Error(`Redis SET failed: ${r.status}`);
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Type", "application/json; charset=utf-8");

  const cfg = getRedisConfig();
  if (!cfg) {
    if (req.method === "GET") return res.status(200).json({ active: false });
    return res.status(503).json({ error: "Redis env vars not configured" });
  }

  if (req.method === "GET") {
    try {
      const status = await redisGet(cfg);
      if (!status || !status.active) return res.status(200).json({ active: false });
      const ageMs = Date.now() - (status.updatedAt || 0);
      if (ageMs > TTL_SECONDS * 1000) return res.status(200).json({ active: false });
      return res.status(200).json(status);
    } catch {
      return res.status(200).json({ active: false });
    }
  }

  if (req.method === "POST") {
    const secret = process.env.PHONE_API_KEY;
    const authHeader = req.headers.authorization || "";
    const provided =
      req.headers["x-phone-key"] ||
      (authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "");

    if (!secret || provided !== secret) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: "Invalid JSON" });
      }
    }
    body = body || {};

    const active = body.active !== false;
    const status = active
      ? {
          active: true,
          app: clean(body.app || "Phone", 60),
          title: clean(body.title, 120),
          state: clean(body.state || "using", 30),
          updatedAt: Date.now(),
        }
      : { active: false, updatedAt: Date.now() };

    try {
      await redisSet(cfg, status);
      return res.status(200).json({ ok: true, status });
    } catch {
      return res.status(500).json({ error: "Failed to save status" });
    }
  }

  res.setHeader("Allow", "GET, POST");
  return res.status(405).json({ error: "Method not allowed" });
};
