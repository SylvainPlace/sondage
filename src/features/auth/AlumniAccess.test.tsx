import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, it, expect, vi } from "vitest";

import AlumniAccess from "./AlumniAccess";

vi.mock("next/script", () => ({
  default: ({ onReady }: { onReady: () => void }) => <button onClick={onReady}>Load</button>,
}));

describe("AlumniAccess", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("requests a recovery code and returns to login with the password cleared", async () => {
    const api = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ message: "Code demandé" }, { status: 202 }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", api);
    vi.stubGlobal("turnstile", {
      render(_element: HTMLElement, options: { callback: (token: string) => void }) {
        options.callback("test-token");
        return "widget";
      },
      remove: vi.fn(),
    });
    render(<AlumniAccess />);
    const click = (text: string) => fireEvent.click(screen.getByText(text));
    const fill = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label, { selector: "input" }), { target: { value } });
    const email = "test@example.org";
    fill("Adresse e-mail", email);
    click("Load");
    click("Mot de passe oublié ?");
    click("Recevoir mon code");
    await screen.findByText("Code demandé");
    expect(api).toHaveBeenCalledWith(
      "/api/auth/recovery/request",
      expect.objectContaining({ body: JSON.stringify({ email, turnstileToken: "test-token" }) }),
    );
    fill("Code à 6 chiffres", "012345");
    fill("Nouveau mot de passe", "test-password");
    click("Modifier mon mot de passe");
    await screen.findByText(/Mot de passe modifié/);
    expect(api).toHaveBeenCalledWith(
      "/api/auth/recovery/complete",
      expect.objectContaining({
        body: JSON.stringify({ email, code: "012345", password: "test-password" }),
      }),
    );
    expect(screen.getByLabelText("Mot de passe")).toHaveValue("");
  });
});
