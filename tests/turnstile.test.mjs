import test from "node:test";
import assert from "node:assert/strict";
import { verifyTurnstile, allowedHostnames, SITEVERIFY_URL } from "../shared/turnstile.js";
import { onRequestPost } from "../functions/api/contact.js";

const HOSTS = allowedHostnames({});
const ACTIONS = ["contact", "resume"];
const siteverify = reply => async (url, init) => {
  siteverify.calls.push({ url, init });
  return typeof reply === "function" ? reply() : new Response(JSON.stringify(reply), { status: 200 });
};
const run = (reply, over = {}) => {
  siteverify.calls = [];
  return verifyTurnstile({ secret: "s", token: "tok", ip: "1.2.3.4", actions: ACTIONS, hostnames: HOSTS, fetchFn: siteverify(reply), ...over });
};
const good = { success: true, action: "contact", hostname: "motethansen.com" };

test("accepts a real token for our action and hostname, and sends secret, token and ip form-encoded", async () => {
  assert.deepEqual(await run(good), { ok: true });
  const { url, init } = siteverify.calls[0];
  assert.equal(url, SITEVERIFY_URL);
  assert.equal(init.headers["Content-Type"], "application/x-www-form-urlencoded");
  assert.equal(init.body.get("secret"), "s");
  assert.equal(init.body.get("response"), "tok");
  assert.equal(init.body.get("remoteip"), "1.2.3.4");
});

test("both surfaces' actions pass, www host passes", async () => {
  assert.equal((await run({ ...good, action: "resume", hostname: "www.motethansen.com" })).ok, true);
});

test("refuses: success false, wrong action, missing action, foreign hostname", async () => {
  for (const reply of [{ success: false }, { ...good, action: "signup" }, { success: true, hostname: "motethansen.com" }, { ...good, hostname: "evil.example" }]) {
    assert.deepEqual(await run(reply), { ok: false, reason: "rejected" }, JSON.stringify(reply));
  }
});

test("fails closed: no secret, no token, oversize token make no siteverify call", async () => {
  assert.equal((await run(good, { secret: undefined })).reason, "no-secret");
  assert.equal((await run(good, { token: "" })).reason, "no-token");
  assert.equal((await run(good, { token: undefined })).reason, "no-token");
  assert.equal((await run(good, { token: "x".repeat(2049) })).reason, "no-token");
  assert.equal(siteverify.calls.length, 0);
});

test("fails closed when siteverify errors, answers non-200 or never answers JSON", async () => {
  const quiet = console.error; console.error = () => {};
  try {
    assert.equal((await run(() => { throw new Error("network"); })).reason, "unavailable");
    assert.equal((await run(() => new Response("{}", { status: 500 }))).reason, "unavailable");
    assert.equal((await run(() => new Response("<html>", { status: 200 }))).reason, "unavailable");
  } finally { console.error = quiet; }
});

test("TURNSTILE_HOSTNAMES overrides the defaults", () => {
  assert.deepEqual([...allowedHostnames({ TURNSTILE_HOSTNAMES: " a.test , b.test " })], ["a.test", "b.test"]);
  assert.ok(allowedHostnames({ TURNSTILE_HOSTNAMES: "" }).has("motethansen.com"));
});

// ── the /api/contact handler: the gate sits before any email is sent ──
function contact({ secret = "s", token = "tok", reply = good, fields = {} } = {}) {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url) === SITEVERIFY_URL) return new Response(JSON.stringify(reply), { status: 200 });
    sent.push(String(url));
    return new Response("{}", { status: 200 });
  };
  const fd = new FormData();
  for (const [k, v] of Object.entries({ name: "A", email: "a@b.co", message: "hi", ...fields })) fd.set(k, v);
  if (token !== null) fd.set("cf-turnstile-response", token);
  const request = new Request("https://motethansen.com/api/contact", { method: "POST", body: fd });
  const env = { MOTETHANSEN_TURNSTILE_SECRET: secret, RESEND_API_KEY: "k" };
  return onRequestPost({ request, env }).then(async res => ({ status: res.status, body: await res.json(), sent }))
    .finally(() => { globalThis.fetch = realFetch; });
}

test("contact: a verified submission sends the email", async () => {
  const r = await contact();
  assert.equal(r.status, 200);
  assert.deepEqual(r.sent, ["https://api.resend.com/emails"]);
});

test("contact: nothing is emailed without a valid token, or with no secret configured", async () => {
  const quiet = console.error; console.error = () => {};
  try {
    for (const [args, status] of [[{ token: null }, 400], [{ reply: { success: false } }, 403], [{ reply: { ...good, hostname: "evil.example" } }, 403], [{ secret: null }, 503]]) {
      const r = await contact(args);
      assert.equal(r.status, status, JSON.stringify(args));
      assert.equal(r.body.success, false);
      assert.deepEqual(r.sent, [], JSON.stringify(args));
    }
  } finally { console.error = quiet; }
});
