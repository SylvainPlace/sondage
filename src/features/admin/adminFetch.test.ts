import { afterEach, describe, expect, it, vi } from "vitest";
import { adminFetch } from "./adminFetch";

describe("adminFetch", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("uses the active session and sends CSRF protection on writes", async () => {
    const api = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", api);
    vi.spyOn(document, "cookie", "get").mockReturnValue("__Host-alumni_csrf=test-token");
    try {
      await adminFetch("/api/admin/accounts");
      await adminFetch("/api/admin/accounts/import", "POST", { emails: [] });
      expect(api).toHaveBeenCalledTimes(2);
      expect(api).toHaveBeenCalledWith("/api/admin/accounts");
      expect(api).toHaveBeenCalledWith(
        "/api/admin/accounts/import",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({ "x-csrf-token": "test-token" }),
        }),
      );
    } finally {
      vi.restoreAllMocks();
    }
  });
});
