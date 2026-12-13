import AlumniSidebar from "@/components/navigation/AlumniSidebar";

import styles from "./AlumniCockpit.module.css";

export interface CockpitData {
  profile: {
    displayName: string | null;
    graduationYear: number | null;
    completionPercent: number;
  };
  primaryActivity: {
    id: string;
    jobTitle: string;
    employerName: string | null;
    occupation: { id: string; label: string };
    domain: { id: string; label: string };
    sector: { id: string; label: string };
    employmentCountryCode: string;
    freshness: "recent" | "needs_confirmation" | "historical";
    lastConfirmedOn: string | null;
    snapshot: {
      observedOn: string;
      fixedCompensationEuros: number | null;
      totalCompensationEuros: number | null;
      workRatioPercent: number;
    };
  } | null;
  change: {
    previousObservedOn: string;
    fixedCompensationDeltaEuros: number;
    totalCompensationDeltaEuros: number;
    jobTitleChanged: boolean;
  } | null;
  comparison: {
    suppressed: boolean;
    sampleSize?: number;
    medianTotalCompensationEuros?: number | null;
    meanTotalCompensationEuros?: number;
    criteria: string[];
    filters?: {
      domainCategoryIds?: string[];
      occupationCategoryIds?: string[];
      employmentCountryCodes?: string[];
      workRegionCodes?: string[];
      graduationYearBands?: string[];
      workRatioBands?: string[];
    };
    metrics?: {
      remote: { own: number | null; group: number | null };
      leave: { own: number | null; group: number | null };
    };
  } | null;
  trends: { totalCompensationEvolutionPercent: number | null } | null;
  missingFields: string[];
}

const euros = new Intl.NumberFormat("fr-FR", {
  style: "currency",
  currency: "EUR",
  maximumFractionDigits: 0,
});
const dates = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});

export default function AlumniCockpit({ data }: { data: CockpitData }) {
  const activity = data.primaryActivity;
  const firstName = data.profile.displayName?.trim().split(/\s+/)[0] ?? "";

  return (
    <div className={styles.shell}>
      <AlumniSidebar active="cockpit" />

      <main className={styles.main}>
        <section className={styles.intro}>
          <div>
            <h1>Bonjour{firstName ? ` ${firstName}` : ""}</h1>
          </div>
          <a
            className={styles.primaryAction}
            href={activity ? `/contribution?activity=${activity.id}` : "/contribution"}
          >
            {activity ? "Actualiser ma situation" : "Ajouter ma situation"}
          </a>
        </section>

        {!activity ? <EmptyCockpit /> : <CurrentCockpit data={data} activity={activity} />}
      </main>
    </div>
  );
}

function EmptyCockpit() {
  return (
    <section className={styles.emptyState}>
      <div>
        <h2>Ma première activité</h2>
        <p>Renseignez votre poste pour le comparer aux parcours des autres alumni.</p>
      </div>
      <a href="/contribution">Décrire ma situation</a>
    </section>
  );
}

function CurrentCockpit({
  data,
  activity,
}: {
  data: CockpitData;
  activity: NonNullable<CockpitData["primaryActivity"]>;
}) {
  const freshness = freshnessContent(activity);
  return (
    <>
      <section
        className={`${styles.freshness} ${styles[activity.freshness]}`}
        aria-label="Fraîcheur de la situation"
      >
        <span className={styles.statusDot} aria-hidden="true" />
        <strong>{freshness.label}</strong>
        <span>{freshness.detail}</span>
        {activity.freshness !== "recent" && (
          <a href={`/contribution?activity=${activity.id}`}>{freshness.action}</a>
        )}
      </section>

      <div className={styles.primaryGrid}>
        <article className={styles.situationCard}>
          <header>
            <span className={styles.eyebrow}>Situation actuelle</span>
            <small>{activity.domain.label}</small>
          </header>
          <h2>{activity.jobTitle}</h2>
          <p className={styles.employer}>
            {activity.employerName ?? "Organisation non renseignée"} · {activity.sector.label}
          </p>
          <dl>
            <div>
              <dt>Fixe annuel</dt>
              <dd>{formatEuros(activity.snapshot.fixedCompensationEuros)}</dd>
            </div>
            <div>
              <dt>Total annuel</dt>
              <dd>{formatEuros(activity.snapshot.totalCompensationEuros)}</dd>
            </div>
            <div>
              <dt>Métier</dt>
              <dd>{activity.occupation.label}</dd>
            </div>
            <div>
              <dt>Temps de travail</dt>
              <dd>{activity.snapshot.workRatioPercent} %</dd>
            </div>
          </dl>
          <a href="/contribution#activites">
            Consulter mon historique <span aria-hidden="true">→</span>
          </a>
        </article>

        <JourneyComparison comparison={data.comparison} activity={activity} />
      </div>

      <div className={styles.secondaryGrid}>
        <ChangePanel change={data.change} />
        <TrendPanel trends={data.trends} />
        <CompletionPanel
          missingFields={data.missingFields}
          completion={data.profile.completionPercent}
        />
      </div>
    </>
  );
}

