import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import AdminAccounts from "./AdminAccounts";
import AdminSession from "./AdminSession";

describe("AdminSession", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("keeps the page open after a wrong password and resumes the blocked request once", async () => {
    // jsdom does not implement the native dialog methods.
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
    const api = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 428 }))
      .mockResolvedValueOnce(
        Response.json({ error: { code: "invalid_credentials" } }, { status: 401 }),
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(Response.json({ accounts: [] }));
    vi.stubGlobal("fetch", api);
    render(
      <AdminSession>
        <AdminAccounts />
      </AdminSession>,
    );
    const dialog = screen.getByText("Confirmez votre identité").closest("dialog");
    await waitFor(() => expect(dialog).toHaveAttribute("open"), { timeout: 4000 });
    function submit(password: string) {
      fireEvent.change(screen.getByLabelText("Mot de passe"), { target: { value: password } });
      fireEvent.click(screen.getByRole("button", { name: "Continuer" }));
    }
    submit("wrong");
    expect(await screen.findByRole("alert")).toHaveTextContent("Mot de passe incorrect");
    expect(api).toHaveBeenCalledTimes(2);
    submit("correct");
    await waitFor(() => expect(api).toHaveBeenCalledTimes(4));
    expect(api.mock.calls[3]).toEqual(api.mock.calls[0]);
    await waitFor(() => expect(dialog).not.toHaveAttribute("open"));
  });
});
