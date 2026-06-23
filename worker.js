/* ============================================================
   Finora — secure AI proxy on Cloudflare Workers (free)

   - Holds the GROQ_API_KEY as an encrypted env var (never in the
     browser).
   - Verifies the caller's Firebase ID token and only allows the
     owner's account.
   - Proxies to Groq (Llama 3.3 70B).

   SETUP (Cloudflare dashboard, no terminal):
   1. dash.cloudflare.com -> Workers & Pages -> Create -> Worker.
   2. Name it (e.g. "finora-ai") -> Deploy -> "Edit code".
   3. Paste THIS whole file, replacing the default code -> Deploy.
   4. Worker -> Settings -> Variables and Secrets -> add:
        GROQ_API_KEY = <your gsk_... key>   (type: Secret / Encrypt)
   5. Copy the Worker URL (https://finora-ai.<you>.workers.dev)
      and send it to me — I'll wire the app to it.
   ============================================================ */

const OWNER_UID = "64BtXMgrpCUSxLSFeE9D79pTDSe2";
const PROJECT_ID = "finora-5e078";
const MODEL = "llama-3.3-70b-versatile";
const GROQ_ENDPOINT = "https://api.groq.com/openai/v1/chat/completions";
const JWK_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const ALLOWED_ORIGINS = [
  "https://finora-5e078.web.app",
  "https://finora-5e078.firebaseapp.com",
  "http://localhost:8080",
];

export default {
  async fetch(request, env) {
    const origin = request.headers.get("Origin") || "";
    const cors = corsHeaders(origin);

    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (request.method !== "POST") return json({ error: "POST only" }, 405, cors);

    // --- Auth: verify Firebase ID token, owner only ---
    const authz = request.headers.get("Authorization") || "";
    const token = authz.startsWith("Bearer ") ? authz.slice(7) : "";
    let claims;
    try {
      claims = await verifyFirebaseToken(token);
    } catch (e) {
      return json({ error: "Auth failed: " + e.message }, 401, cors);
    }
    if (claims.sub !== OWNER_UID) return json({ error: "Forbidden" }, 403, cors);

    const { action, payload } = await request.json().catch(() => ({}));

    try {
      if (action === "advise") {
        const advice = await callGroq(env, [
          {
            role: "system",
            content:
              "You are a sharp, practical personal financial advisor. Use the user's actual numbers. " +
              "Be concise and specific. Reply in 3-6 short markdown bullet points with concrete, actionable " +
              "suggestions (and call out risks honestly). No long preamble, no generic filler.",
          },
          {
            role: "user",
            content:
              "Here is my current financial snapshot as JSON. Analyze it and advise me:\n\n" +
              JSON.stringify(payload, null, 2),
          },
        ]);
        return json({ advice }, 200, cors);
      }

      if (action === "valuate") {
        const items = Array.isArray(payload?.items) ? payload.items : [];
        const currency = payload?.currency || "USD";
        if (!items.length) return json({ values: [] }, 200, cors);

        const content = await callGroq(
          env,
          [
            {
              role: "system",
              content:
                `You estimate the realistic CURRENT second-hand / resale market value of used consumer items. ` +
                `Respond ONLY with strict JSON of the form ` +
                `{"values":[{"name":string,"value":number,"note":string}]}. ` +
                `"value" is the realistic used resale price in ${currency} as a plain number (no symbols, no ranges). ` +
                `"note" is an <=8 word reason. If uncertain, estimate conservatively.`,
            },
            {
              role: "user",
              content:
                "Estimate current used resale values for these items:\n" +
                items
                  .map((it, i) => `${i + 1}. ${it.name} (originally paid ${it.price} ${currency})`)
                  .join("\n"),
            },
          ],
          true
        );

        let values = [];
        try {
          const m = content.match(/\{[\s\S]*\}/);
          values = JSON.parse(m ? m[0] : content).values || [];
        } catch {
          return json({ error: "Could not parse valuation." }, 500, cors);
        }
        return json({ values }, 200, cors);
      }

      return json({ error: "Unknown action" }, 400, cors);
    } catch (e) {
      return json({ error: e.message }, 500, cors);
    }
  },
};

/* ---------- Groq ---------- */
async function callGroq(env, messages, wantJson = false) {
  if (!env.GROQ_API_KEY) throw new Error("GROQ_API_KEY not set on the Worker");
  const body = { model: MODEL, messages, temperature: 0.4 };
  if (wantJson) body.response_format = { type: "json_object" };
  const res = await fetch(GROQ_ENDPOINT, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + env.GROQ_API_KEY,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Groq ${res.status}: ${t.slice(0, 200)}`);
  }
  const data = await res.json();
  return data?.choices?.[0]?.message?.content ?? "";
}

/* ---------- CORS ---------- */
function corsHeaders(origin) {
  const allow = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    "Access-Control-Allow-Origin": allow,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
  };
}
function json(obj, status, cors) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", ...cors },
  });
}

/* ---------- Firebase ID token verification (RS256) ---------- */
function b64urlToBytes(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function decodeSegment(seg) {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(seg)));
}

let jwkCache = { at: 0, keys: null };
async function getKeys() {
  if (jwkCache.keys && Date.now() - jwkCache.at < 3600_000) return jwkCache.keys;
  const res = await fetch(JWK_URL);
  const data = await res.json();
  jwkCache = { at: Date.now(), keys: data.keys };
  return data.keys;
}

async function verifyFirebaseToken(token) {
  if (!token) throw new Error("no token");
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed");
  const header = decodeSegment(parts[0]);
  const payload = decodeSegment(parts[1]);

  // Claim checks
  const now = Math.floor(Date.now() / 1000);
  if (payload.exp <= now) throw new Error("expired");
  if (payload.aud !== PROJECT_ID) throw new Error("bad audience");
  if (payload.iss !== "https://securetoken.google.com/" + PROJECT_ID) throw new Error("bad issuer");
  if (!payload.sub) throw new Error("no subject");

  // Signature check
  const keys = await getKeys();
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("unknown key");
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.n ? "RSA" : jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"]
  );
  const data = new TextEncoder().encode(parts[0] + "." + parts[1]);
  const sig = b64urlToBytes(parts[2]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, data);
  if (!ok) throw new Error("bad signature");

  return payload;
}
