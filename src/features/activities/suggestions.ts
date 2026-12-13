function normalize(value: string) {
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
  const text = " " + normalize(title) + " ";
  const matches = domains.flatMap((d) =>
    d.occupations
      .filter(
        (o) =>
          !o.id.endsWith("_other") &&
          [o.label, ...(aliases[o.id] ?? []), ...(synonyms[o.id] ?? [])].some((label) =>
            text.includes(" " + normalize(label) + " "),
          ),
      )
      .map((o) => ({ domainCategoryId: d.id, occupationCategoryId: o.id })),
  );
  return matches.length === 1 ? matches[0] : undefined;
}
const organizations: [RegExp, string, string][] = [
  [
    /^(chu|chru|hopital public|centre hospitalier|aphp|ap hp)\b/,
    "sector_health_hospital",
    "public",
  ],
  [
    /^(doctolib|maincare|dedalus|cegedim|compugroup medical|softway medical)\b/,
    "sector_technology",
    "private",
  ],
  [/^(ars|agence regionale de sante|agence du numerique en sante)\b/, "sector_public", "public"],
  [/^(universite|cnrs|inria|college public|lycee public)\b/, "sector_education", "public"],
  [/^(mairie|minist[eè]re|prefecture|conseil departemental)\b/, "sector_public", "public"],
  [/^(sncf|ratp)\b/, "sector_transport", "public"],
  [/^(airbus|thales|safran|renault|stellantis|dassault aviation)\b/, "sector_industry", "private"],
  [
    /^(capgemini|sopra steria|atos|orange|microsoft|google|amazon web services|dassault systemes|ovhcloud|cgi)\b/,
    "sector_technology",
    "private",
  ],
  [/^(engie|totalenergies|schneider electric)\b/, "sector_energy", "private"],
  [/^(bnp paribas|societe generale|axa)\b/, "sector_finance", "private"],
  [/^(credit agricole|credit mutuel)\b/, "sector_finance", "cooperative"],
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
  const match = organizations.find(([pattern]) => pattern.test(text));
  if (match) return { sectorCategoryId: match[1], organizationNature: match[2] };
  return undefined;
}
