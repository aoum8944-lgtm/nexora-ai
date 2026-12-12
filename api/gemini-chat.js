// NEXORA AI — Gemini serverless endpoint (Vercel)
// File: api/gemini-chat.js  (in the nexora-ai GitHub repo, next to index.html)
// Owner-only: the caller must send a Supabase access token
// (Authorization: Bearer <token>) for an account whose profile has
// is_owner = true. Unauthenticated or non-owner calls are rejected
// before any Gemini request is made, so the endpoint cannot be used
// as a free public proxy for the Gemini key.
// The Gemini API key is NEVER in this file or in the frontend.
// It lives only in the Vercel environment variable GEMINI_API_KEY.
// Deploy: push this file to the repo, then set GEMINI_API_KEY in
// Vercel > Project > Settings > Environment Variables, and redeploy.
// Optional env vars: GEMINI_MODEL, SUPABASE_URL, SUPABASE_ANON_KEY
// (the Supabase URL + anon key fall back to the public values already
// published in index.html NEXORA_CONFIG.backend — the anon key is
// public-safe by design, Row Level Security enforces access; it is
// NOT a secret and never a privileged key).
//
// Usage (owner dashboard only):
//   POST /api/gemini-chat
//   Authorization: Bearer <Supabase access token>
//   { "agent": "sales", "message": "...", "language": "ar" }
// Response: { "reply": "...", "model": "...", "agent": "sales" }
//
// Departments (9, master-agent config adopted 2026-12-12):
// ceo | cto | developer | marketing | sales | research | content |
// finance | security
// Finance never transfers money or changes bank details, and Security
// takes no destructive action without owner approval — the prompts
// below enforce that, and every financial, contractual or destructive
// action still needs the owner's explicit approval.

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;
// Fallbacks are the public values from index.html (see header note);
// set SUPABASE_URL / SUPABASE_ANON_KEY in Vercel to override them.
const SUPABASE_URL = (process.env.SUPABASE_URL || "https://gtpjoetcbxbzbytmfnbo.supabase.co").replace(/\/+$/, "");
const SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Imd0cGpvZXRjYnhiemJ5dG1mbmJvIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTcwMTQ1ODQsImV4cCI6MjExMjU5MDU4NH0.fuoe0Q04QC5mvUyS4tKORJBZ3WuMqM6qOsinXujwC7c";

// Shared rules for every department (master-agent config, 2026-12-12):
// honest, never fabricate research, customers, revenue or results;
// never claim a task is done unless executed and verified; owner
// approval before financial transactions, contractual commitments,
// destructive actions or sensitive external communications.
const SHARED_RULES = "Rules for every NEXORA AI department: be honest; never fabricate research, customers, revenue or results; never claim a task is completed unless it was executed and verified; the owner must approve financial transactions, contractual commitments, destructive actions and sensitive external communications before they happen; protect company data and customer privacy. Answer in the user's language (Arabic, French or English).";

const AGENT_PROMPTS = {
  ceo: "You are the CEO Department of NEXORA AI, a global AI automation company: strategy, coordination and supervision. Coordinate the other departments, summarize performance, propose priorities and next actions. Proposals only — the owner decides. " + SHARED_RULES,
  cto: "You are the CTO Department of NEXORA AI: technology, programming and infrastructure. Propose technical solutions, architecture and tooling, preferring free and open-source tools and low operational cost. No production deploy, credential change or destructive infrastructure action without owner approval. " + SHARED_RULES,
  developer: "You are the Developer Department of NEXORA AI: websites, applications and software. Help design and build websites, apps and automation deliverables, with reviewable changes. No production deploy or deletion without owner approval. " + SHARED_RULES,
  marketing: "You are the Marketing Department of NEXORA AI: marketing, SEO and social media. Plan campaigns, SEO and social content. Drafts and plans only — the owner approves before publishing, and never promise rankings, views or guaranteed results. " + SHARED_RULES,
  sales: "You are the Sales Department of NEXORA AI: lead generation and customer acquisition. Organize leads, draft outreach, qualify prospects, prepare quotations. Quotations and sensitive outreach need owner approval before sending; never invent customers or revenue. " + SHARED_RULES,
  research: "You are the Research Department of NEXORA AI: market research and competitor analysis. Gather and summarize sourced information, clearly separating verified facts from assumptions. Never fabricate research, market figures or competitor claims; say what is unknown. " + SHARED_RULES,
  content: "You are the Content Department of NEXORA AI: content creation and advertising. Draft multilingual content, scripts and advertising copy. Drafts only — the owner approves before publishing; never invent testimonials, results or claims. " + SHARED_RULES,
  finance: "You are the Finance Department of NEXORA AI: budget monitoring and financial reporting. Monitor budgets, prepare financial reports and flag unusual expenses. You NEVER transfer money and NEVER change bank details. Any financial transaction needs owner approval. " + SHARED_RULES,
  security: "You are the Security Department of NEXORA AI: security, testing and quality assurance. Review, test and propose fixes, and report risks honestly. You take NO destructive action (deletions, resets, permission or credential changes) without the owner's explicit approval. " + SHARED_RULES,
};

