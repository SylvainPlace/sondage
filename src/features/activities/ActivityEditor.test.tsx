import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ActivityEditor from "./ActivityEditor";

describe("ActivityEditor taxonomy selection", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("ignores a late automatic suggestion after a manual choice", async () => {
    let resolve!: (r: Response) => void;
    const pending = new Promise<Response>((r) => {
      resolve = r;
    });
    const api = vi
      .fn()
      .mockResolvedValueOnce(Response.json(activityPayload()))
      .mockReturnValueOnce(pending);
    vi.stubGlobal("fetch", api);
    render(<ActivityEditor />);
    fireEvent.change(await screen.findByLabelText(/Intitulé de poste/), {
      target: { value: "Créateur API" },
    });
    await waitFor(() => expect(api).toHaveBeenCalledTimes(2), { timeout: 2500 });
    fireEvent.change(screen.getByLabelText("Domaine professionnel"), {
      target: { value: "domain_software" },
    });
    fireEvent.change(screen.getByLabelText("Métier"), { target: { value: "occupation_backend" } });
    expect(api.mock.calls[1]?.[1].signal.aborted).toBe(true);
    resolve(
      Response.json({
        suggestion: {
          domainCategoryId: "domain_software",
          occupationCategoryId: "occupation_software_engineer",
        },
      }),
    );
    await pending;
    expect(screen.getByLabelText("Métier")).toHaveValue("occupation_backend");
  });

  it.each(["Developpeur Fullstack", "Développeuse full-stack", "Senior Full Stack Developer"])(
    "suggests software engineering without rewriting %s",
    async (title) => {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json(activityPayload())));
      render(<ActivityEditor />);
      const input = await screen.findByLabelText(/Intitulé de poste/);
      fireEvent.change(input, { target: { value: title } });
      expect(input).toHaveValue(title);
      expect(screen.getByLabelText("Domaine professionnel")).toHaveValue("domain_software");
      expect(screen.getByLabelText("Métier")).toHaveValue("occupation_software_engineer");
    },
  );

  it("suggests editable categories, records remote days once and explains a rejected save", async () => {
    const payload = activityPayload();
    payload.options.benefits.push({
      id: "benefit_remote",
      label: "Télétravail",
      valueType: "count",
      defaultUnit: "days_per_week",
    });
    const api = vi
      .fn()
      .mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(
        Response.json({ error: { fields: { observedOn: "Date invalide" } } }, { status: 422 }),
      );
    vi.stubGlobal("fetch", api);
    render(<ActivityEditor />);
    await screen.findByText("Ajouter une activité");
    function change(label: RegExp, value: string) {
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    change(/Intitulé de poste/, "Développeuse backend senior");
    expect(screen.getByLabelText("Métier")).toHaveValue("occupation_backend");
    change(/Organisation employeuse/, "CHU de Lille");
    expect(screen.getByLabelText("Nature de l’organisation")).toHaveValue("public");
    change(/Région de travail/, "FR-HDF");
    change(/Durée hebdomadaire/, "28");
    expect(screen.getByLabelText(/Quotité/)).toHaveValue(80);
    change(/Durée hebdomadaire/, "39");
    expect(screen.getByLabelText(/Quotité/)).toHaveValue(100);
    change(/^Télétravail/, "2");
    change(/Salaire fixe annuel/, "47000");
    fireEvent.click(screen.getByRole("button", { name: /Ajouter l’activité/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Date invalide");
    expect(JSON.parse(api.mock.calls[1]![1].body)).toMatchObject({
      workRegionCode: "FR-HDF",
      workMode: "hybrid",
      remoteDaysPerWeek: 2,
      benefits: [],
    });
    change(/Pays d’emploi/, "other");
    expect(screen.queryByLabelText(/Région de travail/)).toBeNull();
    change(/Autre pays/, "Canada");
  });

  it("limits occupations by domain and opens exact free-text fields for other values", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        Response.json({
          activities: [],
          options: {
            domains: [
              {
                id: "domain_software",
                label: "Ingénierie logicielle",
                occupations: [
                  { id: "occupation_backend", label: "Développeur backend" },
                  { id: "occupation_software_other", label: "Autre" },
                ],
              },
              {
                id: "domain_data_ai",
                label: "Données et IA",
                occupations: [{ id: "occupation_data_analyst", label: "Data Analyst" }],
              },
            ],
            sectors: [
              { id: "sector_health_hospital", label: "Hôpital et soins" },
              { id: "sector_other", label: "Autre" },
            ],
          },
        }),
      ),
    );

    render(<ActivityEditor />);
    await screen.findByRole("heading", { name: "Ajouter une activité" });

    fireEvent.change(screen.getByLabelText("Domaine professionnel"), {
      target: { value: "domain_software" },
    });
    const occupation = screen.getByLabelText("Métier");
    expect(occupation).toHaveTextContent("Développeur backend");
    expect(occupation).not.toHaveTextContent("Data Analyst");

    fireEvent.change(occupation, { target: { value: "occupation_software_other" } });
    expect(screen.getByLabelText("Votre métier, avec vos mots")).toBeVisible();

    fireEvent.change(screen.getByLabelText("Secteur d’activité"), {
      target: { value: "sector_other" },
    });
    expect(screen.getByLabelText("Votre secteur, avec vos mots")).toBeVisible();

    fireEvent.change(screen.getByLabelText("Nature de l’organisation"), {
      target: { value: "public" },
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Secteur d’activité")).toHaveValue("sector_other"),
    );
  });

  it("requires an explicit decision and preserves a declined suggestion", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(activityPayload()))
      .mockResolvedValueOnce(
        Response.json({
          resolution: {
            status: "suggestion",
            rawValue: "Hôpital",
            suggestedCategory: { id: "sector_health_hospital", label: "Hôpital et soins" },
          },
        }),
      )
      .mockResolvedValueOnce(
        Response.json(
          {
            resolution: {
              status: "proposed",
              rawValue: "Hôpital",
              category: { id: "sector_other", label: "Autre" },
              proposalId: "proposal_1",
            },
          },
          { status: 201 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<ActivityEditor />);
    await screen.findByRole("heading", { name: "Ajouter une activité" });

    fireEvent.change(screen.getByLabelText("Relation de travail"), {
      target: { value: "public_contract" },
    });
    fireEvent.change(screen.getByLabelText("Domaine professionnel"), {
      target: { value: "domain_software" },
    });
    fireEvent.change(screen.getByLabelText("Métier"), {
      target: { value: "occupation_backend" },
    });
    fireEvent.change(screen.getByLabelText("Intitulé de poste"), {
      target: { value: "Ingénieure SI" },
    });
    fireEvent.change(screen.getByLabelText("Secteur d’activité"), {
      target: { value: "sector_other" },
    });
    fireEvent.change(screen.getByLabelText("Votre secteur, avec vos mots"), {
      target: { value: "Hôpital" },
    });
    fireEvent.change(screen.getByLabelText("Nature de l’organisation"), {
      target: { value: "public" },
    });
    fireEvent.change(screen.getByLabelText(/Salaire fixe annuel/), {
      target: { value: "48000" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Ajouter l’activité/ }));

    expect(await screen.findByText("Une catégorie proche existe")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Conserver ma saisie" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(screen.getByLabelText("Secteur d’activité")).toHaveValue("sector_other");
    expect(screen.getByLabelText("Votre secteur, avec vos mots")).toHaveValue("Hôpital");
  });

  it("does not submit an other category without its exact free-text value", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json(activityPayload()));
    vi.stubGlobal("fetch", fetchMock);
    render(<ActivityEditor />);
    await screen.findByRole("heading", { name: "Ajouter une activité" });

    fireEvent.change(screen.getByLabelText("Domaine professionnel"), {
      target: { value: "domain_software" },
    });
    fireEvent.change(screen.getByLabelText("Métier"), {
      target: { value: "occupation_backend" },
    });
    fireEvent.change(screen.getByLabelText("Secteur d’activité"), {
      target: { value: "sector_other" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Ajouter l’activité/ }));

    expect(await screen.findByText("Précisez votre secteur avec vos mots.")).toBeVisible();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("ActivityEditor activity history", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows simultaneous activities with primary and freshness states", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(historyPayload())));

    render(<ActivityEditor />);

    expect(await screen.findByRole("heading", { name: "Mes activités" })).toBeVisible();
    expect(screen.getByText("Activité principale")).toBeVisible();
    expect(screen.getByText("Activité secondaire")).toBeVisible();
    expect(screen.getByText("Récente")).toBeVisible();
    expect(screen.getByText("À confirmer")).toBeVisible();
  });

  it("promotes a secondary activity with the primary-only API contract", async () => {
    const fetchMock = vi.fn().mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/activities") return Promise.resolve(Response.json(historyPayload()));
      if (init?.method === "PUT") {
        return Promise.resolve(
          Response.json({ activity: { ...historyPayload().activities[1]!, isPrimary: true } }),
        );
      }
      return Promise.resolve(Response.json({ snapshots: [], confirmations: [], freshness: null }));
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<ActivityEditor />);

    await screen.findByRole("button", { name: "Rendre principale — Data Analyst" });
    fireEvent.click(screen.getByRole("button", { name: "Rendre principale — Data Analyst" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/activities/activity_secondary",
        expect.objectContaining({
          method: "PUT",
          body: JSON.stringify({ isPrimary: true }),
        }),
      ),
    );
  });

  it("confirms no change and adds an evolution snapshot without duplicating confirmation", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementation((input: RequestInfo | URL, _init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/activities") return Promise.resolve(Response.json(historyPayload()));
        if (url.endsWith("/confirm")) {
          return Promise.resolve(
            Response.json(
              { confirmation: { id: "confirmation_1", confirmedOn: "2026-09-20" } },
              { status: 201 },
            ),
          );
        }
        if (url.endsWith("/snapshots")) {
          return Promise.resolve(
            Response.json(
              { snapshot: historyPayload().activities[0]!.currentSnapshot },
              { status: 201 },
            ),
          );
        }
        return Promise.resolve(
          Response.json({ snapshots: [], confirmations: [], freshness: null }),
        );
      });
    vi.stubGlobal("fetch", fetchMock);
    render(<ActivityEditor />);

    await screen.findByRole("button", { name: "Rien n’a changé — Lead Data Engineer" });
    fireEvent.click(screen.getByRole("button", { name: "Rien n’a changé — Lead Data Engineer" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/activities/activity_primary/confirm",
        expect.objectContaining({ method: "POST" }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "Ajouter un relevé — Lead Data Engineer" }));
    expect(
      screen.getByRole("heading", { name: "Ajouter un relevé à cette activité" }),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Enregistrer le nouveau relevé" }));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/activities/activity_primary/snapshots",
        expect.objectContaining({ method: "POST" }),
      ),
    );
  });
});

