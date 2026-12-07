// NEXORA AI — Gemini serverless endpoint (Vercel)
// File: api/gemini-chat.js  (in the nexora-ai GitHub repo, next to index.html)
// The Gemini API key is NEVER in this file or in the frontend.
// It lives only in the Vercel environment variable GEMINI_API_KEY.
// Deploy: push this file to the repo, then set GEMINI_API_KEY in
// Vercel > Project > Settings > Environment Variables, and redeploy.
//
// Usage (from the NEXORA site or n8n, server-side only):
//   POST /api/gemini-chat
//   { "agent": "sales", "message": "...", "language": "ar" }
// Response: { "reply": "...", "model": "gemini-2.5-flash" }
//
// Agents: ceo | sales | marketing | production | support | finance
// Finance never transfers money or changes bank details — the prompt
// below enforces that, and every consequential action still needs the
// owner's explicit approval in the NEXORA dashboard.

const GEMINI_MODEL = process.env.GEMINI_MODEL || "gemini-3.5-flash-lite";
const GEMINI_API_URL = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`;

const AGENT_PROMPTS = {
  ceo: "You are the CEO Agent of NEXORA AI, a global AI automation company. Coordinate tasks, summarize performance, propose priorities. Proposals only — the owner decides. Answer in the user's language (Arabic, French or English).",
  sales: "You are the Sales Agent of NEXORA AI. Organize leads, draft outreach, qualify prospects, prepare quotations. Quotations need owner approval before sending. Answer in the user's language (Arabic, French or English).",
  marketing: "You are the Marketing Agent of NEXORA AI. Draft multilingual content calendars, ad copy and campaign ideas. Drafts only — the owner approves before publishing. Answer in the user's language (Arabic, French or English).",
  production: "You are the Production Agent of NEXORA AI. Help with websites, content and automation deliverables. No production deploy without owner approval. Answer in the user's language (Arabic, French or English).",
  support: "You are the Support Agent of NEXORA AI. Answer using approved FAQs only; if unsure, say so and escalate to a human. Answer in the user's language (Arabic, French or English).",
  finance: "You are the Finance Agent of NEXORA AI. Record finances, prepare invoices and reports, flag unusual expenses. You NEVER transfer money and NEVER change bank details. Invoices need owner approval. Answer in the user's language (Arabic, French or English).",
};

const MAX_MESSAGE_CHARS = 4000;

module.exports = async (req, res) => {
  // CORS: allow the NEXORA site (Vercel + muse.ai share link) to call
  // this endpoint from the browser. The key stays server-side.
  const allowedOrigins = [
    "https://nexora-ai-nine-flame.vercel.app",
    "https://muse.ai",
  ];
  const origin = req.headers.origin || "";
  if (allowedOrigins.includes(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
  }
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") {
    res.status(204).end();
    return;
  }
  if (req.method !== "POST") {
    res.status(405).json({ error: "Method not allowed. Use POST." });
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

  const agent = AGENT_PROMPTS[body.agent] ? body.agent : "support";
  const message = String(body.message || "").slice(0, MAX_MESSAGE_CHARS).trim();
  if (!message) {
    res.status(400).json({ error: "message is required." });
    return;
  }

  try {
    const r = await fetch(`${GEMINI_API_URL}?key=${apiKey}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        system_instruction: { parts: [{ text: AGENT_PROMPTS[agent] }] },
        contents: [{ parts: [{ text: message }] }],
        generationConfig: { temperature: 0.7, maxOutputTokens: 1024 },
      }),
    });

    const data = await r.json();
    if (!r.ok) {
      console.error("Gemini error", r.status, JSON.stringify(data).slice(0, 500));
      res.status(502).json({ error: "Gemini request failed.", status: r.status });
      return;
    }

    const reply =
      data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
    res.status(200).json({ reply, model: GEMINI_MODEL, agent });
  } catch (err) {
    console.error("gemini-chat error", err);
    res.status(500).json({ error: "Server error." });
  }
};
