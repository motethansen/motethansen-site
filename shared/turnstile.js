/**
 * Cloudflare Turnstile server-side check (siteverify), shared by the Pages Functions that sit behind a widget.
 *
 * A widget token proves nothing until it is redeemed here: the token must be real, unused, issued for the action
 * the surface asked for, and issued on one of our own hostnames. Anything else, including a failed or slow
 * siteverify call, is a refusal (fail closed). Tokens are single use, so a caller must not verify one twice.
 */

export const SITEVERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const DEFAULT_HOSTNAMES = ["motethansen.com", "www.motethansen.com"];
const MAX_TOKEN_LENGTH = 2048;

/** The allowed frontend hostnames: TURNSTILE_HOSTNAMES (comma separated) when set, else the production names. */
export function allowedHostnames(env) {
  const configured = String(env?.TURNSTILE_HOSTNAMES ?? "").split(",").map(h => h.trim()).filter(Boolean);
  return new Set(configured.length ? configured : DEFAULT_HOSTNAMES);
}

/**
 * @param {{secret?: string, token: unknown, ip?: string|null, actions: string[], hostnames: Set<string>,
 *          fetchFn?: typeof fetch}} p
 * @returns {Promise<{ok: true} | {ok: false, reason: "no-secret"|"no-token"|"rejected"|"unavailable"}>}
 */
export async function verifyTurnstile({ secret, token, ip, actions, hostnames, fetchFn = fetch }) {
  if (!secret) return { ok: false, reason: "no-secret" };
  if (typeof token !== "string" || token.length === 0 || token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, reason: "no-token" };
  }
  let result;
  try {
    const body = new URLSearchParams({ secret, response: token });
    if (ip) body.set("remoteip", ip);
    const res = await fetchFn(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      signal: AbortSignal.timeout(10_000),
      body,
    });
    if (!res.ok) throw new Error(`siteverify ${res.status}`);
    result = await res.json();
  } catch (e) {
    console.error("[turnstile] siteverify unavailable:", e?.message);
    return { ok: false, reason: "unavailable" };
  }
  if (result?.success !== true || !actions.includes(result.action) || !hostnames.has(result.hostname)) {
    return { ok: false, reason: "rejected" };
  }
  return { ok: true };
}
