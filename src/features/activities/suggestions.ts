export function normalize(value: string) {
  return value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}
interface Domain {
  id: string;
  occupations: { id: string; label: string }[];
}
const aliases: Record<string, string[]> = {
  occupation_backend: ["back end", "backend"],
  occupation_frontend: ["front end", "frontend"],
  occupation_software_engineer: [
    "fullstack",
    "full stack",
    "software developer",
    "software engineer",
    "développeur logiciel",
    "développeuse logicielle",
  ],
  occupation_data_engineer: ["ingénieur data", "ingénieure data"],
  occupation_data_analyst: ["analyste de données"],
  occupation_devops: ["devops"],
  occupation_project_manager: ["project manager", "cheffe de projet"],
  occupation_product_owner: ["po"],
  occupation_security_engineer: ["cybersecurity engineer"],
  occupation_sre: ["sre"],
};
export function suggestJob(
  title: string,
  domains: Domain[],
  synonyms: Record<string, string[]> = {},
) {
  const text = normalize(title);
  if (!text) return;
  const words = text.split(" ");
  const score = (label: string) => {
    const key = normalize(label);
    if (!key) return 0;
    if (text === key) return 4;
    if ((" " + text + " ").includes(" " + key + " ")) return 3;
    if (oneEdit(text, key)) return 2;
    const width = key.split(" ").length;
    return words.some((_, i) => oneEdit(words.slice(i, i + width).join(" "), key)) ? 1 : 0;
  };
  const matches = domains.flatMap((d) =>
    d.occupations
      .filter((o) => !o.id.endsWith("_other"))
      .map((o) => ({
        category: { domainCategoryId: d.id, occupationCategoryId: o.id },
        rank: Math.max(
          ...[o.label, ...(aliases[o.id] ?? []), ...(synonyms[o.id] ?? [])].map(score),
        ),
      })),
  );
  const best = Math.max(0, ...matches.map((m) => m.rank));
  const winners = matches.filter((m) => m.rank === best);
  if (best) return winners.length === 1 ? winners[0]?.category : undefined;
  // Recurring generic titles in the legacy survey, after more specific roles.
  if (["developpeur", "developpeuse", "tech lead"].some((k) => text === k || oneEdit(text, k)))
    return matches.find((m) => m.category.occupationCategoryId === "occupation_software_engineer")
      ?.category;
  return undefined;
}

export function oneEdit(a: string, b: string) {
  if (Math.min(a.length, b.length) < 5 || Math.abs(a.length - b.length) > 1 || a === b)
    return false;
  if (a.length > b.length) return oneEdit(b, a);
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length < b.length) return a.slice(i) === b.slice(i + 1);
  return (
    a.slice(i + 1) === b.slice(i + 1) ||
    (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2))
  );
}
const organizations: [string, string, string][] = [
  ["chu|chru|hopital public|centre hospitalier|aphp|ap hp", "sector_health_hospital", "public"],
  [
    "doctolib|maincare|dedalus|cegedim|compugroup medical|softway medical",
    "sector_technology",
    "private",
  ],
  ["ars|agence regionale de sante|agence du numerique en sante", "sector_public", "public"],
  ["universite|cnrs|inria|college public|lycee public", "sector_education", "public"],
  ["mairie|ministere|prefecture|conseil departemental", "sector_public", "public"],
  ["sncf|ratp", "sector_transport", "public"],
  ["airbus|thales|safran|renault|stellantis|dassault aviation", "sector_industry", "private"],
  [
    "capgemini|sopra steria|atos|orange|microsoft|google|amazon web services|dassault systemes|ovhcloud|cgi",
    "sector_technology",
    "private",
  ],
  ["engie|totalenergies|schneider electric", "sector_energy", "private"],
  ["bnp paribas|societe generale|axa", "sector_finance", "private"],
  ["credit agricole|credit mutuel", "sector_finance", "cooperative"],
];
interface PriorEmployer {
  employerName?: string | null;
  sector: { id: string };
  organizationNature?: string | null;
}
export function suggestEmployer(name: string, prior: PriorEmployer[]) {
  const text = normalize(name);
  if (!text) return;
  const known = prior.filter((a) => normalize(a.employerName ?? "") === text);
  const first = known[0];
  if (
    first &&
    known.every(
      (a) => a.sector.id === first.sector.id && a.organizationNature === first.organizationNature,
    )
  )
    return {
      sectorCategoryId: first.sector.id,
      organizationNature: first.organizationNature ?? "",
    };
  const matches = (fuzzy: boolean) =>
    organizations.filter(([names]) =>
      names
        .split("|")
        .some((k) =>
          fuzzy
            ? oneEdit(text.split(" ").slice(0, k.split(" ").length).join(" "), k)
            : text === k || text.startsWith(k + " "),
        ),
    );
  const exact = matches(false);
  const candidates = exact.length ? exact : matches(true);
  const match = candidates.length === 1 ? candidates[0] : undefined;
  if (match) return { sectorCategoryId: match[1], organizationNature: match[2] };
  return undefined;
}
