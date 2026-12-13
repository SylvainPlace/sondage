"use client";

import { useEffect, useMemo, useState } from "react";

import { countries, countryLabel, frenchRegions } from "@/lib/work-location";
import AlumniSidebar from "@/components/navigation/AlumniSidebar";

import styles from "./StatisticsExplorer.module.css";

type Period = "current" | "historical" | "current_and_historical";
type TabKey = "compensation" | "occupations" | "sectors" | "geography" | "benefits";

interface Taxonomies {
  domains: Array<{ id: string; label: string; occupations: Array<{ id: string; label: string }> }>;
  sectors: Array<{ id: string; label: string }>;
  benefits: Array<{ id: string; label: string }>;
}

interface Aggregate {
  medianEuros: number | null;
  meanEuros: number | null;
}

interface StatisticsResult {
  currentAvailable?: boolean;
  mode: "historical_only" | "mixed_limited" | "current_primary";
  warning?: string;
  current?: {
    suppressed: boolean;
    threshold?: number;
    sampleSize?: number;
    fixedCompensation?: Aggregate;
    totalCompensation?: Aggregate;
  };
  historical?: {
    estimated: true;
    sampleSize: number;
    fixedCompensation: Aggregate;
    totalCompensation: Aggregate;
  };
  evolution?: { totalCompensationPercent: number | null };
  benefitInsights?: Array<{
    categoryId: string;
    sampleSize: number;
    averageNumeric: number | null;
    medianNumeric: number | null;
    medianEmployerSharePercent: number | null;
    fullyFundedCount: number | null;
    medianAnnualAmountEuros: number | null;
  }>;
  facets: Record<
    string,
    Array<{
      value: string;
      sampleSize: number;
      fixedCompensation: Aggregate;
      totalCompensation: Aggregate;
    }>
  >;
}

export interface ExplorerFilters {
  domainCategoryId: string;
  occupationCategoryId: string;
  sectorCategoryId: string;
  employmentCountryCode: string;
  workRegionCode: string;
  graduationYearBand: string;
  workRatioBand: string;
}

const emptyFilters: ExplorerFilters = {
  domainCategoryId: "",
  occupationCategoryId: "",
  sectorCategoryId: "",
  employmentCountryCode: "",
  workRegionCode: "",
  graduationYearBand: "",
  workRatioBand: "",
};
const tabs: Array<{ key: TabKey; label: string; dimension: string | null }> = [
  { key: "compensation", label: "Rémunération", dimension: null },
  { key: "occupations", label: "Métiers", dimension: "occupation" },
  { key: "sectors", label: "Secteurs", dimension: "sector" },
  { key: "geography", label: "Géographie", dimension: "geography" },
  { key: "benefits", label: "Avantages", dimension: "benefit" },
];
const euro = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
});