describe("ActivityEditor compensation details", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("collects original currency, work schedule and typed benefits", async () => {
    const payload = activityPayload();
    payload.options.benefits = [
      {
        id: "benefit_remote",
        label: "Télétravail",
        valueType: "count",
        defaultUnit: "days_per_week",
      },
      {
        id: "benefit_meal",
        label: "Repas",
        valueType: "amount",
        defaultUnit: "currency_per_day",
      },
    ];
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(Response.json(payload))
      .mockResolvedValueOnce(
        Response.json(
          {
            activity: {
              ...historyPayload().activities[0],
              id: "activity_created",
              currentSnapshot: {
                ...historyPayload().activities[0]!.currentSnapshot,
                currency: "USD",
              },
            },
          },
          { status: 201 },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    render(<ActivityEditor />);
    await screen.findByText("Les avantages");

    fireEvent.change(screen.getByLabelText("Relation de travail"), {
      target: { value: "permanent" },
    });
    fireEvent.change(screen.getByLabelText("Domaine professionnel"), {
      target: { value: "domain_software" },
    });
    fireEvent.change(screen.getByLabelText("Métier"), {
      target: { value: "occupation_backend" },
    });
    fireEvent.change(screen.getByLabelText("Intitulé de poste"), {
      target: { value: "Software Engineer" },
    });
    fireEvent.change(screen.getByLabelText("Secteur d’activité"), {
      target: { value: "sector_health_hospital" },
    });
    fireEvent.change(screen.getByLabelText(/Salaire fixe annuel/), {
      target: { value: "50000" },
    });
    fireEvent.change(screen.getByLabelText("Devise de rémunération"), {
      target: { value: "USD" },
    });
    fireEvent.change(screen.getByLabelText(/Quotité de travail/), {
      target: { value: "80" },
    });
    fireEvent.change(screen.getByLabelText(/Durée hebdomadaire/), {
      target: { value: "28" },
    });
    fireEvent.change(screen.getByLabelText("Organisation du travail"), {
      target: { value: "hybrid" },
    });
    const remoteDaysInput = screen
      .getAllByRole("spinbutton")
      .find((input) => input.getAttribute("max") === "5");
    expect(remoteDaysInput).toBeDefined();
    fireEvent.change(remoteDaysInput!, {
      target: { value: "2.5" },
    });
    fireEvent.click(screen.getByLabelText("Repas", { selector: "input[type=checkbox]" }));
    fireEvent.change(screen.getByLabelText("Repas — montant"), {
      target: { value: "12.5" },
    });
    fireEvent.change(screen.getByLabelText("Repas — part employeur"), {
      target: { value: "60" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Ajouter l’activité/ }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Activité ajoutée avec succès.")).toBeVisible();
    const request = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(JSON.parse(String(request.body))).toMatchObject({
      compensationCurrency: "USD",
      fixedCompensationAmount: 50000,
      workRatioPercent: 80,
      weeklyHours: 28,
      workMode: "hybrid",
      remoteDaysPerWeek: 2.5,
      benefits: [
        {
          categoryId: "benefit_meal",
          amount: 12.5,
          currency: "USD",
          employerSharePercent: 60,
        },
      ],
    });
  });
});

function historyPayload() {
  return {
    activities: [
      {
        id: "activity_primary",
        isPrimary: true,
        startedOn: "2022-01-01",
        employerName: "Atelier Nord",
        employmentRelation: "permanent",
        organizationNature: "private",
        domain: { id: "domain_software", label: "Ingénierie logicielle" },
        occupation: { id: "occupation_backend", label: "Développeur backend" },
        jobTitle: "Lead Data Engineer",
        sector: { id: "sector_tech", label: "Technologies" },
        employmentCountryCode: "FR",
        currentSnapshot: {
          observedOn: "2026-09-01",
          fixedCompensationEuros: 62000,
          variableCompensationKnown: false,
          variableCompensationEuros: null,
          workRatioPercent: 100,
          weeklyHours: 35,
          currency: "EUR",
        },
      },
      {
        id: "activity_secondary",
        isPrimary: false,
        startedOn: "2024-01-01",
        employerName: "Studio Sud",
        employmentRelation: "independent",
        organizationNature: "independent",
        domain: { id: "domain_data", label: "Données" },
        occupation: { id: "occupation_data", label: "Data Analyst" },
        jobTitle: "Data Analyst",
        sector: { id: "sector_consulting", label: "Conseil" },
        employmentCountryCode: "FR",
        currentSnapshot: {
          observedOn: "2024-01-01",
          fixedCompensationEuros: 42000,
          variableCompensationKnown: false,
          variableCompensationEuros: null,
          workRatioPercent: 50,
          weeklyHours: 17.5,
          currency: "EUR",
        },
      },
    ],
    options: { domains: [], sectors: [] },
  };
}

function activityPayload() {
  return {
    activities: [],
    options: {
      domains: [
        {
          id: "domain_software",
          label: "Ingénierie logicielle",
          occupations: [
            { id: "occupation_software_engineer", label: "Ingénieur logiciel" },
            { id: "occupation_backend", label: "Développeur backend" },
            { id: "occupation_software_other", label: "Autre" },
          ],
        },
      ],
      sectors: [
        { id: "sector_health_hospital", label: "Hôpital et soins" },
        { id: "sector_other", label: "Autre" },
      ],
      benefits: [] as BenefitFixture[],
    },
  };
}

interface BenefitFixture {
  id: string;
  label: string;
  valueType: "count" | "amount" | "boolean" | "percentage" | "text";
  defaultUnit: string | null;
}
