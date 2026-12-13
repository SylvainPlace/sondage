import "@testing-library/jest-dom/vitest";

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import StatisticsExplorer from "./StatisticsExplorer";

describe("StatisticsExplorer", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("opens the isolated explorer on the historical survey", async () => {
    vi.stubEnv("NEXT_PUBLIC_ISOLATED_BETA", "true");
    const api = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(String(input) === "/api/taxonomies" ? taxonomies() : statistics()),
    );
    vi.stubGlobal("fetch", api);
    render(<StatisticsExplorer />);
    await screen.findByText(/40 alumni dans l.échantillon/);
    expect(screen.getByLabelText("Période observée")).toHaveValue("historical");
    expect(JSON.parse(String(api.mock.calls.at(-1)?.[1]?.body)).period).toBe("historical");
    expect(screen.queryByText("Estimation historique")).not.toBeInTheDocument();
    expect(screen.queryByText("Bêta du bureau")).not.toBeInTheDocument();
  });

  it("applies the comparison filters received from the cockpit on first load", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === "/api/taxonomies") return Response.json(taxonomies());
      return Response.json(statistics());
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <StatisticsExplorer
        initialFilters={{
          occupationCategoryId: "occupation_data",
          employmentCountryCode: "FR",
          workRatioBand: "full_time",
        }}
      />,
    );

    await screen.findAllByText(/58.*500/);
    expect(screen.getByLabelText("Métier")).toHaveValue("occupation_data");
    expect(screen.getByLabelText("Pays de travail")).toHaveValue("FR");
    expect(screen.getByLabelText("Temps de travail")).toHaveValue("full_time");
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toMatchObject({
      filters: {
        occupationCategoryIds: ["occupation_data"],
        employmentCountryCodes: ["FR"],
        workRatioBands: ["full_time"],
      },
    });
  });

  it("keeps the selected filters while moving between thematic tabs", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      if (String(input) === "/api/taxonomies") return Response.json(taxonomies());
      return Response.json(statistics());
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<StatisticsExplorer />);

    expect((await screen.findAllByText(/58.*500/)).length).toBeGreaterThan(0);
    fireEvent.change(screen.getByLabelText("Domaine professionnel"), {
      target: { value: "domain_data_ai" },
    });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));

    fireEvent.click(screen.getByRole("tab", { name: "Secteurs" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
    expect(screen.getByLabelText("Domaine professionnel")).toHaveValue("domain_data_ai");

    const lastCall = fetchMock.mock.calls.at(-1);
    const request = JSON.parse(String(lastCall?.[1]?.body));
    expect(request).toMatchObject({
      dimensions: ["sector"],
      filters: { domainCategoryIds: ["domain_data_ai"] },
    });

    fireEvent.click(screen.getByRole("button", { name: /réinitialiser les filtres/i }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    expect(screen.getByLabelText("Domaine professionnel")).toHaveValue("");
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toMatchObject({
      filters: {},
    });
  });

  it("opens the mobile filter drawer and closes it with Escape", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/taxonomies"
          ? Response.json(taxonomies())
          : Response.json(statistics()),
      ),
    );
    render(<StatisticsExplorer />);
    await screen.findAllByText(/58.*500/);

    const trigger = screen.getByRole("button", { name: /^filtres/i });
    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("shows French regions separately and keeps international data at country level", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/taxonomies"
          ? Response.json(taxonomies())
          : Response.json({
              ...statistics(),
              facets: {
                geography: [
                  geographyFacet("region:FR-IDF", 8, 64_000, 59_000, 66_000),
                  geographyFacet("region:FR-ARA", 5, 58_000, 54_000, 60_000),
                  geographyFacet("country:BE", 4, 61_000, 56_000, 63_000),
                ],
              },
            }),
      ),
    );
    render(<StatisticsExplorer />);
    await screen.findAllByText(/58.*500/);

    fireEvent.click(screen.getByRole("tab", { name: "Géographie" }));

    const geography = await screen.findByLabelText("Répartition géographique des alumni");
    expect(within(geography).getByText("Île-de-France")).toBeVisible();
    expect(within(geography).getByText("Auvergne-Rhône-Alpes")).toBeVisible();
    expect(within(geography).getByText("Belgique")).toBeVisible();
    expect(screen.getByText("International · par pays")).toBeVisible();
    expect(within(geography).getByText(/64.*000/)).toBeVisible();
    expect(within(geography).getAllByText("Médiane totale")).toHaveLength(2);
  });

  it("shows salary details for each visible occupation", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/taxonomies"
          ? Response.json(taxonomies())
          : Response.json({
              ...statistics(),
              facets: {
                occupation: [geographyFacet("occupation_data", 6, 62_000, 57_000, 64_000)],
              },
            }),
      ),
    );
    render(<StatisticsExplorer />);
    await screen.findAllByText(/58.*500/);

    fireEvent.click(screen.getByRole("tab", { name: "Métiers" }));

    const salaries = await screen.findByLabelText("Salaires par catégorie");
    expect(within(salaries).getByText("Data Analyst")).toBeVisible();
    expect(within(salaries).getByText(/62.*000/)).toBeVisible();
    expect(within(salaries).getByText(/57.*000/)).toBeVisible();
    expect(within(salaries).getByText(/64.*000/)).toBeVisible();
    expect(within(salaries).getByLabelText(/médiane totale relative.*62.*000/i)).toHaveStyle({
      width: "100%",
    });
  });

  it("shows practical benefit details instead of salary markers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/taxonomies"
          ? Response.json(taxonomies())
          : Response.json({
              ...statistics(),
              benefitInsights: [
                {
                  categoryId: "benefit_remote",
                  sampleSize: 8,
                  averageNumeric: 2.5,
                  medianNumeric: null,
                  medianEmployerSharePercent: null,
                  fullyFundedCount: null,
                  medianAnnualAmountEuros: null,
                },
                {
                  categoryId: "benefit_meal",
                  sampleSize: 6,
                  averageNumeric: null,
                  medianNumeric: null,
                  medianEmployerSharePercent: 75,
                  fullyFundedCount: 4,
                  medianAnnualAmountEuros: null,
                },
                {
                  categoryId: "benefit_profit",
                  sampleSize: 5,
                  averageNumeric: null,
                  medianNumeric: null,
                  medianEmployerSharePercent: null,
                  fullyFundedCount: null,
                  medianAnnualAmountEuros: 2500,
                },
                {
                  categoryId: "benefit_leave",
                  sampleSize: 4,
                  averageNumeric: null,
                  medianNumeric: 12.5,
                  medianEmployerSharePercent: null,
                  fullyFundedCount: null,
                  medianAnnualAmountEuros: null,
                },
              ],
              facets: {
                benefit: [geographyFacet("benefit_remote", 8, 63_000, 58_000, 65_000)],
              },
            }),
      ),
    );
    render(<StatisticsExplorer />);
    await screen.findAllByText(/58.*500/);

    fireEvent.click(screen.getByRole("tab", { name: "Avantages" }));

    const benefits = await screen.findByLabelText("Détail des avantages");
    expect(within(benefits).getByText("Télétravail")).toBeVisible();
    expect(within(benefits).getByText("2,5")).toBeVisible();
    expect(within(benefits).getByText("4")).toBeVisible();
    expect(within(benefits).getByText("8 alumni")).toBeVisible();
    expect(within(benefits).getByText(/Part employeur médiane/)).toBeVisible();
    expect(within(benefits).getByText(/Montant annuel médian/)).toBeVisible();
    expect(within(benefits).getByText(/12,5/)).toBeVisible();
    expect(within(benefits).getByText(/2.*500.*€/)).toBeVisible();
    expect(within(benefits).queryByText(/63.*000/)).not.toBeInTheDocument();
  });

  it("restores comparison on refresh and falls back to history when the group shrinks", async () => {
    vi.stubEnv("NEXT_PUBLIC_ISOLATED_BETA", "true");
    let available = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === "/api/taxonomies") return Response.json(taxonomies());
        const { period } = JSON.parse(String(init?.body));
        if (period === "historical")
          return Response.json({
            mode: "historical_only",
            currentAvailable: available,
            historical: statistics().historical,
            facets: {},
          });
        return Response.json(
          available ? statistics() : { current: { suppressed: true }, facets: {} },
        );
      }),
    );
    render(<StatisticsExplorer />);
    await screen.findByText(/40 alumni dans l.échantillon/);
    expect(screen.queryByText("Comparer les périodes")).toBeNull();
    available = true;
    fireEvent(document, new Event("visibilitychange"));
    await screen.findByText("Comparer les périodes");
    const period = screen.getByLabelText("Période observée");
    fireEvent.change(period, { target: { value: "current_and_historical" } });
    await screen.findByText("Évolution");
    available = false;
    fireEvent(document, new Event("visibilitychange"));
    await screen.findByText(/40 alumni dans l.échantillon/);
    expect(period).toHaveValue("historical");
    expect(screen.queryByText("Comparer les périodes")).toBeNull();
  });

  it("replaces every value and chart when the current segment is masked", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) =>
        String(input) === "/api/taxonomies"
          ? Response.json(taxonomies())
          : Response.json({
              mode: "historical_only",
              warning: "Le segment actuel est masqué sous le seuil de trois alumni.",
              current: { suppressed: true, threshold: 3 },
              historical: statistics().historical,
              facets: {},
            }),
      ),
    );
    render(<StatisticsExplorer />);

    await screen.findByText(/40 alumni dans l.échantillon/);
    fireEvent.change(screen.getByLabelText("Période observée"), { target: { value: "current" } });
    expect(
      await screen.findByRole("heading", { name: /moins de 3 alumni correspondent/i }),
    ).toBeVisible();
    expect(screen.queryByText(/58.*500/)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/comparaison des rémunérations/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/40 réponses/i)).not.toBeInTheDocument();
  });
});

