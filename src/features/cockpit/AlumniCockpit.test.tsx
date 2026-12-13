import "@testing-library/jest-dom/vitest";

import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import AlumniCockpit, { type CockpitData } from "./AlumniCockpit";

const currentData: CockpitData = {
  profile: { displayName: "Sophie Martin", graduationYear: 2018, completionPercent: 92 },
  primaryActivity: {
    id: "activity_1",
    jobTitle: "Lead Data Engineer",
    employerName: "CHU de Lille",
    occupation: { id: "occupation_data_engineer", label: "Data Engineer" },
    domain: { id: "domain_data_ai", label: "Données et IA" },
    sector: { id: "sector_health", label: "Santé" },
    employmentCountryCode: "FR",
    freshness: "recent",
    lastConfirmedOn: "2026-07-18",
    snapshot: {
      observedOn: "2026-07-18",
      fixedCompensationEuros: 57_800,
      totalCompensationEuros: 62_400,
      workRatioPercent: 100,
    },
  },
  change: {
    previousObservedOn: "2025-07-12",
    fixedCompensationDeltaEuros: 4_300,
    totalCompensationDeltaEuros: 4_900,
    jobTitleChanged: true,
  },
  comparison: {
    suppressed: false,
    sampleSize: 54,
    medianTotalCompensationEuros: 58_900,
    meanTotalCompensationEuros: 60_100,
    criteria: ["Même métier", "France", "Temps plein"],
    metrics: {
      remote: { own: 2, group: 2.5 },
      leave: { own: 10, group: 12 },
    },
    filters: {
      occupationCategoryIds: ["occupation_data_engineer"],
      employmentCountryCodes: ["FR"],
      workRatioBands: ["full_time"],
    },
  },
  trends: { totalCompensationEvolutionPercent: 8.6 },
  missingFields: ["Valeur annuelle des avantages"],
};

describe("AlumniCockpit", () => {
  it("presents the current situation, its freshness and the explained change", () => {
    render(<AlumniCockpit data={currentData} />);

    expect(screen.getByRole("heading", { name: /bonjour sophie/i })).toBeVisible();
    expect(screen.getByText("Lead Data Engineer")).toBeVisible();
    expect(screen.getByText(/confirmée le 18 juillet 2026/i)).toBeVisible();
    expect(screen.getByRole("heading", { name: /4.900.*€/i })).toBeVisible();
    expect(screen.getByText(/depuis votre relevé du 12 juillet 2025/i)).toBeVisible();
    expect(screen.getByRole("table", { name: "Comparer mon parcours" })).toBeVisible();
    expect(screen.getByText(/58.900.*€/)).toBeVisible();
    expect(screen.getByText(/54 alumni comparables/i)).toBeVisible();
    expect(screen.getByRole("heading", { name: /comparer mon parcours/i })).toBeVisible();
    expect(screen.getByText("2,5 j/semaine")).toBeVisible();
    expect(screen.getByText("12 j/an")).toBeVisible();
    expect(screen.getByRole("link", { name: /comprendre ce groupe/i })).toHaveAttribute(
      "href",
      "/explorer?occupation=occupation_data_engineer&country=FR&workRatio=full_time",
    );
    expect(screen.getByRole("link", { name: /actualiser ma situation/i })).toHaveAttribute(
      "href",
      "/contribution?activity=activity_1",
    );
  });

  it("guides an alumni with no activity toward the first useful action", () => {
    render(
      <AlumniCockpit
        data={{
          profile: { displayName: null, graduationYear: null, completionPercent: 0 },
          primaryActivity: null,
          change: null,
          comparison: null,
          trends: null,
          missingFields: ["Année de diplôme", "Spécialité de formation"],
        }}
      />,
    );

    expect(screen.getByRole("heading", { name: /ma première activité/i })).toBeVisible();
    expect(screen.getByRole("link", { name: /décrire ma situation/i })).toHaveAttribute(
      "href",
      "/contribution",
    );
  });

  it("makes an old situation actionable without revealing a masked comparison", () => {
    render(
      <AlumniCockpit
        data={{
          ...currentData,
          primaryActivity: {
            ...currentData.primaryActivity!,
            freshness: "needs_confirmation",
            lastConfirmedOn: "2024-07-18",
          },
          change: null,
          comparison: { suppressed: true, criteria: ["Même domaine · Données et IA"] },
        }}
      />,
    );

    expect(screen.getByText("À confirmer")).toBeVisible();
    expect(screen.getByRole("link", { name: /confirmer maintenant/i })).toHaveAttribute(
      "href",
      "/contribution?activity=activity_1",
    );
    expect(screen.getByRole("heading", { name: /moins de 3 alumni correspondent/i })).toBeVisible();
    expect(screen.getByRole("heading", { name: /premier relevé/i })).toBeVisible();
    expect(screen.queryByRole("heading", { name: /comparer mon parcours/i })).toBeNull();
  });

  it("does not invent a group benefit value when too few alumni reported it", () => {
    render(
      <AlumniCockpit
        data={{
          ...currentData,
          comparison: {
            ...currentData.comparison!,
            metrics: { remote: { own: 2, group: null }, leave: { own: null, group: null } },
          },
        }}
      />,
    );

    expect(screen.getAllByText("Moins de 3 réponses")).toHaveLength(2);
  });

  it("opens the Explorer with the same region and graduation filters", () => {
    render(
      <AlumniCockpit
        data={{
          ...currentData,
          comparison: {
            ...currentData.comparison!,
            filters: {
              ...currentData.comparison!.filters,
              workRegionCodes: ["FR-HDF"],
              graduationYearBands: ["2010_2019"],
            },
          },
        }}
      />,
    );

    expect(screen.getByRole("link", { name: /comprendre ce groupe/i })).toHaveAttribute(
      "href",
      "/explorer?occupation=occupation_data_engineer&country=FR&region=FR-HDF&graduationYear=2010_2019&workRatio=full_time",
    );
  });

  it("never presents a missing salary median as zero", () => {
    render(
      <AlumniCockpit
        data={{
          ...currentData,
          comparison: {
            ...currentData.comparison!,
            medianTotalCompensationEuros: null,
          },
        }}
      />,
    );

    expect(screen.getByText("Moins de 3 réponses")).toBeVisible();
    expect(screen.queryByText("0 €")).toBeNull();
  });
});