function JourneyComparison({
  comparison,
  activity,
}: {
  comparison: CockpitData["comparison"];
  activity: NonNullable<CockpitData["primaryActivity"]>;
}) {
  if (!comparison || comparison.suppressed) {
    return (
      <section className={styles.comparison}>
        <h2>Moins de 3 alumni correspondent à ces critères.</h2>
        <a href="/explorer">Explorer des critères plus larges</a>
      </section>
    );
  }
  const metrics = [
    {
      label: "Rémunération totale",
      own: activity.snapshot.totalCompensationEuros,
      group: comparison.medianTotalCompensationEuros ?? null,
      format: (value: number) => euros.format(value),
      note: "Médiane annuelle du groupe",
    },
    {
      label: "Télétravail",
      own: comparison.metrics?.remote.own ?? null,
      group: comparison.metrics?.remote.group ?? null,
      format: (value: number) => `${value.toLocaleString("fr-FR")} j/semaine`,
      note: "Moyenne du groupe",
    },
    {
      label: "RTT et congés supplémentaires",
      own: comparison.metrics?.leave.own ?? null,
      group: comparison.metrics?.leave.group ?? null,
      format: (value: number) => `${value.toLocaleString("fr-FR")} j/an`,
      note: "Médiane du groupe",
    },
  ];
  return (
    <section className={styles.comparison}>
      <h2 id="journey-comparison-title">Comparer mon parcours</h2>
      <table aria-labelledby="journey-comparison-title">
        <thead>
          <tr>
            <th scope="col">Indicateur</th>
            <th scope="col">Vous</th>
            <th scope="col">Groupe</th>
          </tr>
        </thead>
        <tbody>
          {metrics.map((metric) => (
            <tr key={metric.label}>
              <th scope="row">
                {metric.label}
                <small>{metric.note}</small>
              </th>
              <td>{metric.own === null ? "Non renseigné" : metric.format(metric.own)}</td>
              <td>{metric.group === null ? "Moins de 3 réponses" : metric.format(metric.group)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        <strong>{comparison.sampleSize} alumni comparables</strong> ·{" "}
        {comparison.criteria.join(" · ")}
      </p>
      <a href={explorerHref(comparison.filters)}>Comprendre ce groupe →</a>
    </section>
  );
}

function explorerHref(filters: NonNullable<CockpitData["comparison"]>["filters"]): string {
  if (!filters) return "/explorer";
  const parameters = new URLSearchParams();
  const mappings = [
    ["domain", filters.domainCategoryIds?.[0]],
    ["occupation", filters.occupationCategoryIds?.[0]],
    ["country", filters.employmentCountryCodes?.[0]],
    ["region", filters.workRegionCodes?.[0]],
    ["graduationYear", filters.graduationYearBands?.[0]],
    ["workRatio", filters.workRatioBands?.[0]],
  ] as const;
  for (const [key, value] of mappings) {
    if (value) parameters.set(key, value);
  }
  const query = parameters.toString();
  return query ? `/explorer?${query}` : "/explorer";
}

function ChangePanel({ change }: { change: CockpitData["change"] }) {
  return (
    <section className={styles.insightCard}>
      <p className={styles.eyebrow}>Depuis votre dernier relevé</p>
      {change ? (
        <>
          <h2>{signedEuros(change.totalCompensationDeltaEuros)}</h2>
          <p>
            {change.totalCompensationDeltaEuros >= 0 ? "de progression" : "d’évolution"} depuis
            votre relevé du {formatDate(change.previousObservedOn)}.
          </p>
          {change.jobTitleChanged && <small>Votre intitulé de poste a également changé.</small>}
        </>
      ) : (
        <>
          <h2>Premier relevé</h2>
          <p>Votre évolution apparaîtra après un deuxième relevé.</p>
        </>
      )}
    </section>
  );
}

function TrendPanel({ trends }: { trends: CockpitData["trends"] }) {
  return (
    <section className={styles.insightCard}>
      <p className={styles.eyebrow}>Évolution du salaire du groupe</p>
      {trends?.totalCompensationEvolutionPercent != null ? (
        <>
          <h2>{signedPercent(trends.totalCompensationEvolutionPercent)}</h2>
          <p>Variation de la rémunération totale moyenne depuis l’enquête précédente.</p>
        </>
      ) : (
        <>
          <h2>Évolution indisponible</h2>
          <p>Les données disponibles ne permettent pas de comparer les deux périodes.</p>
        </>
      )}
    </section>
  );
}

function CompletionPanel({
  missingFields,
  completion,
}: {
  missingFields: string[];
  completion: number;
}) {
  return (
    <section className={styles.insightCard}>
      <p className={styles.eyebrow}>Profil · {completion} %</p>
      {missingFields.length > 0 ? (
        <>
          <h2>À compléter</h2>
          <p>Champ à renseigner — {missingFields[0]}</p>
          <a href="/profil">Compléter mon profil</a>
        </>
      ) : (
        <>
          <h2>Profil complet</h2>
          <p>Tous les champs de votre profil sont renseignés.</p>
        </>
      )}
    </section>
  );
}

function freshnessContent(activity: NonNullable<CockpitData["primaryActivity"]>) {
  const eventOn = activity.lastConfirmedOn ?? activity.snapshot.observedOn;
  if (activity.freshness === "recent")
    return {
      label: "Situation à jour",
      detail: `${activity.lastConfirmedOn ? "Confirmée" : "Actualisée"} le ${formatDate(eventOn)}`,
      action: "",
    };
  if (activity.freshness === "needs_confirmation")
    return {
      label: "À confirmer",
      detail: `Dernière mise à jour le ${formatDate(eventOn)}`,
      action: "Confirmer maintenant",
    };
  return {
    label: "Situation historique",
    detail: `Dernière mise à jour le ${formatDate(eventOn)}`,
    action: "Actualiser ma situation",
  };
}

function formatDate(value: string): string {
  return dates.format(new Date(`${value}T00:00:00.000Z`));
}
function formatEuros(value: number | null): string {
  return value === null ? "Non renseigné" : euros.format(value);
}
function signedEuros(value: number): string {
  return `${value >= 0 ? "+" : "−"}${euros.format(Math.abs(value))}`;
}
function signedPercent(value: number): string {
  return `${value >= 0 ? "+" : "−"}${Math.abs(value).toLocaleString("fr-FR")} %`;
}