function taxonomies() {
  return {
    taxonomies: {
      domains: [
        {
          id: "domain_data_ai",
          label: "Données et IA",
          occupations: [{ id: "occupation_data", label: "Data Analyst" }],
        },
        {
          id: "domain_software",
          label: "Ingénierie logicielle",
          occupations: [{ id: "occupation_backend", label: "Développeur backend" }],
        },
      ],
      sectors: [{ id: "sector_technology", label: "Technologies et numérique" }],
      benefits: [
        { id: "benefit_remote", label: "Télétravail" },
        { id: "benefit_meal", label: "Tickets restaurant" },
        { id: "benefit_profit", label: "Intéressement et participation" },
        { id: "benefit_leave", label: "RTT et congés supplémentaires" },
      ],
    },
  };
}

function statistics() {
  return {
    mode: "current_primary",
    current: {
      suppressed: false,
      sampleSize: 12,
      fixedCompensation: { medianEuros: 55_000, meanEuros: 56_500 },
      totalCompensation: { medianEuros: 58_500, meanEuros: 60_000 },
    },
    historical: {
      estimated: true,
      sampleSize: 40,
      fixedCompensation: { medianEuros: 48_000, meanEuros: 49_000 },
      totalCompensation: { medianEuros: 50_000, meanEuros: 51_000 },
    },
    evolution: { totalCompensationPercent: 18 },
    facets: {},
  };
}

function geographyFacet(
  value: string,
  sampleSize: number,
  totalMedian: number,
  fixedMedian: number,
  totalMean: number,
) {
  return {
    value,
    sampleSize,
    fixedCompensation: { medianEuros: fixedMedian, meanEuros: fixedMedian },
    totalCompensation: { medianEuros: totalMedian, meanEuros: totalMean },
  };
}
