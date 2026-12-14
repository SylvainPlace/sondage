import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ProfileEditor from "./ProfileEditor";

const replace = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace }) }));

describe("ProfileEditor", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    replace.mockReset();
  });
  const profile = {
    graduationYear: null,
    specialty: "Data",
    additionalDegrees: ["Master"],
    availableForRecruiting: false,
    availableForMentoring: true,
    remindersEnabled: false,
  };
  it("asks only for the graduation year and opens the new activity after a successful save", async () => {
    const api = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ profile }))
      .mockResolvedValueOnce(
        Response.json({ error: { message: "Enregistrement impossible" } }, { status: 503 }),
      )
      .mockResolvedValueOnce(Response.json({ profile: { ...profile, graduationYear: 2020 } }));
    vi.stubGlobal("fetch", api);
    render(<ProfileEditor firstVisit />);
    const input = await screen.findByRole("spinbutton", { name: /Année de diplôme/ });
    expect(input).toBeRequired();
    expect(screen.queryByText("Vos préférences")).not.toBeInTheDocument();
    expect(screen.queryByPlaceholderText("Ex. IOT et Data")).not.toBeInTheDocument();
    const submit = screen.getByRole("button", { name: /Continuer vers mon activité/ });
    fireEvent.click(submit);
    expect(api).toHaveBeenCalledTimes(1);
    fireEvent.change(input, { target: { value: "2020" } });
    fireEvent.click(submit);
    expect(await screen.findByRole("alert")).toHaveTextContent("Enregistrement impossible");
    expect(replace).not.toHaveBeenCalled();
    expect(input).toHaveValue(2020);
    fireEvent.click(submit);
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/contribution"));
    expect(api).toHaveBeenLastCalledWith(
      "/api/profile",
      expect.objectContaining({
        method: "PUT",
        body: JSON.stringify({ ...profile, graduationYear: 2020 }),
      }),
    );
  });
  it("keeps the normal profile editor on screen after saving", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockImplementation(async () =>
          Response.json({ profile: { ...profile, graduationYear: 2020 } }),
        ),
    );
    render(<ProfileEditor />);
    await screen.findByText("Vos préférences");
    fireEvent.click(screen.getByRole("button", { name: /Enregistrer mon profil/ }));
    await screen.findByText(/Votre profil a bien été enregistré/);
    expect(replace).not.toHaveBeenCalled();
  });
});
