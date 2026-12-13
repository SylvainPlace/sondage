import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AdminAccounts from "./AdminAccounts";

describe("AdminAccounts", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows access-only account states and suspends an active account", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          accounts: [
            {
              id: "account_alice",
              email: "alice@example.org",
              role: "alumni",
              status: "active",
              activatedAt: "2026-09-20T08:00:00.000Z",
              suspendedAt: null,
              deletionRequestedAt: null,
              createdAt: "2026-09-19T08:00:00.000Z",
              updatedAt: "2026-09-20T08:00:00.000Z",
            },
          ],
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          account: {
            id: "account_alice",
            email: "alice@example.org",
            role: "alumni",
            status: "suspended",
          },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    render(<AdminAccounts />);

    expect(await screen.findByText("alice@example.org")).toBeVisible();
    expect(screen.getAllByText("Actif")).toHaveLength(2);
    expect(screen.queryByText(/salaire|avantage/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Suspendre alice@example.org" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/accounts/account_alice",
        expect.objectContaining({ method: "PATCH", body: JSON.stringify({ status: "suspended" }) }),
      ),
    );
    await waitFor(() => expect(screen.getAllByText("Suspendu")).toHaveLength(2));
  });
});