export default function StatisticsExplorer({
  initialFilters = {},
}: {
  initialFilters?: Partial<ExplorerFilters>;
}) {
  const [taxonomies, setTaxonomies] = useState<Taxonomies>({
    domains: [],
    sectors: [],
    benefits: [],
  });
  const [filters, setFilters] = useState<ExplorerFilters>({
    ...emptyFilters,
    ...initialFilters,
  });
  const [period, setPeriod] = useState<Period>(
    process.env.NEXT_PUBLIC_ISOLATED_BETA === "true" ? "historical" : "current_and_historical",
  );
  const [activeTab, setActiveTab] = useState<TabKey>("compensation");
  const [result, setResult] = useState<StatisticsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [drawerOpen, setDrawerOpen] = useState(false);
  const canCompare = result?.currentAvailable ?? result?.current?.suppressed === false;

  const activeDefinition = tabs.find((tab) => tab.key === activeTab) ?? tabs[0]!;
  const occupations = useMemo(() => {
    const domain = taxonomies.domains.find(
      (candidate) => candidate.id === filters.domainCategoryId,
    );
    return domain
      ? domain.occupations
      : taxonomies.domains.flatMap((candidate) => candidate.occupations);
  }, [filters.domainCategoryId, taxonomies.domains]);
  const categoryLabels = useMemo(
    () =>
      Object.fromEntries(
        [
          ...taxonomies.domains,
          ...taxonomies.domains.flatMap((domain) => domain.occupations),
          ...taxonomies.sectors,
          ...taxonomies.benefits,
        ].map((category) => [category.id, category.label]),
      ),
    [taxonomies],
  );

  useEffect(() => {
    let active = true;
    void fetch("/api/taxonomies")
      .then(async (response) => {
        if (!response.ok) throw new Error("taxonomies_unavailable");
        const payload = (await response.json()) as { taxonomies: Taxonomies };
        if (active) setTaxonomies(payload.taxonomies);
      })
      .catch(() => {
        if (active) setError("Les filtres ne sont pas disponibles.");
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError("");
    const apiFilters = toApiFilters(filters);
    let pending = false;
    const refresh = (background = true) => {
      if (pending || (background && document.hidden)) return;
      pending = true;
      void fetch("/api/statistics", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          dimensions: activeDefinition.dimension ? [activeDefinition.dimension] : [],
          measures: ["fixed_compensation", "total_compensation", "evolution"],
          period,
          filters: apiFilters,
        }),
      })
        .then(async (response) => {
          if (response.status === 401) {
            window.location.assign("/");
            return;
          }
          if (!response.ok) throw new Error("statistics_unavailable");
          const payload = (await response.json()) as StatisticsResult;
          if (!active) return;
          if (period === "current_and_historical" && payload.current?.suppressed) {
            setResult(null);
            setPeriod("historical");
            return;
          }
          setError("");
          setResult(payload);
        })
        .catch(() => {
          if (active && !background) setError("Les statistiques n’ont pas pu être chargées.");
        })
        .finally(() => {
          pending = false;
          if (active) setLoading(false);
        });
    };
    refresh(false);
    const refreshVisible = () => refresh();
    const timer = window.setInterval(refreshVisible, 60_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [activeDefinition.dimension, filters, period]);

  useEffect(() => {
    if (!drawerOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setDrawerOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [drawerOpen]);

  function updateFilter(key: keyof ExplorerFilters, value: string) {
    setFilters((current) => ({
      ...current,
      [key]: value,
      ...(key === "domainCategoryId" ? { occupationCategoryId: "" } : {}),
      ...(key === "employmentCountryCode" && value !== "FR" ? { workRegionCode: "" } : {}),
    }));
  }

  return (
    <div className={styles.shell}>
      <AlumniSidebar active="explorer" />
      <aside
        className={`${styles.filters} ${drawerOpen ? styles.filtersOpen : ""}`}
        aria-label="Filtres de l’explorateur"
      >
        <div className={styles.filterHeader}>
          <div>
            <span>Affiner</span>
            <h2>Le groupe observé</h2>
          </div>
          <button
            type="button"
            className={styles.closeFilters}
            onClick={() => setDrawerOpen(false)}
            aria-label="Fermer les filtres"
          >
            ×
          </button>
        </div>
        <FilterFields
          taxonomies={taxonomies}
          occupations={occupations}
          filters={filters}
          updateFilter={updateFilter}
        />
        <button type="button" className={styles.reset} onClick={() => setFilters(emptyFilters)}>
          Réinitialiser les filtres
        </button>
      </aside>
      {drawerOpen && (
        <button
          type="button"
          className={styles.scrim}
          aria-label="Fermer les filtres"
          onClick={() => setDrawerOpen(false)}
        />
      )}

      <main className={styles.main}>
        <section className={styles.intro}>
          <div>
            <h1>Explorer les parcours</h1>
            <p>Choisissez un groupe pour comparer ses métiers, ses salaires et ses avantages.</p>
          </div>
          <div className={styles.periodControl}>
            <label htmlFor="period">Période observée</label>
            <select
              id="period"
              value={period === "current_and_historical" && !canCompare ? "historical" : period}
              onChange={(event) => setPeriod(event.target.value as Period)}
            >
              <option value="current">Situations actuelles</option>
              <option value="historical">Historique</option>
              {canCompare && <option value="current_and_historical">Comparer les périodes</option>}
            </select>
          </div>
        </section>

        <button
          type="button"
          className={styles.openFilters}
          onClick={() => setDrawerOpen(true)}
          aria-expanded={drawerOpen}
        >
          Filtres <span>{activeFilterCount(filters) || ""}</span>
        </button>

        <div className={styles.tabs} role="tablist" aria-label="Thèmes statistiques">
          {tabs.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              onClick={() => setActiveTab(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <section className={styles.results} role="tabpanel" aria-label={activeDefinition.label}>
          {loading && <LoadingState />}
          {!loading && error && <ErrorState message={error} />}
          {!loading && !error && result && (
            <Results
              result={result}
              period={period}
              tab={activeDefinition}
              categoryLabels={categoryLabels}
            />
          )}
        </section>
      </main>
    </div>
  );
}

function FilterFields({
  taxonomies,
  occupations,
  filters,
  updateFilter,
}: {
  taxonomies: Taxonomies;
  occupations: Array<{ id: string; label: string }>;
  filters: ExplorerFilters;
  updateFilter: (key: keyof ExplorerFilters, value: string) => void;
}) {
  return (
    <div className={styles.filterFields}>
      <label>
        Domaine professionnel
        <select
          value={filters.domainCategoryId}
          onChange={(event) => updateFilter("domainCategoryId", event.target.value)}
        >
          <option value="">Tous les domaines</option>
          {taxonomies.domains.map((domain) => (
            <option key={domain.id} value={domain.id}>
              {domain.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Métier
        <select
          value={filters.occupationCategoryId}
          onChange={(event) => updateFilter("occupationCategoryId", event.target.value)}
        >
          <option value="">Tous les métiers</option>
          {occupations.map((occupation) => (
            <option key={occupation.id} value={occupation.id}>
              {occupation.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Secteur d’activité
        <select
          value={filters.sectorCategoryId}
          onChange={(event) => updateFilter("sectorCategoryId", event.target.value)}
        >
          <option value="">Tous les secteurs</option>
          {taxonomies.sectors.map((sector) => (
            <option key={sector.id} value={sector.id}>
              {sector.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Pays de travail
        <select
          value={filters.employmentCountryCode}
          onChange={(event) => updateFilter("employmentCountryCode", event.target.value)}
        >
          <option value="">Tous les pays</option>
          {countries.map(({ code, label }) => (
            <option key={code} value={code}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {(filters.employmentCountryCode === "" || filters.employmentCountryCode === "FR") && (
        <label>
          Région française
          <select
            value={filters.workRegionCode}
            onChange={(event) => updateFilter("workRegionCode", event.target.value)}
          >
            <option value="">Toutes les régions</option>
            {frenchRegions.map(([code, label]) => (
              <option key={code} value={code}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Promotion
        <select
          value={filters.graduationYearBand}
          onChange={(event) => updateFilter("graduationYearBand", event.target.value)}
        >
          <option value="">Toutes</option>
          <option value="before_2000">Avant 2000</option>
          <option value="2000_2009">2000–2009</option>
          <option value="2010_2019">2010–2019</option>
          <option value="2020_plus">Depuis 2020</option>
          <optgroup label="Promotion exacte">
            {Array.from(
              { length: new Date().getFullYear() - 1949 },
              (_, i) => new Date().getFullYear() - i,
            ).map((year) => (
              <option key={year} value={year}>
                {year}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <label>
        Temps de travail
        <select
          value={filters.workRatioBand}
          onChange={(event) => updateFilter("workRatioBand", event.target.value)}
        >
          <option value="">Tous</option>
          <option value="full_time">Temps plein</option>
          <option value="80_99">80–99 %</option>
          <option value="50_79">50–79 %</option>
          <option value="under_50">Moins de 50 %</option>
        </select>
      </label>
    </div>
  );
}

function Results({
  result,
  period,
  tab,
  categoryLabels,
}: {
  result: StatisticsResult;
  period: Period;
  tab: (typeof tabs)[number];
  categoryLabels: Record<string, string>;
}) {
  const currentSuppressed = period !== "historical" && result.current?.suppressed !== false;
  if (currentSuppressed)
    return (
      <PrivacyState
        threshold={result.current?.threshold ?? 3}
        hasHistory={Boolean(result.historical && result.historical.sampleSize >= 3)}
      />
    );
  const source = period === "historical" ? result.historical : result.current;
  const fixed = source?.fixedCompensation;
  const total = source?.totalCompensation;
  if (!source || !fixed || !total)
    return <ErrorState message="Aucun agrégat n’est disponible pour ce segment." />;
  const sampleSize = source.sampleSize ?? 0;
  if (period === "historical" && sampleSize === 0) {
    return <p className={styles.privacy}>Pas assez de réponses historiques pour ces critères.</p>;
  }
  const historical = period === "current_and_historical" ? result.historical : undefined;
  const facets = tab.dimension ? (result.facets[tab.dimension] ?? []) : [];
  if (period === "historical" && tab.key === "geography" && !facets.length) {
    return (
      <p className={styles.privacy}>
        La répartition géographique n’est pas disponible dans les réponses historiques.
      </p>
    );
  }
  if (tab.key === "benefits") {
    return (
      <section className={styles.benefitSection}>
        <span className={styles.eyebrow}>Avantages déclarés</span>
        <h2>Ce que proposent les employeurs</h2>
        {period === "historical" ? (
          <p>Le détail des avantages n’est pas disponible dans les réponses historiques.</p>
        ) : (
          <BenefitInsights insights={result.benefitInsights ?? []} labels={categoryLabels} />
        )}
        <p className={styles.interpretation}>
          Les groupes trop petits ne sont pas affichés. Les moyennes utilisent uniquement les
          réponses renseignées.
        </p>
      </section>
    );
  }
  return (
    <>
      {(result.warning || period === "historical") && (
        <div className={styles.warning}>
          <strong>
            {period === "historical" ? "Estimation historique" : "Échantillon limité"}
          </strong>
          <span>
            {period === "historical"
              ? "Ces montants représentent le centre d’anciennes tranches déclarées."
              : result.warning}
          </span>
        </div>
      )}
      <div className={styles.summary}>
        <Metric label="Rémunération totale médiane" value={formatEuro(total.medianEuros)} primary />
        <Metric label="Moyenne totale" value={formatEuro(total.meanEuros)} />
        <Metric label="Médiane fixe" value={formatEuro(fixed.medianEuros)} />
        {result.evolution?.totalCompensationPercent != null && (
          <Metric
            label="Évolution"
            value={formatPercent(result.evolution.totalCompensationPercent)}
          />
        )}
      </div>
      <div className={styles.visualGrid}>
        <section className={styles.chartCard}>
          <header>
            <div>
              <span className={styles.eyebrow}>{tab.label}</span>
              <h2>{chartTitle(tab.key)}</h2>
            </div>
            <small>{sampleSize} alumni dans l’échantillon</small>
          </header>
          {facets.length > 0 ? (
            tab.key === "geography" ? (
              <GeographyChart facets={facets} />
            ) : (
              <FacetChart facets={facets} labels={categoryLabels} />
            )
          ) : (
            <CompensationChart fixed={fixed} total={total} />
          )}
          <p className={styles.interpretation}>
            {tab.key === "compensation"
              ? "La médiane partage les rémunérations classées en deux moitiés."
              : "Les groupes trop petits ne sont pas affichés."}
          </p>
        </section>
        {historical &&
          historical.sampleSize > 0 &&
          historical.totalCompensation.medianEuros != null && (
            <aside className={styles.referenceCard}>
              <span className={styles.eyebrow}>Point de comparaison</span>
              <h2>{formatEuro(historical.totalCompensation.medianEuros)}</h2>
              <p>Médiane historique estimée sur {historical.sampleSize} réponses.</p>
              <div className={styles.referenceLine}>
                <span
                  style={{
                    width: `${comparisonWidth(total.medianEuros, historical.totalCompensation.medianEuros)}%`,
                  }}
                />
              </div>
              <small>Historique signalé comme estimation</small>
            </aside>
          )}
      </div>
    </>
  );
}

function BenefitInsights({
  insights,
  labels,
}: {
  insights: NonNullable<StatisticsResult["benefitInsights"]>;
  labels: Record<string, string>;
}) {
  if (insights.length === 0) return <p>Aucun avantage ne dépasse encore le seuil d’affichage.</p>;
  return (
    <div className={styles.benefitGrid} aria-label="Détail des avantages">
      {insights.map((insight) => (
        <article key={insight.categoryId}>
          <header>
            <h3>{labels[insight.categoryId] ?? insight.categoryId}</h3>
            <span>{insight.sampleSize} alumni</span>
          </header>
          {insight.categoryId === "benefit_remote" && insight.averageNumeric !== null && (
            <p>
              <strong>{insight.averageNumeric.toLocaleString("fr-FR")}</strong> jours de télétravail
              par semaine en moyenne
            </p>
          )}
          {insight.categoryId === "benefit_leave" && insight.medianNumeric !== null && (
            <p>
              <strong>{insight.medianNumeric.toLocaleString("fr-FR")}</strong> jours supplémentaires
              par an (médiane)
            </p>
          )}
          {insight.categoryId === "benefit_meal" && (
            <>
              {insight.fullyFundedCount !== null && (
                <p>
                  <strong>{insight.fullyFundedCount}</strong> alumni ont des tickets restaurant pris
                  en charge à 100 %
                </p>
              )}
              {insight.medianEmployerSharePercent !== null && (
                <p>
                  Part employeur médiane : <strong>{insight.medianEmployerSharePercent} %</strong>
                </p>
              )}
            </>
          )}
          {insight.categoryId === "benefit_profit" && insight.medianAnnualAmountEuros !== null && (
            <p>
              Montant annuel médian : <strong>{formatEuro(insight.medianAnnualAmountEuros)}</strong>
            </p>
          )}
          {insight.categoryId !== "benefit_remote" &&
            insight.categoryId !== "benefit_leave" &&
            insight.categoryId !== "benefit_meal" &&
            insight.categoryId !== "benefit_profit" && (
              <p>
                <strong>{insight.sampleSize}</strong> alumni déclarent cet avantage
              </p>
            )}
          {((insight.categoryId === "benefit_remote" && insight.averageNumeric === null) ||
            (insight.categoryId === "benefit_leave" && insight.medianNumeric === null) ||
            (insight.categoryId === "benefit_meal" &&
              insight.medianEmployerSharePercent === null &&
              insight.fullyFundedCount === null)) && (
            <p>Valeur détaillée insuffisamment renseignée.</p>
          )}
          {insight.categoryId === "benefit_profit" && insight.medianAnnualAmountEuros === null && (
            <p>Montant en euros insuffisamment renseigné.</p>
          )}
        </article>
      ))}
    </div>
  );
}

function Metric({
  label,
  value,
  primary = false,
}: {
  label: string;
  value: string;
  primary?: boolean;
}) {
  return (
    <article className={primary ? styles.metricPrimary : ""}>
      <span>{label}</span>
      <strong>{value}</strong>
    </article>
  );
}
function CompensationChart({ fixed, total }: { fixed: Aggregate; total: Aggregate }) {
  const max = Math.max(fixed.meanEuros ?? 0, total.meanEuros ?? 0, 1);
  return (
    <div className={styles.bars} aria-label="Comparaison des rémunérations moyennes">
      <div>
        <span>Fixe</span>
        <i style={{ width: `${((fixed.meanEuros ?? 0) / max) * 100}%` }} />
        <strong>{formatEuro(fixed.meanEuros)}</strong>
      </div>
      <div>
        <span>Total</span>
        <i style={{ width: `${((total.meanEuros ?? 0) / max) * 100}%` }} />
        <strong>{formatEuro(total.meanEuros)}</strong>
      </div>
    </div>
  );
}
function FacetChart({
  facets,
  labels,
}: {
  facets: NonNullable<StatisticsResult["facets"][string]>;
  labels: Record<string, string>;
}) {
  const maxMedian = Math.max(...facets.map((facet) => facet.totalCompensation.medianEuros ?? 0), 1);
  return (
    <div>
      <small className={styles.scaleLegend}>Barre · médiane totale relative</small>
      <div className={styles.facetGrid} aria-label="Salaires par catégorie">
        {facets.map((facet) => (
          <article key={facet.value}>
            <header>
              <span>{labels[facet.value] ?? facet.value.replaceAll("_", " ")}</span>
              <small>{facet.sampleSize} alumni</small>
            </header>
            <div className={styles.facetMedian}>
              <strong>{formatEuro(facet.totalCompensation.medianEuros)}</strong>
              <span>Médiane totale</span>
            </div>
            <dl>
              <div>
                <dt>Fixe médian</dt>
                <dd>{formatEuro(facet.fixedCompensation.medianEuros)}</dd>
              </div>
              <div>
                <dt>Total moyen</dt>
                <dd>{formatEuro(facet.totalCompensation.meanEuros)}</dd>
              </div>
            </dl>
            <i
              aria-label={`Médiane totale relative : ${formatEuro(facet.totalCompensation.medianEuros)}`}
              title="Médiane totale relative"
              style={{
                width: `${relativeSalaryWidth(facet.totalCompensation.medianEuros, maxMedian)}%`,
              }}
            />
          </article>
        ))}
      </div>
    </div>
  );
}

function GeographyChart({ facets }: { facets: NonNullable<StatisticsResult["facets"][string]> }) {
  const regions = facets.filter((facet) => facet.value.startsWith("region:"));
  const countries = facets.filter((facet) => facet.value.startsWith("country:"));
  const maxMedian = Math.max(
    ...regions.map((region) => region.totalCompensation.medianEuros ?? 0),
    1,
  );
  return (
    <div className={styles.geography} aria-label="Répartition géographique des alumni">
      <section>
        <span className={styles.geographyLabel}>France · par région</span>
        <small className={styles.scaleLegend}>Barre · médiane totale relative</small>
        <div className={styles.regionGrid}>
          {regions.map((region) => {
            const code = region.value.slice("region:".length);
            return (
              <article key={region.value}>
                <header>
                  <span>{regionLabel(code)}</span>
                  <small>{region.sampleSize} alumni</small>
                </header>
                <div className={styles.regionMedian}>
                  <strong>{formatEuro(region.totalCompensation.medianEuros)}</strong>
                  <span>Médiane totale</span>
                </div>
                <dl>
                  <div>
                    <dt>Fixe médian</dt>
                    <dd>{formatEuro(region.fixedCompensation.medianEuros)}</dd>
                  </div>
                  <div>
                    <dt>Total moyen</dt>
                    <dd>{formatEuro(region.totalCompensation.meanEuros)}</dd>
                  </div>
                </dl>
                <i
                  aria-label={`Médiane totale relative : ${formatEuro(region.totalCompensation.medianEuros)}`}
                  title="Médiane totale relative"
                  style={{
                    width: `${relativeSalaryWidth(region.totalCompensation.medianEuros, maxMedian)}%`,
                  }}
                />
              </article>
            );
          })}
          {regions.length === 0 && (
            <p>Aucune région ne dépasse encore le seuil de confidentialité.</p>
          )}
        </div>
      </section>
      <section>
        <span className={styles.geographyLabel}>International · par pays</span>
        <div className={styles.countryList}>
          {countries.map((country) => {
            const code = country.value.slice("country:".length);
            return (
              <article key={country.value}>
                <span>{countryLabel(code)}</span>
                <strong>{country.sampleSize} alumni</strong>
              </article>
            );
          })}
          {countries.length === 0 && (
            <p>Aucun pays ne dépasse encore le seuil de confidentialité.</p>
          )}
        </div>
      </section>
    </div>
  );
}

function regionLabel(code: string): string {
  return frenchRegions.find(([regionCode]) => regionCode === code)?.[1] ?? code;
}
function relativeSalaryWidth(value: number | null, maximum: number): number {
  return value === null ? 0 : Math.min(100, (value / maximum) * 100);
}
function PrivacyState({ threshold, hasHistory }: { threshold: number; hasHistory: boolean }) {
  return (
    <section className={styles.privacy}>
      <h2>Moins de {threshold} alumni correspondent à ces critères.</h2>
      <p>
        {hasHistory
          ? "Choisissez « Historique » dans la période observée pour voir les réponses des anciens sondages."
          : "Retirez un filtre pour élargir le groupe."}
      </p>
    </section>
  );
}
function LoadingState() {
  return (
    <div className={styles.loading} aria-live="polite">
      <span aria-hidden="true" />
      Calcul des agrégats…
    </div>
  );
}
function ErrorState({ message }: { message: string }) {
  return (
    <div className={styles.error} role="alert">
      {message}
    </div>
  );
}

function toApiFilters(filters: ExplorerFilters): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  if (filters.domainCategoryId) result.domainCategoryIds = [filters.domainCategoryId];
  if (filters.occupationCategoryId) result.occupationCategoryIds = [filters.occupationCategoryId];
  if (filters.sectorCategoryId) result.sectorCategoryIds = [filters.sectorCategoryId];
  if (filters.employmentCountryCode)
    result.employmentCountryCodes = [filters.employmentCountryCode];
  if (filters.workRegionCode) result.workRegionCodes = [filters.workRegionCode];
  if (/^\d{4}$/.test(filters.graduationYearBand))
    result.graduationYears = [filters.graduationYearBand];
  else if (filters.graduationYearBand) result.graduationYearBands = [filters.graduationYearBand];
  if (filters.workRatioBand) result.workRatioBands = [filters.workRatioBand];
  return result;
}
function activeFilterCount(filters: ExplorerFilters) {
  return Object.values(filters).filter(Boolean).length;
}
function formatEuro(value: number | null | undefined) {
  return value == null ? "—" : euro.format(value);
}
function formatPercent(value: number | null | undefined) {
  return value == null
    ? "—"
    : `${value >= 0 ? "+" : "−"}${Math.abs(value).toLocaleString("fr-FR")} %`;
}
function chartTitle(tab: TabKey) {
  return {
    compensation: "Fixe et rémunération totale",
    occupations: "Métiers représentés",
    sectors: "Secteurs d’activité",
    geography: "Géographies de travail",
    benefits: "Repères de rémunération et avantages",
  }[tab];
}
function comparisonWidth(current: number | null, historical: number | null) {
  if (!current || !historical) return 0;
  return Math.min(100, (historical / current) * 100);
}