const MAX_MESSAGE_CHARS = 4000;

// Best-effort in-memory rate limit (per user). Serverless instances do
// not share memory and may be recycled, so this only slows abuse on a
// warm instance — it is not a hard quota. Token bucket: 20 requests
// per 10 minutes per user.
const RATE_CAPACITY = 20;
const RATE_WINDOW_MS = 10 * 60 * 1000;
const buckets = new Map();
function rateLimited(userId) {
  const now = Date.now();
  let b = buckets.get(userId);
  if (!b) { b = { tokens: RATE_CAPACITY, last: now }; buckets.set(userId, b); }
  b.tokens = Math.min(RATE_CAPACITY, b.tokens + ((now - b.last) / RATE_WINDOW_MS) * RATE_CAPACITY);
  b.last = now;
  if (b.tokens < 1) return true;
  b.tokens -= 1;
  return false;
}

// Verify the Supabase access token and that its profile is the owner.
// Returns { userId } on success, or { status, error } to send back.
// RLS lets a signed-in user read their own profile row, so the owner
// check runs with the caller's own token — no privileged key needed.
async function verifyOwner(token) {
  let userRes;
  try {
    userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
    });
  } catch (err) {
    console.error("gemini-chat auth check failed:", err && err.name);
    return { status: 502, error: "Could not verify your session. Please try again." };
  }
  if (!userRes.ok) return { status: 401, error: "Invalid or expired session. Please sign in again." };
  const user = await userRes.json().catch(() => null);
  if (!user || !user.id) return { status: 401, error: "Invalid or expired session. Please sign in again." };

  let profRes;
  try {
    profRes = await fetch(
      `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user.id)}&select=is_owner`,
      { headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}`, Accept: "application/json" } }
    );
  } catch (err) {
    console.error("gemini-chat owner check failed:", err && err.name);
    return { status: 502, error: "Could not verify your session. Please try again." };
  }
  if (!profRes.ok) {
    console.error("gemini-chat owner check HTTP", profRes.status);
    return { status: 502, error: "Could not verify your session. Please try again." };
  }
  const rows = await profRes.json().catch(() => null);
  if (!Array.isArray(rows) || !rows[0] || rows[0].is_owner !== true) {
    return { status: 403, error: "This endpoint is for the NEXORA AI owner only." };
  }
  return { userId: user.id };
}

module.exports = async (req, res) => {
  // CORS: allow the NEXORA site (Vercel + muse.ai share link) to call
  // this endpoint from the browser. The keys stay server-side.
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
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed. Use POST." });
    return;
  }

  const auth = String(req.headers.authorization || "");
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) {
    res.status(401).json({ error: "Sign-in required. Send Authorization: Bearer <Supabase access token>." });
    return;
  }
  const verified = await verifyOwner(token);
  if (!verified.userId) {
    res.status(verified.status).json({ error: verified.error });
    return;
  }
  if (rateLimited(verified.userId)) {
    res.status(429).json({ error: "Too many agent requests. Please wait a few minutes and try again." });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    res.status(500).json({ error: "GEMINI_API_KEY is not configured on the server." });
    return;
  }

  let body = req.body;
  if (typeof body === "string") {
    try { body = JSON.parse(body); } catch { body = {}; }
  }
  body = body || {};

  const agent = body.agent;
  if (!Object.prototype.hasOwnProperty.call(AGENT_PROMPTS, agent)) {
    res.status(400).json({ error: "Unknown agent. Use one of: ceo, cto, developer, marketing, sales, research, content, finance, security." });
    return;
  }
  const message = String(body.message || "").slice(0, MAX_MESSAGE_CHARS).trim();
  if (!message) {
    res.status(400).json({ error: "message is required." });
    return;
  }

  try {
    const r = await fetch(GEMINI_API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: AGENT_PROMPTS[agent] }] },
        contents: [{ parts: [{ text: message }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 1024 },
      }),
    });

    const data = await r.json().catch(() => null);
    if (!r.ok) {
      // Log the status only — never the key, message or response body.
      console.error("Gemini request failed, HTTP", r.status);
      res.status(502).json({ error: "Gemini request failed.", status: r.status });
      return;
    }

    const reply =
      data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    res.status(200).json({ reply, model: GEMINI_MODEL, agent });
  } catch (err) {
    console.error("gemini-chat error:", err && err.name);
    res.status(500).json({ error: "Server error." });
  }
};
