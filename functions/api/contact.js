/**
 * POST /api/contact — contact form handler
 * Sends via Resend using RESEND_API_KEY + RESEND_FROM_EMAIL env vars
 * (set in Cloudflare Pages → Settings → Environment Variables).
 * Turnstile verification (shared/turnstile.js) uses MOTETHANSEN_TURNSTILE_SECRET and is required: no secret, no form.
 */

import { verifyTurnstile, allowedHostnames } from "../../shared/turnstile.js";

const RECIPIENT = "hansenmichaelmotet@gmail.com";
// One action per widget surface: the landing page and the resume page (data-action in their markup).
const TURNSTILE_ACTIONS = ["contact", "resume"];

export async function onRequestPost({ request, env }) {
  let name, email, message, source, turnstileToken;

  const ct = request.headers.get("content-type") || "";
  if (ct.includes("application/json")) {
    const body = await request.json();
    ({ name, email, message, source } = body);
    turnstileToken = body.turnstileToken ?? body["cf-turnstile-response"];
  } else {
    const fd = await request.formData();
    name           = fd.get("name");
    email          = fd.get("email");
    message        = fd.get("message");
    source         = fd.get("source");
    turnstileToken = fd.get("cf-turnstile-response");
  }

  const sourceLabel = source || "Unknown";

  // Basic validation
  if (!name || !email || !message) {
    return jsonResponse({ success: false, error: "All fields are required." }, 400);
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return jsonResponse({ success: false, error: "Invalid email address." }, 400);
  }

  // Turnstile verification. Fails closed: with no secret configured the form is off, never open.
  const check = await verifyTurnstile({
    secret: env.MOTETHANSEN_TURNSTILE_SECRET,
    token: turnstileToken,
    ip: request.headers.get("CF-Connecting-IP"),
    actions: TURNSTILE_ACTIONS,
    hostnames: allowedHostnames(env),
  });
  if (!check.ok) {
    if (check.reason === "no-secret") console.error("[contact] MOTETHANSEN_TURNSTILE_SECRET is not set; refusing submissions");
    if (check.reason === "no-token") return jsonResponse({ success: false, error: "Security check required." }, 400);
    if (check.reason === "rejected") return jsonResponse({ success: false, error: "Security check failed. Please try again." }, 403);
    return jsonResponse({ success: false, error: "The contact form is temporarily unavailable. Please try again later." }, 503);
  }

  // Send via Resend
  const apiKey  = env.RESEND_API_KEY;
  const fromAddr = env.RESEND_FROM_EMAIL
    ? `Contact Form <${env.RESEND_FROM_EMAIL}>`
    : "Contact Form <noreply@vizneo.com>";

  if (apiKey) {
    try {
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from:     fromAddr,
          to:       [RECIPIENT],
          reply_to: email,
          subject:  `[motethansen.com · ${escHtml(sourceLabel)}] Message from ${name}`,
          html: `
            <p><strong>Name:</strong> ${escHtml(name)}</p>
            <p><strong>Email:</strong> ${escHtml(email)}</p>
            <p><strong>Source:</strong> ${escHtml(sourceLabel)}</p>
            <hr>
            <p>${escHtml(message).replace(/\n/g, "<br>")}</p>
          `,
        }),
      });

      if (!res.ok) {
        const body = await res.text();
        console.error("Resend error:", res.status, body);
      }
    } catch (err) {
      console.error("Email send failed:", err);
    }
  } else {
    console.log("Contact form (no RESEND_API_KEY):", { name, email, message });
  }

  return jsonResponse({ success: true });
}

export async function onRequestOptions() {
  return new Response(null, {
    headers: corsHeaders(),
  });
}

// ── helpers ──────────────────────────────────────────

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...corsHeaders() },
  });
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}

function escHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
