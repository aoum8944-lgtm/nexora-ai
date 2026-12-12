// NEXORA AI — public contact-form endpoint (Vercel)
// File: api/contact.js  (in the nexora-ai GitHub repo, next to index.html)
// Validates the website contact form server-side, then inserts one row
// into public.leads through PostgREST with the anon key. The
// leads_insert_anon RLS policy allows anon INSERT; nobody can read
// leads back with the anon key (owner SELECT policy only).
// Env vars: SUPABASE_URL, SUPABASE_ANON_KEY — both fall back to the
// public values already published in index.html NEXORA_CONFIG.backend
// (the anon key is public-safe by design, RLS enforces access; it is
// NOT a secret and never a privileged key). No secret is needed or
// used here, and submitted message bodies are never logged.
//
// Usage:
//   POST /api/contact
//   { "full_name": "...", "email": "...", "company_name": "...",
//     "service_interest": "marketing", "message": "...",
//     "language": "ar", "website": "" }   // "website" is a honeypot
// Legacy aliases name/company/service are also accepted defensively.
// Response: { "ok": true } on success.

const SUPABASE_URL = (process.env.SUPABASE_URL || "https://gtpjoetcbxbzbytmfnbo.supabase.co").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd0cGpvZXRjYnhiemJ5dG1mbmJvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwMTQ1ODQsImV4cCI6MjExMjU5MDU4NH0.fuoe0Q04QC5mvUyS4tKORJBZ3WuMqM6qOsinXujwC7c";

const SERVICES = [
  "marketing", "web", "automation", "media", "video", "localai",
  "audit", "visibility", "dialect", "discovery", "care",
];
const LANGUAGES = ["ar", "fr", "en"];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Best-effort in-memory rate limit (per IP). Serverless instances do
// not share memory and may be recycled, so this only slows abuse on a
// warm instance — it is not a hard quota. Token bucket: 5 submissions
// per 10 minutes per IP.
const RATE_CAPACITY = 5;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const buckets = new Map();
function rateLimited(ip) {
  const now = Date.now();
  let b = buckets.get(ip);
  if (!b) { b = { tokens: RATE_CAPACITY, last: now }; buckets.set(ip, b); }
  b.tokens = Math.min(RATE_CAPACITY, b.tokens + ((now - b.last) / RATE_WINDOW_MS) * RATE_CAPACITY);
  b.last = now;
  if (b.tokens < 1) return true;
  b.tokens -= 1;
  return false;
}

function clientIp(req) {
  const fwd = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return fwd || String(req.headers["x-real-ip"] || "").trim() ||
    (req.socket && req.socket.remoteAddress) || "unknown";
}

// Returns the trimmed string, or null when the value is not a string.
function str(v) { return typeof v === "string" ? v.trim() : null; }

module.exports = async (req, res) => {
  const allowedOrigins = [
    "https://nexora-ai-nine-flame.vercel.app",
    "https://muse.ai",
  ];
  const origin = req.headers.origin || "";
  if (allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ ok: false, error: "Method not allowed. Use POST." });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch {
      res.status(400).json({ ok: false, error: "Invalid JSON body." });
      return;
    }
  }
  body = body || {};

  // Honeypot: real visitors never fill the hidden "website" field.
  // Pretend success and drop the submission without inserting.
  if (typeof body.website === "string" && body.website.trim() !== "") {
    res.status(200).json({ ok: true });
    return;
  }

  if (rateLimited(clientIp(req))) {
    res.status(429).json({ ok: false, error: "Too many messages. Please wait a few minutes and try again." });
    return;
  }

  // Schema column names preferred; legacy aliases (name/company/service)
  // accepted defensively so older cached frontends still work.
  const rawFullName = body.full_name !== undefined ? body.full_name : body.name;
  const rawCompany = body.company_name !== undefined ? body.company_name : body.company;
  const rawService = body.service_interest !== undefined ? body.service_interest : body.service;
  const fullName = str(rawFullName);
  const email = str(body.email);
  const company = rawCompany === undefined || rawCompany === null
    ? "" : str(rawCompany);
  const message = str(body.message);
  const service = rawService === undefined || rawService === null
    ? "" : str(rawService);
  const language = body.language === undefined || body.language === null || body.language === ""
    ? "ar" : str(body.language);

  const bad = (error) => res.status(400).json({ ok: false, error });
  if (!fullName) return bad("full_name is required.");
  if (fullName.length > 120) return bad("full_name must be 120 characters or fewer.");
  if (!email) return bad("email is required.");
  if (email.length > 254 || !EMAIL_RE.test(email)) return bad("email must be a valid email address.");
  if (company === null) return bad("company_name must be text.");
  if (company.length > 120) return bad("company_name must be 120 characters or fewer.");
  if (!message) return bad("message is required.");
  if (message.length > 4000) return bad("message must be 4000 characters or fewer.");
  if (service === null || (service !== "" && !SERVICES.includes(service))) {
    return bad("service_interest must be one of: " + SERVICES.join(", ") + ".");
  }
  if (language === null || !LANGUAGES.includes(language)) {
    return bad("language must be one of: ar, fr, en.");
  }

  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/leads`, {
      method: "POST",
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({
        source: "website form",
        full_name: fullName,
        email,
        company_name: company || null,
        language,
        service_interest: service || null,
        message,
      }),
    });
    if (r.status !== 201) {
      // Log the status only — never the submitted fields.
      console.error("contact lead insert failed, HTTP", r.status);
      res.status(502).json({ ok: false, error: "Your message could not be sent. Please try again." });
      return;
    }
    res.status(200).json({ ok: true });
  } catch (err) {
    console.error("contact error:", err && err.name);
    res.status(502).json({ ok: false, error: "Your message could not be sent. Please try again." });
  }
};
