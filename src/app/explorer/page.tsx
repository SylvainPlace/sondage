import type { Metadata } from "next";

import StatisticsExplorer, { type ExplorerFilters } from "@/features/explorer/StatisticsExplorer";

export const metadata: Metadata = {
  title: "Explorer les parcours · NIL Alumni",
  description: "Tendances agrégées et confidentielles des parcours de la communauté NIL.",
};

interface ExplorerPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ExplorerPage({ searchParams }: ExplorerPageProps) {
  const parameters = await searchParams;
  const initialFilters: Partial<ExplorerFilters> = {
    domainCategoryId: first(parameters.domain),
    occupationCategoryId: first(parameters.occupation),
    employmentCountryCode: first(parameters.country),
    workRegionCode: first(parameters.region),
    graduationYearBand: first(parameters.graduationYear),
    workRatioBand: first(parameters.workRatio),
  };
  return <StatisticsExplorer initialFilters={initialFilters} />;
}

function first(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}
