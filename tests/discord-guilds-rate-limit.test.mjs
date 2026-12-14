import assert from "node:assert/strict";
import test from "node:test";
import { getManagedDiscordGuilds } from "../src/lib/discord-guilds.ts";

const ok = () => new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });

test("a 429 without a header or body uses a short retry", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => ++calls === 1 ? new Response(null, { status: 429 }) : ok();
  try {
    await getManagedDiscordGuilds("user-no-header", "credential-no-header");
    assert.equal(calls, 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("long body retry_after creates an in-memory cooldown scoped to user and credential", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  let now = originalNow();
  let calls = 0;
  Date.now = () => now;
  globalThis.fetch = async () => {
    calls += 1;
    return calls === 1
      ? Response.json({ retry_after: 2 }, { status: 429 })
      : ok();
  };

  try {
    await assert.rejects(getManagedDiscordGuilds("user-cooldown", "credential-a"), (error) => {
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterSeconds, 2);
      return true;
    });
    await assert.rejects(getManagedDiscordGuilds("user-cooldown", "credential-a"), (error) => error.rateLimited);
    assert.equal(calls, 1, "same user and credential must not call Discord during cooldown");

    await getManagedDiscordGuilds("user-cooldown", "credential-b");
    await getManagedDiscordGuilds("different-user", "credential-a");
    assert.equal(calls, 3, "cooldown must not cross users or credentials");

    now += 2100;
    await getManagedDiscordGuilds("user-cooldown", "credential-a");
    assert.equal(calls, 4, "expired cooldown must allow a new lookup");
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
  }
});

test("concurrent lookups for the same identity share one Discord request", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  globalThis.fetch = async () => {
    calls += 1;
    await gate;
    return ok();
  };
  try {
    const first = getManagedDiscordGuilds("user-flight", "credential-flight");
    const second = getManagedDiscordGuilds("user-flight", "credential-flight");
    assert.equal(calls, 1);
    release();
    await Promise.all([first, second]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("the longer Discord body delay wins over the retry-after header", async () => {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    calls += 1;
    return Response.json({ retry_after: 3 }, { status: 429, headers: { "Retry-After": "0.1" } });
  };
  try {
    await assert.rejects(getManagedDiscordGuilds("user-longer-body", "credential"), (error) => error.retryAfterSeconds === 3);
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("HTTP-date retry-after accounts for server clock skew", async () => {
  const originalFetch = globalThis.fetch;
  const originalNow = Date.now;
  Date.now = () => Date.parse("2026-01-01T00:01:00Z");
  globalThis.fetch = async () => new Response(null, { status: 429, headers: {
    Date: "Thu, 01 Jan 2026 00:00:00 GMT",
    "Retry-After": "Thu, 01 Jan 2026 00:00:05 GMT",
  } });
  try {
    await assert.rejects(getManagedDiscordGuilds("user-clock-skew", "credential"), (error) => error.retryAfterSeconds === 5);
  } finally {
    Date.now = originalNow;
    globalThis.fetch = originalFetch;
  }
});
