// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createD1TestDatabase, type D1TestDatabase } from "@/test/d1";
import { createCodeRequestHandler } from "./code-request";

describe("shared code limits", () => {
  let database: D1TestDatabase;
  let time: number;
  const send = vi.fn(async () => ({ messageId: "ok" }));
  beforeEach(async () => {
    send.mockClear();
    time = Date.parse("2026-09-22T23:59:30Z");
    database = await createD1TestDatabase();
    await database.db
      .prepare(
        "INSERT INTO account(id,email_normalized,status,firebase_uid) VALUES('a','a@example.org','eligible',NULL),('b','b@example.org','active','firebase')",
      )
      .run();
  });
  afterEach(async () => database.dispose());
  function request(email: string, ip = "192.0.2.1", recovery = false) {
    const handler = createCodeRequestHandler(
      { db: database.db, email: { send }, pepper: "test", now: () => new Date(time) },
      recovery ? "password_reset" : "activation",
    );
    return handler(
      new Request("https://test.invalid/", {
        method: "POST",
        headers: { "cf-connecting-ip": ip },
        body: JSON.stringify({ email }),
      }),
    );
  }
  it("allows one simultaneous delivery, then enforces rolling address limits across IPs, midnight and account activation", async () => {
    const responses = await Promise.all([
      request("a@example.org"),
      request(" A@example.ORG ", "192.0.2.2"),
    ]);
    expect(responses.map((r) => r.status)).toEqual([202, 202]);
    expect(send).toHaveBeenCalledTimes(1);
    await database.db
      .prepare("UPDATE account SET status='active',firebase_uid='new' WHERE id='a'")
      .run();
    const recover = () => request("a@example.org", "192.0.2.3", true);
    const start = time;
    time += 59999;
    await recover();
    expect(send).toHaveBeenCalledTimes(1);
    for (let minute = 1; minute <= 5; minute++) {
      time = start + minute * 60000;
      await recover();
    }
    expect(send).toHaveBeenCalledTimes(5);
    time = start + 3600000;
    await recover();
    expect(send).toHaveBeenCalledTimes(6);
  });
  it("limits both endpoints to 20 requests per network address even for unknown emails", async () => {
    for (let i = 0; i < 20; i++)
      expect((await request(i + "@example.org", undefined, i % 2 === 0)).status).toBe(202);
    time += 3599999;
    expect((await request("a@example.org")).status).toBe(429);
    expect((await request("b@example.org", "192.0.2.2", true)).status).toBe(202);
    time++;
    expect((await request("a@example.org")).status).toBe(202);
    expect(send).toHaveBeenCalledTimes(2);
  });
  it("shares the final daily slot between requests and releases capacity at midnight UTC", async () => {
    await database.db.prepare("UPDATE email_configuration SET provider_daily_limit=1").run();
    await Promise.all([request("a@example.org"), request("b@example.org", undefined, true)]);
    expect(send).toHaveBeenCalledTimes(1);
    time += 60000;
    await request("a@example.org");
    expect(send).toHaveBeenCalledTimes(2);
  });
});
