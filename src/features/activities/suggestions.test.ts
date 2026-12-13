import { describe, it, expect } from "vitest";
import { suggestJob, suggestEmployer } from "./suggestions";
const domains = [
  {
    id: "domain_software",
    occupations: [
      { id: "occupation_software_engineer", label: "Ingénieur logiciel" },
      { id: "occupation_backend", label: "Développeur backend" },
      { id: "occupation_product_owner", label: "Product Owner" },
    ],
  },
];
describe("Activity suggestions", () => {
  it.each([
    "Développeur",
    "Tech lead",
    "Developpeur fullstak",
    "Ingénieur logicile",
    "fullstacck",
    "fullstxck",
  ])("handles %s", (title) => {
    expect(suggestJob(title, domains)?.occupationCategoryId).toBe("occupation_software_engineer");
  });
  it("keeps short names strict and prefers specific matches", () => {
    expect(suggestJob("PI", domains)).toBeUndefined();
    expect(suggestJob("Développeur backned", domains)?.occupationCategoryId).toBe(
      "occupation_backend",
    );
    expect(suggestEmployer("CHT", [])).toBeUndefined();
    expect(suggestEmployer("Capgemni", [])?.sectorCategoryId).toBe("sector_technology");
    expect(suggestEmployer("Credit Agriocle", [])?.organizationNature).toBe("cooperative");
  });
});
