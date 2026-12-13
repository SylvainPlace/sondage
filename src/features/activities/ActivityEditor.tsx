"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { FormEvent } from "react";

import {
  countries,
  countryCode,
  countryLabel,
  frenchRegions,
  nearbyCountries,
} from "@/lib/work-location";
import { suggestEmployer, suggestJob } from "./suggestions";
import { deriveActivityFreshness } from "./freshness";
import type { ActivityFreshness } from "./freshness";
import styles from "./ActivityEditor.module.css";

interface Option {
  id: string;
  label: string;
}

interface DomainOption extends Option {
  occupations: Option[];
}

interface BenefitOption extends Option {
  valueType: "count" | "amount" | "boolean" | "percentage" | "text";
  defaultUnit: string | null;
}

interface BenefitValue {
  id?: string;
  categoryId: string;
  label?: string;
  valueType?: string;
  rawLabel?: string | null;
  numericValue?: number | null;
  amount?: number | null;
  currency?: string | null;
  textValue?: string | null;
  present?: boolean | null;
  employerSharePercent?: number | null;
  unit?: string | null;
}

interface Activity {
  id: string;
  isPrimary?: boolean;
  startedOn: string | null;
  endedOn?: string | null;
  employerName?: string | null;
  employmentRelation: string;
  organizationNature: string | null;
  domain: Option;
  occupation: Option;
  jobTitle: string;
  sector: Option;
  employmentCountryCode: string;
  workRegionCode?: string | null;
  currentSnapshot: {
    id?: string;
    observedOn: string;
    fixedCompensationEuros: number;
    variableCompensationKnown: boolean;
    variableCompensationEuros: number | null;
    workRatioPercent: number;
    weeklyHours: number;
    currency: string;
  };
}

interface ActivitiesResponse {
  activities: Activity[];
  options: {
    synonyms?: Record<string, string[]>;
    domains: DomainOption[];
    sectors: Option[];
    benefits?: BenefitOption[];
  };
}

interface ActivityForm {
  employmentRelation: string;
  organizationNature: string;
  employerName: string;
  domainCategoryId: string;
  otherDomainValue: string;
  occupationCategoryId: string;
  otherOccupationValue: string;
  jobTitle: string;
  sectorCategoryId: string;
  otherSectorValue: string;
  employmentCountryCode: string;
  workRegionCode?: string | null;
  startedOn: string;
  observedOn: string;
  fixedCompensationEuros: string;
  compensationCurrency: string;
  variableCompensationKnown: boolean;
  variableCompensationEuros: string;
  workRatioPercent: string;
  weeklyHours: string;
  workMode: string;
  remoteDaysPerWeek: string;
  benefits: Record<string, BenefitValue>;
}

interface HistorySnapshot {
  id: string;
  observedOn: string;
  recordedAt?: string;
  jobTitle: string;
  employmentRelation: string;
  organizationNature: string | null;
  sector: Option;
  employmentCountryCode: string;
  workRegionCode?: string | null;
  fixedCompensationEuros: number;
  variableCompensationKnown: boolean;
  variableCompensationEuros: number | null;
  workRatioPercent: number;
  weeklyHours: number;
  currency: string;
  fixedCompensation?: { amount: number; minor: number; currency: string };
  variableCompensation?: {
    known: boolean;
    amount: number | null;
    minor: number | null;
    currency: string;
  };
  conversion?: {
    fixedEurMinor: number;
    variableEurMinor: number | null;
    rateMillionths: number | null;
    rateDate: string | null;
    source: string | null;
  };
  workSchedule?: {
    workRatioPercent: number;
    weeklyHours: number;
    fullTimeEquivalentEurMinor: number | null;
    workMode: string | null;
    remoteDaysPerWeek: number | null;
  };
  benefits?: BenefitValue[];
}

interface ActivityHistory {
  activityId: string;
  snapshots: HistorySnapshot[];
  confirmations: Array<{ id: string; confirmedOn: string; recordedAt?: string }>;
  freshness: { lastUpdatedOn: string | null; status: ActivityFreshness | null };
}

type TaxonomyKind = "domain" | "occupation" | "sector";

interface PendingSuggestion {
  kind: TaxonomyKind;
  rawValue: string;
  suggestedCategory: Option;
}

interface ResolutionResponse {
  resolution?: {
    status: "matched" | "suggestion" | "proposed";
    rawValue: string;
    category?: Option;
    suggestedCategory?: Option;
  };
  error?: { message?: string };
}

const relationLabels: Record<string, string> = {
  permanent: "CDI",
  fixed_term: "CDD",
  civil_servant: "Fonctionnaire",
  public_contract: "Contractuel public",
  independent: "Indépendant",
  apprenticeship: "Alternance",
  internship: "Stage",
  volunteer: "Volontariat",
  other: "Autre",
};

const organizationNatureLabels: Record<string, string> = {
  private: "Entreprise privée",
  public: "Organisme public",
  association: "Association",
  cooperative: "Coopérative",
  independent: "Structure indépendante",
};

export default function ActivityEditor() {
  const [activities, setActivities] = useState<Activity[]>([]);
  const [domains, setDomains] = useState<DomainOption[]>([]);
  const [sectors, setSectors] = useState<Option[]>([]);
  const [benefitOptions, setBenefitOptions] = useState<BenefitOption[]>([]);
  const [form, setForm] = useState<ActivityForm>(() => emptyForm());
  const [editingId, setEditingId] = useState<string | null>(null);
  const [snapshotActivityId, setSnapshotActivityId] = useState<string | null>(null);
  const [historyByActivity, setHistoryByActivity] = useState<Record<string, ActivityHistory>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [unauthorized, setUnauthorized] = useState(false);
  const [error, setError] = useState("");
  const [created, setCreated] = useState(false);
  const [synonyms, setSynonyms] = useState<Record<string, string[]>>({});
  const [notice, setNotice] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [pendingSuggestion, setPendingSuggestion] = useState<PendingSuggestion | null>(null);
  const [resolvedCustomValues, setResolvedCustomValues] = useState<Record<string, true>>({});

  const occupations = useMemo(
    () => domains.find((domain) => domain.id === form.domainCategoryId)?.occupations ?? [],
    [domains, form.domainCategoryId],
  );

  useEffect(() => {
    let active = true;
    void fetch("/api/activities")
      .then(async (response) => {
        if (response.status === 401) {
          if (active) setUnauthorized(true);
          return;
        }
        if (!response.ok) throw new Error("Impossible de charger vos activités.");
        const result = (await response.json()) as ActivitiesResponse;
        if (active) {
          setActivities(result.activities);
          setDomains(result.options.domains);
          setSectors(result.options.sectors);
          setSynonyms(result.options.synonyms ?? {});
          setBenefitOptions(
            (result.options.benefits ?? []).filter((b) => b.id !== "benefit_remote"),
          );
        }
      })
      .catch((caught: unknown) => {
        if (active) setError(messageFrom(caught));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (activities.length === 0) return;
    let active = true;
    void Promise.all(
      activities.map(async (activity) => {
        try {
          const response = await fetch(
            `/api/activities/${encodeURIComponent(activity.id)}/snapshots`,
          );
          if (!response || !response.ok) return [activity.id, fallbackHistory(activity)] as const;
          const result = (await response.json().catch(() => ({}))) as Partial<ActivityHistory>;
          return [activity.id, normalizeHistory(activity, result)] as const;
        } catch {
          return [activity.id, fallbackHistory(activity)] as const;
        }
      }),
    ).then((entries) => {
      if (!active) return;
      setHistoryByActivity(Object.fromEntries(entries));
    });
    return () => {
      active = false;
    };
  }, [activities]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(""), 4_500);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  useEffect(() => {
    if (!loading && window.location.hash === "#activites")
      document.getElementById("activites")?.scrollIntoView?.();
  }, [loading]);

  const learnedJob = useRef("");
  const learnedEmployer = useRef("");
  useEffect(() => {
    if (form.domainCategoryId || form.occupationCategoryId || editingId || snapshotActivityId)
      return;
    const title = form.jobTitle;
    return queryCommunity("job", title, (result) => {
      const domain = domains.find((d) => d.id === result.domainCategoryId);
      const occupation = domain?.occupations.find((o) => o.id === result.occupationCategoryId);
      if (!domain || !occupation) return;
      learnedJob.current = title;
      setForm((current) =>
        current.jobTitle === title && !current.domainCategoryId && !current.occupationCategoryId
          ? { ...current, domainCategoryId: domain.id, occupationCategoryId: occupation.id }
          : current,
      );
    });
  }, [
    form.jobTitle,
    form.domainCategoryId,
    form.occupationCategoryId,
    domains,
    editingId,
    snapshotActivityId,
  ]);
  useEffect(() => {
    if (form.sectorCategoryId || form.organizationNature || editingId || snapshotActivityId) return;
    const name = form.employerName;
    return queryCommunity("employer", name, (result) => {
      const sector = sectors.find((s) => s.id === result.sectorCategoryId);
      const nature = result.organizationNature;
      if (!sector || !nature || !Object.hasOwn(organizationNatureLabels, nature)) return;
      learnedEmployer.current = name;
      setForm((current) =>
        current.employerName === name && !current.sectorCategoryId && !current.organizationNature
          ? { ...current, sectorCategoryId: sector.id, organizationNature: nature }
          : current,
      );
    });
  }, [
    form.employerName,
    form.sectorCategoryId,
    form.organizationNature,
    sectors,
    editingId,
    snapshotActivityId,
  ]);

  function updateTitle(jobTitle: string) {
    const match = suggestJob(jobTitle, domains, synonyms);
    const before = suggestJob(form.jobTitle, domains, synonyms);
    const clear =
      (learnedJob.current && learnedJob.current === form.jobTitle) ||
      (before && before.occupationCategoryId === form.occupationCategoryId)
        ? { domainCategoryId: "", occupationCategoryId: "" }
        : {};
    learnedJob.current = "";
    setForm({ ...form, jobTitle, ...(match ?? clear) });
  }
  function updateEmployer(employerName: string) {
    const match = suggestEmployer(employerName, activities);
    const before = suggestEmployer(form.employerName, activities);
    const clear =
      (learnedEmployer.current && learnedEmployer.current === form.employerName) ||
      (before &&
        before.sectorCategoryId === form.sectorCategoryId &&
        before.organizationNature === form.organizationNature)
        ? { sectorCategoryId: "", organizationNature: "" }
        : {};
    learnedEmployer.current = "";
    setForm({
      ...form,
      employerName,
      ...(match && sectors.some((s) => s.id === match.sectorCategoryId) ? match : clear),
    });
  }
  const otherCountry = !nearbyCountries.includes(form.employmentCountryCode);
  const code = countryCode(form.employmentCountryCode);
  async function saveActivity(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFieldErrors({});
    if (!code) {
      setError("Choisissez un pays de la liste ou saisissez son nom ou son code à deux lettres.");
      return;
    }
    if (snapshotActivityId) {
      if (
        !form.fixedCompensationEuros ||
        (form.variableCompensationKnown && !form.variableCompensationEuros)
      ) {
        setError("Indiquez le salaire fixe et, si elle est connue, la part variable.");
        return;
      }
      await saveSnapshot();
      return;
    }
    setSaving(true);
    setError("");
    setFieldErrors({});
    try {
      if (!(await resolveOtherValues())) return;
      const {
        otherDomainValue: _otherDomainValue,
        otherOccupationValue: _otherOccupationValue,
        otherSectorValue: _otherSectorValue,
        ...activityForm
      } = form;
      const response = await fetch(
        editingId ? `/api/activities/${encodeURIComponent(editingId)}` : "/api/activities",
        {
          method: editingId ? "PUT" : "POST",
          headers: {
            "Content-Type": "application/json",
            "x-csrf-token": readCookie("__Host-alumni_csrf"),
          },
          body: JSON.stringify({
            ...activityForm,
            employmentCountryCode: code,
            workRegionCode: code === "FR" ? form.workRegionCode || null : null,
            organizationNature: form.organizationNature || null,
            employerName: form.employerName.trim() || null,
            startedOn: form.startedOn || null,
            compensationCurrency: form.compensationCurrency,
            fixedCompensationAmount: Number(form.fixedCompensationEuros),
            variableCompensationAmount: form.variableCompensationKnown
              ? Number(form.variableCompensationEuros)
              : null,
            workRatioPercent: Number(form.workRatioPercent),
            weeklyHours: Number(form.weeklyHours),
            workMode: form.workMode || null,
            remoteDaysPerWeek:
              form.remoteDaysPerWeek === "" ? null : Number(form.remoteDaysPerWeek),
            benefits: selectedBenefits(form.benefits),
          }),
        },
      );
      const result = (await response.json().catch(() => ({}))) as {
        activity?: Activity;
        closedActivityId?: string;
        closedOn?: string;
        error?: { fields?: Record<string, string>; message?: string };
      };
      if (!response.ok || !result.activity) {
        setFieldErrors(result.error?.fields ?? {});
        throw new Error(saveError(response.status, result.error));
      }
      setActivities((current) => {
        const others = current
          .filter((activity) => activity.id !== result.activity?.id)
          .map((activity) =>
            activity.id === result.closedActivityId
              ? { ...activity, isPrimary: false, endedOn: result.closedOn ?? null }
              : activity,
          );
        return result.activity ? [...others, result.activity] : current;
      });
      if (!editingId) {
        setCreated(true);
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
      setNotice(
        editingId ? "Votre activité a bien été mise à jour." : "Activité ajoutée avec succès.",
      );
      setEditingId(null);
      setForm(emptyForm());
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    } finally {
      setSaving(false);
    }
  }

  async function saveSnapshot() {
    if (!snapshotActivityId) return;
    setSaving(true);
    setError("");
    try {
      const response = await fetch(
        `/api/activities/${encodeURIComponent(snapshotActivityId)}/snapshots`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-csrf-token": readCookie("__Host-alumni_csrf"),
          },
          body: JSON.stringify({
            employmentRelation: form.employmentRelation,
            organizationNature: form.organizationNature || null,
            jobTitle: form.jobTitle,
            sectorCategoryId: form.sectorCategoryId,
            employmentCountryCode: code,
            workRegionCode: code === "FR" ? form.workRegionCode || null : null,
            observedOn: form.observedOn || undefined,
            compensationCurrency: form.compensationCurrency,
            fixedCompensationAmount: Number(form.fixedCompensationEuros),
            variableCompensationKnown: form.variableCompensationKnown,
            variableCompensationAmount: form.variableCompensationKnown
              ? Number(form.variableCompensationEuros)
              : null,
            workRatioPercent: Number(form.workRatioPercent),
            weeklyHours: Number(form.weeklyHours),
            workMode: form.workMode || null,
            remoteDaysPerWeek:
              form.remoteDaysPerWeek === "" ? null : Number(form.remoteDaysPerWeek),
            benefits: selectedBenefits(form.benefits),
          }),
        },
      );
      const result = (await response.json().catch(() => ({}))) as {
        snapshot?: HistorySnapshot;
        error?: { message?: string; fields?: Record<string, string> };
      };
      if (!response.ok || !result.snapshot) {
        setFieldErrors(result.error?.fields ?? {});
        throw new Error(saveError(response.status, result.error));
      }
      setHistoryByActivity((current) => {
        const activity = activities.find((item) => item.id === snapshotActivityId);
        if (!activity) return current;
        const existing = current[snapshotActivityId] ?? fallbackHistory(activity);
        const snapshots = [
          result.snapshot!,
          ...existing.snapshots.filter((snapshot) => snapshot.id !== result.snapshot!.id),
        ];
        return {
          ...current,
          [snapshotActivityId]: {
            ...existing,
            snapshots,
            freshness: {
              lastUpdatedOn: snapshots[0]?.observedOn ?? existing.freshness.lastUpdatedOn,
              status: "recent",
            },
          },
        };
      });
      setActivities((current) =>
        current.map((activity) =>
          activity.id !== snapshotActivityId
            ? activity
            : {
                ...activity,
                jobTitle: result.snapshot!.jobTitle,
                employmentRelation: result.snapshot!.employmentRelation,
                organizationNature: result.snapshot!.organizationNature,
                sector: result.snapshot!.sector,
                employmentCountryCode: result.snapshot!.employmentCountryCode,
                workRegionCode: result.snapshot!.workRegionCode,
                currentSnapshot: {
                  ...activity.currentSnapshot,
                  ...result.snapshot,
                },
              },
        ),
      );
      setSnapshotActivityId(null);
      setForm(emptyForm());
      setNotice("Nouveau relevé enregistré avec succès.");
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    } finally {
      setSaving(false);
    }
  }

  async function resolveOtherValues(): Promise<boolean> {
    const missing: Record<string, string> = {};
    if (form.domainCategoryId === "domain_other" && !form.otherDomainValue.trim()) {
      missing.otherDomainValue = "Précisez votre domaine avec vos mots.";
    }
    if (isOtherOccupation(form.occupationCategoryId) && !form.otherOccupationValue.trim()) {
      missing.otherOccupationValue = "Précisez votre métier avec vos mots.";
    }
    if (form.sectorCategoryId === "sector_other" && !form.otherSectorValue.trim()) {
      missing.otherSectorValue = "Précisez votre secteur avec vos mots.";
    }
    if (!form.fixedCompensationEuros)
      missing.fixedCompensationEuros = "Indiquez votre salaire fixe annuel.";
    if (form.variableCompensationKnown && !form.variableCompensationEuros)
      missing.variableCompensationEuros = "Indiquez votre part variable annuelle.";
    if (Object.keys(missing).length > 0) {
      setFieldErrors(missing);
      setError("Complétez les champs signalés avant d’enregistrer.");
      return false;
    }
    const candidates: Array<{ kind: TaxonomyKind; rawValue: string }> = [];
    if (form.domainCategoryId === "domain_other" && form.otherDomainValue.trim()) {
      candidates.push({ kind: "domain", rawValue: form.otherDomainValue });
    }
    if (isOtherOccupation(form.occupationCategoryId) && form.otherOccupationValue.trim()) {
      candidates.push({ kind: "occupation", rawValue: form.otherOccupationValue });
    }
    if (form.sectorCategoryId === "sector_other" && form.otherSectorValue.trim()) {
      candidates.push({ kind: "sector", rawValue: form.otherSectorValue });
    }

    for (const candidate of candidates) {
      if (resolvedCustomValues[resolutionKey(candidate.kind, candidate.rawValue)]) continue;
      const result = await requestResolution(candidate.kind, candidate.rawValue);
      if (result.status === "suggestion" && result.suggestedCategory) {
        setPendingSuggestion({ ...candidate, suggestedCategory: result.suggestedCategory });
        return false;
      }
      if (result.status === "matched" && result.category) {
        applyResolvedCategory(candidate.kind, result.category.id);
        setError(
          `« ${candidate.rawValue} » correspond à « ${result.category.label} ». Vérifiez le choix puis enregistrez.`,
        );
        return false;
      }
      setResolvedCustomValues((current) => ({
        ...current,
        [resolutionKey(candidate.kind, candidate.rawValue)]: true,
      }));
    }
    return true;
  }

  async function decideSuggestion(decision: "accept" | "decline") {
    if (!pendingSuggestion) return;
    setSaving(true);
    setError("");
    try {
      const result = await requestResolution(
        pendingSuggestion.kind,
        pendingSuggestion.rawValue,
        decision,
      );
      if (decision === "accept" && result.category) {
        applyResolvedCategory(pendingSuggestion.kind, result.category.id);
      } else {
        setResolvedCustomValues((current) => ({
          ...current,
          [resolutionKey(pendingSuggestion.kind, pendingSuggestion.rawValue)]: true,
        }));
      }
      setPendingSuggestion(null);
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    } finally {
      setSaving(false);
    }
  }

  async function requestResolution(
    kind: TaxonomyKind,
    rawValue: string,
    decision?: "accept" | "decline",
  ) {
    const response = await fetch("/api/taxonomies/proposals", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-csrf-token": readCookie("__Host-alumni_csrf"),
      },
      body: JSON.stringify({ kind, rawValue, decision }),
    });
    const result = (await response.json().catch(() => ({}))) as ResolutionResponse;
    if (!response.ok || !result.resolution) {
      throw new Error(result.error?.message ?? "La valeur libre n’a pas pu être vérifiée.");
    }
    return result.resolution;
  }

  function applyResolvedCategory(kind: TaxonomyKind, categoryId: string) {
    setForm((current) => {
      if (kind === "domain") {
        return { ...current, domainCategoryId: categoryId, occupationCategoryId: "" };
      }
      if (kind === "occupation") {
        const parent = domains.find((domain) =>
          domain.occupations.some((occupation) => occupation.id === categoryId),
        );
        return {
          ...current,
          domainCategoryId: parent?.id ?? current.domainCategoryId,
          occupationCategoryId: categoryId,
        };
      }
      return { ...current, sectorCategoryId: categoryId };
    });
  }

  function editActivity(activity: Activity) {
    const latest = historyByActivity[activity.id]?.snapshots[0];
    setCreated(false);
    setEditingId(activity.id);
    setSnapshotActivityId(null);
    setFieldErrors({});
    setError("");
    setForm({
      employmentRelation: activity.employmentRelation,
      organizationNature: activity.organizationNature ?? "",
      employerName: activity.employerName ?? "",
      domainCategoryId: activity.domain.id,
      otherDomainValue: "",
      occupationCategoryId: activity.occupation.id,
      otherOccupationValue: "",
      jobTitle: activity.jobTitle,
      sectorCategoryId: activity.sector.id,
      otherSectorValue: "",
      employmentCountryCode: activity.employmentCountryCode,
      workRegionCode: activity.workRegionCode,
      startedOn: activity.startedOn ?? "",
      observedOn: activity.currentSnapshot.observedOn,
      fixedCompensationEuros: String(
        latest?.fixedCompensation?.amount ?? activity.currentSnapshot.fixedCompensationEuros,
      ),
      compensationCurrency:
        latest?.fixedCompensation?.currency ?? activity.currentSnapshot.currency,
      variableCompensationKnown:
        latest?.variableCompensation?.known ?? activity.currentSnapshot.variableCompensationKnown,
      variableCompensationEuros: String(
        latest?.variableCompensation?.amount ??
          activity.currentSnapshot.variableCompensationEuros ??
          "",
      ),
      workRatioPercent: String(
        latest?.workSchedule?.workRatioPercent ?? activity.currentSnapshot.workRatioPercent,
      ),
      weeklyHours: String(
        latest?.workSchedule?.weeklyHours ?? activity.currentSnapshot.weeklyHours,
      ),
      workMode: latest?.workSchedule?.workMode ?? "",
      remoteDaysPerWeek: String(
        latest?.workSchedule?.remoteDaysPerWeek ??
          latest?.benefits?.find((b) => b.categoryId === "benefit_remote")?.numericValue ??
          "",
      ),
      benefits: benefitRecord(latest?.benefits ?? []),
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function addSnapshot(activity: Activity) {
    const latest = historyByActivity[activity.id]?.snapshots[0];
    setEditingId(null);
    setCreated(false);
    setSnapshotActivityId(activity.id);
    setFieldErrors({});
    setError("");
    setForm({
      employmentRelation: activity.employmentRelation,
      organizationNature: activity.organizationNature ?? "",
      employerName: activity.employerName ?? "",
      domainCategoryId: activity.domain.id,
      otherDomainValue: "",
      occupationCategoryId: activity.occupation.id,
      otherOccupationValue: "",
      jobTitle: activity.jobTitle,
      sectorCategoryId: activity.sector.id,
      otherSectorValue: "",
      employmentCountryCode: activity.employmentCountryCode,
      workRegionCode: activity.workRegionCode,
      startedOn: activity.startedOn ?? "",
      observedOn: new Date().toISOString().slice(0, 10),
      fixedCompensationEuros: String(
        latest?.fixedCompensation?.amount ?? activity.currentSnapshot.fixedCompensationEuros,
      ),
      compensationCurrency:
        latest?.fixedCompensation?.currency ?? activity.currentSnapshot.currency,
      variableCompensationKnown:
        latest?.variableCompensation?.known ?? activity.currentSnapshot.variableCompensationKnown,
      variableCompensationEuros: String(
        latest?.variableCompensation?.amount ??
          activity.currentSnapshot.variableCompensationEuros ??
          "",
      ),
      workRatioPercent: String(
        latest?.workSchedule?.workRatioPercent ?? activity.currentSnapshot.workRatioPercent,
      ),
      weeklyHours: String(
        latest?.workSchedule?.weeklyHours ?? activity.currentSnapshot.weeklyHours,
      ),
      workMode: latest?.workSchedule?.workMode ?? "",
      remoteDaysPerWeek: String(
        latest?.workSchedule?.remoteDaysPerWeek ??
          latest?.benefits?.find((b) => b.categoryId === "benefit_remote")?.numericValue ??
          "",
      ),
      benefits: benefitRecord(latest?.benefits ?? []),
    });
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function makePrimary(activity: Activity) {
    setError("");
    try {
      const response = await fetch(`/api/activities/${encodeURIComponent(activity.id)}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": readCookie("__Host-alumni_csrf"),
        },
        body: JSON.stringify({ isPrimary: true }),
      });
      if (!response.ok) throw new Error("L’activité principale n’a pas pu être modifiée.");
      setActivities((current) =>
        current.map((item) => ({ ...item, isPrimary: item.id === activity.id })),
      );
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    }
  }

  async function confirmNoChange(activity: Activity) {
    setError("");
    try {
      const confirmedOn = new Date().toISOString().slice(0, 10);
      const response = await fetch(`/api/activities/${encodeURIComponent(activity.id)}/confirm`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": readCookie("__Host-alumni_csrf"),
        },
        body: JSON.stringify({ confirmedOn }),
      });
      const result = (await response.json().catch(() => ({}))) as {
        confirmation?: { id: string; confirmedOn: string; recordedAt?: string };
        error?: { message?: string };
      };
      if (!response.ok || !result.confirmation) {
        throw new Error(result.error?.message ?? "La confirmation n’a pas pu être enregistrée.");
      }
      setHistoryByActivity((current) => {
        const existing = current[activity.id] ?? fallbackHistory(activity);
        const confirmations = [
          result.confirmation!,
          ...existing.confirmations.filter(
            (confirmation) => confirmation.confirmedOn !== confirmedOn,
          ),
        ];
        return {
          ...current,
          [activity.id]: {
            ...existing,
            confirmations,
            freshness: { lastUpdatedOn: confirmedOn, status: "recent" },
          },
        };
      });
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    }
  }

  async function deleteActivity(activity: Activity) {
    if (!window.confirm(`Supprimer l’activité « ${activity.jobTitle} » ?`)) return;
    setError("");
    try {
      const response = await fetch(`/api/activities/${encodeURIComponent(activity.id)}`, {
        method: "DELETE",
        headers: { "x-csrf-token": readCookie("__Host-alumni_csrf") },
      });
      if (!response.ok) throw new Error("L’activité n’a pas pu être supprimée.");
      setActivities((current) => current.filter((item) => item.id !== activity.id));
      if (editingId === activity.id) {
        setEditingId(null);
        setForm(emptyForm());
      }
      if (snapshotActivityId === activity.id) {
        setSnapshotActivityId(null);
        setForm(emptyForm());
      }
    } catch (caught: unknown) {
      setError(messageFrom(caught));
    }
  }

  if (loading) return <div className={styles.state}>Ouverture de votre contribution…</div>;
  if (unauthorized) {
    return (
      <div className={styles.state}>
        <strong>Votre session n’est plus active.</strong>
        <a href="/">Revenir à la connexion</a>
      </div>
    );
  }

  return (
    <div className={styles.workspace}>
      {notice && (
        <div className={styles.toast} role="status" aria-live="polite">
          <span className={styles.toastIcon} aria-hidden="true">
            ✓
          </span>
          <div>
            <strong>C’est enregistré</strong>
            <p>{notice}</p>
          </div>
          <button type="button" onClick={() => setNotice("")} aria-label="Fermer la notification">
            ×
          </button>
        </div>
      )}
      {created ? (
        <section className={styles.form}>
          <div className={styles.formHeading}>
            <h2>Vous avez une autre activité ?</h2>
          </div>
          <div className={styles.actions}>
            <button
              type="button"
              className={styles.secondaryButton}
              onClick={() => {
                setCreated(false);
                setNotice("");
              }}
            >
              Ajouter une autre activité
            </button>
            <a className={styles.primaryButton} href="/explorer">
              Explorer les données des autres alumni
            </a>
          </div>
        </section>
      ) : (
        <form className={styles.form} onSubmit={saveActivity} noValidate>
          <div className={styles.formHeading}>
            <h2>
              {snapshotActivityId
                ? "Ajouter un relevé à cette activité"
                : editingId
                  ? "Mettre à jour votre relevé"
                  : "Ajouter une activité"}
            </h2>
            {snapshotActivityId && <p>Le relevé précédent restera dans votre historique.</p>}
          </div>

          {!snapshotActivityId && (
            <fieldset>
              <legend>Le rôle</legend>
              <div className={styles.fieldGrid}>
                <Field label="Relation de travail" error={fieldErrors.employmentRelation}>
                  <select
                    required
                    value={form.employmentRelation}
                    onChange={(event) =>
                      setForm({ ...form, employmentRelation: event.target.value })
                    }
                  >
                    <option value="">Choisir…</option>
                    {Object.entries(relationLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Intitulé de poste" error={fieldErrors.jobTitle} wide>
                  <input
                    required
                    placeholder="Ex. Lead Data Engineer"
                    value={form.jobTitle}
                    onChange={(event) => updateTitle(event.target.value)}
                  />
                </Field>
                <Field label="Domaine professionnel" error={fieldErrors.domainCategoryId}>
                  <select
                    required
                    value={form.domainCategoryId}
                    onChange={(event) =>
                      setForm({
                        ...form,
                        domainCategoryId: event.target.value,
                        occupationCategoryId: "",
                      })
                    }
                  >
                    <option value="">Choisir…</option>
                    {domains.map((domain) => (
                      <option key={domain.id} value={domain.id}>
                        {domain.label}
                      </option>
                    ))}
                  </select>
                </Field>
                {form.domainCategoryId === "domain_other" && (
                  <Field
                    label="Votre domaine, avec vos mots"
                    error={fieldErrors.otherDomainValue}
                    wide
                  >
                    <input
                      required
                      value={form.otherDomainValue}
                      onChange={(event) =>
                        setForm({ ...form, otherDomainValue: event.target.value })
                      }
                    />
                  </Field>
                )}
                <Field label="Métier" error={fieldErrors.occupationCategoryId}>
                  <select
                    required
                    value={form.occupationCategoryId}
                    onChange={(event) =>
                      setForm({ ...form, occupationCategoryId: event.target.value })
                    }
                  >
                    <option value="">Choisir…</option>
                    {occupations.map((occupation) => (
                      <option key={occupation.id} value={occupation.id}>
                        {occupation.label}
                      </option>
                    ))}
                  </select>
                </Field>
                {isOtherOccupation(form.occupationCategoryId) && (
                  <Field
                    label="Votre métier, avec vos mots"
                    error={fieldErrors.otherOccupationValue}
                    wide
                  >
                    <input
                      required
                      value={form.otherOccupationValue}
                      onChange={(event) =>
                        setForm({ ...form, otherOccupationValue: event.target.value })
                      }
                    />
                  </Field>
                )}
                <Field label="Organisation employeuse" hint="Facultatif" wide>
                  <input
                    value={form.employerName}
                    onChange={(event) => updateEmployer(event.target.value)}
                  />
                </Field>
                <Field label="Secteur d’activité" error={fieldErrors.sectorCategoryId}>
                  <select
                    required
                    value={form.sectorCategoryId}
                    onChange={(event) => setForm({ ...form, sectorCategoryId: event.target.value })}
                  >
                    <option value="">Choisir…</option>
                    {sectors.map((sector) => (
                      <option key={sector.id} value={sector.id}>
                        {sector.label}
                      </option>
                    ))}
                  </select>
                </Field>
                {form.sectorCategoryId === "sector_other" && (
                  <Field
                    label="Votre secteur, avec vos mots"
                    error={fieldErrors.otherSectorValue}
                    wide
                  >
                    <input
                      required
                      value={form.otherSectorValue}
                      onChange={(event) =>
                        setForm({ ...form, otherSectorValue: event.target.value })
                      }
                    />
                  </Field>
                )}
                <Field label="Nature de l’organisation" error={fieldErrors.organizationNature}>
                  <select
                    value={form.organizationNature}
                    onChange={(event) =>
                      setForm({ ...form, organizationNature: event.target.value })
                    }
                  >
                    <option value="">Non renseignée</option>
                    {Object.entries(organizationNatureLabels).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Pays d’emploi" error={fieldErrors.employmentCountryCode}>
                  <select
                    value={otherCountry ? "other" : form.employmentCountryCode}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        employmentCountryCode: e.target.value === "other" ? "" : e.target.value,
                        workRegionCode: null,
                      })
                    }
                  >
                    {nearbyCountries.map((c) => (
                      <option key={c} value={c}>
                        {countryLabel(c)}
                      </option>
                    ))}
                    <option value="other">Autre pays</option>
                  </select>
                </Field>
                {otherCountry && (
                  <Field label="Autre pays">
                    <input
                      list="countries"
                      placeholder="Ex. Canada"
                      value={form.employmentCountryCode}
                      onChange={(e) =>
                        setForm({
                          ...form,
                          employmentCountryCode: e.target.value,
                          workRegionCode: null,
                        })
                      }
                    />
                    <datalist id="countries">
                      {countries.map((c) => (
                        <option key={c.code} value={c.label} />
                      ))}
                    </datalist>
                  </Field>
                )}
                {code === "FR" && (
                  <Field label="Région de travail" error={fieldErrors.workRegionCode}>
                    <select
                      value={form.workRegionCode ?? ""}
                      onChange={(e) => setForm({ ...form, workRegionCode: e.target.value })}
                    >
                      <option value="">Non renseignée</option>
                      {frenchRegions.map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
                <Field label="Début de l’activité" hint="Facultatif">
                  <input
                    type="date"
                    value={form.startedOn}
                    onChange={(event) => setForm({ ...form, startedOn: event.target.value })}
                  />
                </Field>
              </div>
            </fieldset>
          )}

          <fieldset>
            <legend>Le relevé</legend>
            <div className={styles.fieldGrid}>
              <Field label="Date d’observation" error={fieldErrors.observedOn}>
                <input
                  required
                  type="date"
                  value={form.observedOn}
                  onChange={(event) => setForm({ ...form, observedOn: event.target.value })}
                />
              </Field>
              <Field
                label="Salaire fixe annuel"
                hint="Brut · montant perçu"
                error={fieldErrors.fixedCompensationEuros}
              >
                <div className={styles.moneyInput}>
                  <input
                    required
                    type="number"
                    min="0"
                    step="1"
                    value={form.fixedCompensationEuros}
                    onChange={(event) =>
                      setForm({ ...form, fixedCompensationEuros: event.target.value })
                    }
                  />
                  <span>{form.compensationCurrency}</span>
                </div>
              </Field>
              <Field label="Devise de rémunération" error={fieldErrors.compensationCurrency}>
                <select
                  value={form.compensationCurrency}
                  onChange={(event) =>
                    setForm({ ...form, compensationCurrency: event.target.value })
                  }
                >
                  {["EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY"].map((currency) => (
                    <option key={currency} value={currency}>
                      {currency}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <label className={styles.checkRow}>
              <input
                type="checkbox"
                checked={form.variableCompensationKnown}
                onChange={(event) =>
                  setForm({ ...form, variableCompensationKnown: event.target.checked })
                }
              />
              <span>Je connais ma part variable annuelle</span>
            </label>
            {form.variableCompensationKnown && (
              <Field label="Part variable annuelle" error={fieldErrors.variableCompensationEuros}>
                <div className={styles.moneyInput}>
                  <input
                    required
                    type="number"
                    min="0"
                    step="1"
                    value={form.variableCompensationEuros}
                    onChange={(event) =>
                      setForm({ ...form, variableCompensationEuros: event.target.value })
                    }
                  />
                  <span>{form.compensationCurrency}</span>
                </div>
              </Field>
            )}
            <div className={styles.fieldGrid}>
              <Field
                label="Quotité de travail"
                hint=" % · base 35 h"
                error={fieldErrors.workSchedule}
              >
                <input
                  type="number"
                  min="1"
                  max="100"
                  step="0.01"
                  value={form.workRatioPercent}
                  onChange={(event) => setForm({ ...form, workRatioPercent: event.target.value })}
                  onBlur={() => {
                    const ratio = Number(form.workRatioPercent);
                    if (ratio > 0 && ratio < 100 && Number(form.weeklyHours) >= 35)
                      setForm({
                        ...form,
                        weeklyHours: String(Math.round((ratio * 35 * 60) / 100) / 60),
                      });
                  }}
                />
              </Field>
              <Field label="Durée hebdomadaire" hint="Heures">
                <input
                  type="number"
                  min="0.5"
                  max="168"
                  step="0.5"
                  value={form.weeklyHours}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      weeklyHours: event.target.value,
                      workRatioPercent: event.target.value
                        ? String(
                            Math.min(
                              100,
                              Math.round((Number(event.target.value) * 10000) / 35) / 100,
                            ),
                          )
                        : "",
                    })
                  }
                />
              </Field>
              <Field label="Organisation du travail">
                <select
                  value={form.workMode}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      workMode: event.target.value,
                      remoteDaysPerWeek:
                        event.target.value === "onsite"
                          ? "0"
                          : event.target.value === "full_remote"
                            ? "5"
                            : form.workMode === "hybrid"
                              ? form.remoteDaysPerWeek
                              : "",
                    })
                  }
                >
                  <option value="">Non renseignée</option>
                  <option value="onsite">Sur site</option>
                  <option value="hybrid">Hybride</option>
                  <option value="full_remote">Télétravail complet</option>
                </select>
              </Field>
              <Field
                label="Télétravail"
                hint="Jours par semaine"
                error={fieldErrors.remoteDaysPerWeek}
              >
                <input
                  type="number"
                  min="0"
                  max="5"
                  step="0.5"
                  value={form.remoteDaysPerWeek}
                  onChange={(event) =>
                    setForm({
                      ...form,
                      remoteDaysPerWeek: event.target.value,
                      workMode:
                        event.target.value === ""
                          ? ""
                          : Number(event.target.value) === 0
                            ? "onsite"
                            : Number(event.target.value) === 5
                              ? "full_remote"
                              : "hybrid",
                    })
                  }
                />
              </Field>
            </div>
            <div className={styles.baseline}>
              <span>Base de comparaison</span>
              <strong>Original conservé · conversion EUR et équivalent temps plein séparés</strong>
            </div>
          </fieldset>

          {benefitOptions.length > 0 && (
            <fieldset>
              <legend>Les avantages</legend>
              <p className={styles.sectionIntro}>
                Sélectionnez uniquement ce qui s’applique ; la valeur demandée dépend de l’avantage.
              </p>
              <div className={styles.benefitGrid}>
                {benefitOptions.map((benefit) => (
                  <BenefitField
                    key={benefit.id}
                    option={benefit}
                    value={form.benefits[benefit.id]}
                    compensationCurrency={form.compensationCurrency}
                    onChange={(value) =>
                      setForm({
                        ...form,
                        benefits: value
                          ? { ...form.benefits, [benefit.id]: value }
                          : Object.fromEntries(
                              Object.entries(form.benefits).filter(([id]) => id !== benefit.id),
                            ),
                      })
                    }
                  />
                ))}
              </div>
            </fieldset>
          )}

          {pendingSuggestion && (
            <aside className={styles.suggestion} aria-live="polite">
              <span aria-hidden="true">≈</span>
              <div>
                <strong>Une catégorie proche existe</strong>
                <p>
                  « {pendingSuggestion.rawValue} » ressemble à «{" "}
                  {pendingSuggestion.suggestedCategory.label} ». C’est vous qui choisissez.
                </p>
                <div>
                  <button type="button" onClick={() => void decideSuggestion("accept")}>
                    Utiliser cette catégorie
                  </button>
                  <button type="button" onClick={() => void decideSuggestion("decline")}>
                    Conserver ma saisie
                  </button>
                </div>
              </div>
            </aside>
          )}
          {error && (
            <p role="alert" className={styles.error}>
              {error}
            </p>
          )}
          <div className={styles.actions}>
            {(editingId || snapshotActivityId) && (
              <button
                type="button"
                className={styles.secondaryButton}
                onClick={() => {
                  setEditingId(null);
                  setSnapshotActivityId(null);
                  setForm(emptyForm());
                }}
              >
                Annuler
              </button>
            )}
            <button type="submit" className={styles.primaryButton} disabled={saving}>
              {saving
                ? "Enregistrement…"
                : snapshotActivityId
                  ? "Enregistrer le nouveau relevé"
                  : editingId
                    ? "Enregistrer la correction"
                    : "Ajouter l’activité"}
              <span aria-hidden="true">→</span>
            </button>
          </div>
        </form>
      )}

      <section id="activites" className={styles.registry} aria-labelledby="registry-title">
        <div className={styles.registryHeading}>
          <h2 id="registry-title">Mes activités</h2>
          <span>{activities.length}</span>
        </div>
        {activities.length === 0 ? (
          <div className={styles.emptyState}>
            <span aria-hidden="true">↗</span>
            <p>Votre première activité apparaîtra ici dès son enregistrement.</p>
          </div>
        ) : (
          activities.map((activity) => (
            <article className={styles.activityCard} key={activity.id}>
              {(() => {
                const history = historyByActivity[activity.id] ?? fallbackHistory(activity);
                const currentSnapshot = (history.snapshots[0] ??
                  fallbackHistory(activity).snapshots[0])!;
                const freshness = freshnessLabel(history.freshness.status);
                const visibleBenefits =
                  currentSnapshot.benefits?.filter(
                    (b) =>
                      b.categoryId !== "benefit_remote" ||
                      currentSnapshot.workSchedule?.remoteDaysPerWeek == null,
                  ) ?? [];
                return (
                  <>
                    <div className={styles.activityTopline}>
                      <span>
                        {activity.endedOn
                          ? "Activité historique"
                          : activity.isPrimary
                            ? "Activité principale"
                            : "Activité secondaire"}
                      </span>
                      <time dateTime={activity.currentSnapshot.observedOn}>
                        Relevé du {formatDate(currentSnapshot.observedOn)}
                      </time>
                    </div>
                    <h3>{activity.jobTitle}</h3>
                    <p>
                      {activity.occupation.label} · {activity.domain.label}
                    </p>
                    {activity.employerName && (
                      <p className={styles.employer}>{activity.employerName}</p>
                    )}
                    <div className={`${styles.freshness} ${styles[freshness.tone]}`}>
                      <span aria-hidden="true">●</span>
                      <span>{freshness.label}</span>
                      {history.freshness.lastUpdatedOn && (
                        <time dateTime={history.freshness.lastUpdatedOn}>
                          {formatDate(history.freshness.lastUpdatedOn)}
                        </time>
                      )}
                    </div>
                    <dl>
                      <div>
                        <dt>Fixe</dt>
                        <dd>
                          {formatMoney(
                            currentSnapshot.fixedCompensation?.amount ??
                              currentSnapshot.fixedCompensationEuros,
                            currentSnapshot.fixedCompensation?.currency ?? currentSnapshot.currency,
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Variable</dt>
                        <dd>
                          {(currentSnapshot.variableCompensation?.known ??
                          currentSnapshot.variableCompensationKnown)
                            ? formatMoney(
                                currentSnapshot.variableCompensation?.amount ??
                                  currentSnapshot.variableCompensationEuros ??
                                  0,
                                currentSnapshot.variableCompensation?.currency ??
                                  currentSnapshot.currency,
                              )
                            : "Non renseigné"}
                        </dd>
                      </div>
                      <div>
                        <dt>Référence</dt>
                        <dd>
                          {currentSnapshot.workSchedule?.workRatioPercent ??
                            currentSnapshot.workRatioPercent}{" "}
                          % ·{" "}
                          {currentSnapshot.workSchedule?.weeklyHours ?? currentSnapshot.weeklyHours}{" "}
                          h
                        </dd>
                      </div>
                      {currentSnapshot.conversion &&
                        currentSnapshot.fixedCompensation?.currency !== "EUR" && (
                          <div>
                            <dt>Conversion</dt>
                            <dd>
                              ≈ {formatEuros(currentSnapshot.conversion.fixedEurMinor / 100)} · taux{" "}
                              {formatRate(currentSnapshot.conversion.rateMillionths)} au{" "}
                              {currentSnapshot.conversion.rateDate
                                ? formatDate(currentSnapshot.conversion.rateDate)
                                : "jour du relevé"}
                            </dd>
                          </div>
                        )}
                      {currentSnapshot.workSchedule?.fullTimeEquivalentEurMinor != null && (
                        <div>
                          <dt>Équivalent temps plein</dt>
                          <dd>
                            {formatEuros(
                              currentSnapshot.workSchedule.fullTimeEquivalentEurMinor / 100,
                            )}
                          </dd>
                        </div>
                      )}
                      {currentSnapshot.workSchedule?.workMode && (
                        <div>
                          <dt>Organisation</dt>
                          <dd>{formatWorkMode(currentSnapshot.workSchedule)}</dd>
                        </div>
                      )}
                    </dl>
                    {visibleBenefits.length > 0 && (
                      <ul className={styles.benefitSummary} aria-label="Avantages déclarés">
                        {visibleBenefits.map((benefit) => (
                          <li key={benefit.id ?? benefit.categoryId}>
                            <strong>{benefit.label ?? "Avantage"}</strong>
                            <span>{formatBenefit(benefit)}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {history.snapshots.length > 1 && (
                      <details className={styles.history}>
                        <summary>Historique · {history.snapshots.length} relevés</summary>
                        <ol>
                          {history.snapshots.map((snapshot, index) => (
                            <li key={snapshot.id ?? `${snapshot.observedOn}-${index}`}>
                              <time dateTime={snapshot.observedOn}>
                                {formatDate(snapshot.observedOn)}
                              </time>
                              <span>
                                {formatMoney(
                                  snapshot.fixedCompensation?.amount ??
                                    snapshot.fixedCompensationEuros,
                                  snapshot.fixedCompensation?.currency ?? snapshot.currency,
                                )}{" "}
                                · {snapshot.jobTitle}
                              </span>
                            </li>
                          ))}
                        </ol>
                      </details>
                    )}
                    <footer>
                      {!activity.endedOn && !activity.isPrimary && (
                        <button
                          type="button"
                          aria-label={`Rendre principale — ${activity.jobTitle}`}
                          onClick={() => void makePrimary(activity)}
                        >
                          Rendre principale
                        </button>
                      )}
                      {!activity.endedOn && (
                        <>
                          <button
                            type="button"
                            aria-label={`Rien n’a changé — ${activity.jobTitle}`}
                            onClick={() => void confirmNoChange(activity)}
                          >
                            Rien n’a changé
                          </button>
                          <button
                            type="button"
                            aria-label={`Ajouter un relevé — ${activity.jobTitle}`}
                            onClick={() => addSnapshot(activity)}
                          >
                            Ajouter un relevé
                          </button>
                          <button type="button" onClick={() => editActivity(activity)}>
                            Corriger
                          </button>
                        </>
                      )}
                      <button type="button" onClick={() => void deleteActivity(activity)}>
                        Supprimer
                      </button>
                    </footer>
                  </>
                );
              })()}
            </article>
          ))
        )}
      </section>
    </div>
  );
}

function Field({
  label,
  hint,
  error,
  wide = false,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <label className={wide ? styles.wideField : undefined}>
      <span>
        {label}
        {hint && <small>{hint}</small>}
      </span>
      {children}
      {error && <em>{error}</em>}
    </label>
  );
}

function BenefitField({
  option,
  value,
  compensationCurrency,
  onChange,
}: {
  option: BenefitOption;
  value?: BenefitValue;
  compensationCurrency: string;
  onChange: (value: BenefitValue | undefined) => void;
}) {
  const selected = value !== undefined;
  const base = value ?? {
    categoryId: option.id,
    valueType: option.valueType,
    unit: option.defaultUnit,
  };

  return (
    <section className={styles.benefitField}>
      <label className={styles.checkRow}>
        <input
          type="checkbox"
          checked={selected}
          onChange={(event) =>
            onChange(
              event.target.checked
                ? {
                    ...base,
                    present: option.valueType === "boolean" ? true : base.present,
                    currency:
                      option.valueType === "amount"
                        ? (base.currency ?? compensationCurrency)
                        : base.currency,
                  }
                : undefined,
            )
          }
        />
        <span>{option.label}</span>
      </label>
      {selected && (option.valueType === "count" || option.valueType === "percentage") && (
        <label>
          <span>{option.valueType === "percentage" ? "Pourcentage" : "Nombre"}</span>
          <div className={styles.moneyInput}>
            <input
              aria-label={`${option.label} — valeur`}
              required
              type="number"
              min="0"
              step={option.valueType === "percentage" ? "0.01" : "0.5"}
              value={base.numericValue ?? ""}
              onChange={(event) =>
                onChange({ ...base, numericValue: numberOrNull(event.target.value) })
              }
            />
            {option.defaultUnit && <span>{formatUnit(option.defaultUnit)}</span>}
          </div>
        </label>
      )}
      {selected && option.valueType === "amount" && (
        <div className={styles.benefitInputs}>
          <label>
            <span>Montant</span>
            <div className={styles.moneyInput}>
              <input
                aria-label={`${option.label} — montant`}
                required
                type="number"
                min="0"
                step="0.01"
                value={base.amount ?? ""}
                onChange={(event) =>
                  onChange({ ...base, amount: numberOrNull(event.target.value) })
                }
              />
              <span>{base.currency ?? compensationCurrency}</span>
            </div>
          </label>
          <label>
            <span>Devise</span>
            <select
              aria-label={`${option.label} — devise`}
              value={base.currency ?? compensationCurrency}
              onChange={(event) => onChange({ ...base, currency: event.target.value })}
            >
              {["EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY"].map((currency) => (
                <option key={currency} value={currency}>
                  {currency}
                </option>
              ))}
            </select>
          </label>
          {option.id === "benefit_meal" && (
            <label className={styles.wideField}>
              <span>
                Part employeur <small>Pourcentage</small>
              </span>
              <input
                aria-label={`${option.label} — part employeur`}
                type="number"
                min="0"
                max="100"
                step="0.01"
                value={base.employerSharePercent ?? ""}
                onChange={(event) =>
                  onChange({ ...base, employerSharePercent: numberOrNull(event.target.value) })
                }
              />
            </label>
          )}
        </div>
      )}
      {selected && option.valueType === "text" && (
        <div className={styles.benefitInputs}>
          <label>
            <span>Nom</span>
            <input
              aria-label={`${option.label} — nom`}
              required
              value={base.rawLabel ?? ""}
              onChange={(event) => onChange({ ...base, rawLabel: event.target.value })}
            />
          </label>
          <label>
            <span>Détail</span>
            <input
              aria-label={`${option.label} — détail`}
              value={base.textValue ?? ""}
              onChange={(event) => onChange({ ...base, textValue: event.target.value })}
            />
          </label>
        </div>
      )}
    </section>
  );
}

function saveError(
  status: number,
  error?: { message?: string; fields?: Record<string, string>; code?: string },
) {
  const fields = Object.values(error?.fields ?? {});
  if (fields.length) return fields.join(" ");
  if (error?.message) return error.message;
  if (status === 401 || status === 403) return "Votre session a expiré. Reconnectez-vous.";
  if (error?.code === "activity_closed") return "Cette activité est déjà clôturée.";
  if (status === 409) return "Cette activité a changé. Actualisez la page avant de réessayer.";
  return "Enregistrement impossible (erreur " + status + "). Réessayez dans quelques instants.";
}
function emptyForm(): ActivityForm {
  return {
    employmentRelation: "",
    organizationNature: "",
    employerName: "",
    domainCategoryId: "",
    otherDomainValue: "",
    occupationCategoryId: "",
    otherOccupationValue: "",
    jobTitle: "",
    sectorCategoryId: "",
    otherSectorValue: "",
    employmentCountryCode: "FR",
    startedOn: "",
    observedOn: new Date().toISOString().slice(0, 10),
    fixedCompensationEuros: "",
    compensationCurrency: "EUR",
    variableCompensationKnown: false,
    variableCompensationEuros: "",
    workRatioPercent: "100",
    weeklyHours: "35",
    workMode: "",
    remoteDaysPerWeek: "",
    benefits: {},
  };
}

function benefitRecord(values: BenefitValue[]): Record<string, BenefitValue> {
  return Object.fromEntries(values.map((value) => [value.categoryId, value]));
}

function selectedBenefits(values: Record<string, BenefitValue>): BenefitValue[] {
  return Object.values(values)
    .filter((b) => b.categoryId !== "benefit_remote")
    .map((value) => ({
      categoryId: value.categoryId,
      rawLabel: value.rawLabel || null,
      numericValue: value.numericValue ?? null,
      amount: value.amount ?? null,
      currency: value.currency || null,
      textValue: value.textValue || null,
      present: value.present ?? null,
      employerSharePercent: value.employerSharePercent ?? null,
    }));
}

function numberOrNull(value: string): number | null {
  return value === "" ? null : Number(value);
}

function isOtherOccupation(categoryId: string): boolean {
  return categoryId === "occupation_other" || categoryId.endsWith("_other");
}

function resolutionKey(kind: TaxonomyKind, rawValue: string): string {
  return `${kind}:${rawValue}`;
}

function readCookie(name: string): string {
  const prefix = `${name}=`;
  return (
    document.cookie
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix))
      ?.slice(prefix.length) ?? ""
  );
}

function messageFrom(value: unknown): string {
  return value instanceof Error ? value.message : "Une erreur est survenue.";
}

function formatEuros(value: number): string {
  return formatMoney(value, "EUR");
}

function formatMoney(value: number, currency: string): string {
  return new Intl.NumberFormat("fr-FR", {
    style: "currency",
    currency,
    maximumFractionDigits: 0,
  }).format(value);
}

function formatRate(rateMillionths: number | null): string {
  if (rateMillionths === null) return "non applicable";
  return new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 6 }).format(
    rateMillionths / 1_000_000,
  );
}

function formatWorkMode(schedule: NonNullable<HistorySnapshot["workSchedule"]>): string {
  const labels: Record<string, string> = {
    onsite: "Sur site",
    hybrid: "Hybride",
    full_remote: "Télétravail complet",
  };
  const mode = schedule.workMode
    ? (labels[schedule.workMode] ?? schedule.workMode)
    : "Non renseignée";
  return schedule.remoteDaysPerWeek === null
    ? mode
    : `${mode} · ${schedule.remoteDaysPerWeek.toLocaleString("fr-FR")} j/sem.`;
}

function formatBenefit(benefit: BenefitValue): string {
  if (benefit.amount !== null && benefit.amount !== undefined) {
    const amount = formatMoney(benefit.amount, benefit.currency ?? "EUR");
    const share =
      benefit.employerSharePercent === null || benefit.employerSharePercent === undefined
        ? ""
        : ` · employeur ${benefit.employerSharePercent.toLocaleString("fr-FR")} %`;
    return `${amount}${benefit.unit ? ` ${formatUnit(benefit.unit)}` : ""}${share}`;
  }
  if (benefit.numericValue !== null && benefit.numericValue !== undefined) {
    return `${benefit.numericValue.toLocaleString("fr-FR")} ${formatUnit(benefit.unit ?? "")}`.trim();
  }
  if (benefit.textValue) return benefit.textValue;
  return benefit.present === false ? "Non" : "Oui";
}

function formatUnit(unit: string): string {
  const labels: Record<string, string> = {
    days_per_week: "j/sem.",
    currency_per_day: "/ jour",
    days_per_year: "j/an",
    currency_per_year: "/ an",
    percent: "%",
  };
  return labels[unit] ?? unit;
}

function formatDate(value: string): string {
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium" }).format(
    new Date(`${value}T12:00:00`),
  );
}

function fallbackHistory(activity: Activity): ActivityHistory {
  const lastUpdatedOn = activity.currentSnapshot.observedOn;
  return {
    activityId: activity.id,
    snapshots: [
      {
        id: activity.currentSnapshot.id ?? `${activity.id}-current`,
        observedOn: activity.currentSnapshot.observedOn,
        jobTitle: activity.jobTitle,
        employmentRelation: activity.employmentRelation,
        organizationNature: activity.organizationNature,
        sector: activity.sector,
        employmentCountryCode: activity.employmentCountryCode,
        workRegionCode: activity.workRegionCode,
        fixedCompensationEuros: activity.currentSnapshot.fixedCompensationEuros,
        variableCompensationKnown: activity.currentSnapshot.variableCompensationKnown,
        variableCompensationEuros: activity.currentSnapshot.variableCompensationEuros,
        workRatioPercent: activity.currentSnapshot.workRatioPercent,
        weeklyHours: activity.currentSnapshot.weeklyHours,
        currency: activity.currentSnapshot.currency,
      },
    ],
    confirmations: [],
    freshness: {
      lastUpdatedOn,
      status: activity.endedOn ? "historical" : freshnessStatusFor(lastUpdatedOn),
    },
  };
}

function normalizeHistory(activity: Activity, value: Partial<ActivityHistory>): ActivityHistory {
  const fallback = fallbackHistory(activity);
  const snapshots =
    Array.isArray(value.snapshots) && value.snapshots.length > 0
      ? value.snapshots
      : fallback.snapshots;
  const confirmations = Array.isArray(value.confirmations) ? value.confirmations : [];
  const latest =
    [
      ...snapshots.map((snapshot) => snapshot.observedOn),
      ...confirmations.map((confirmation) => confirmation.confirmedOn),
    ]
      .filter((date): date is string => typeof date === "string")
      .sort((left, right) => right.localeCompare(left))[0] ?? fallback.freshness.lastUpdatedOn;
  const status = value.freshness?.status ?? freshnessStatusFor(latest);
  return {
    activityId: activity.id,
    snapshots,
    confirmations,
    freshness: {
      lastUpdatedOn: value.freshness?.lastUpdatedOn ?? latest,
      status,
    },
  };
}

function freshnessStatusFor(lastUpdatedOn: string | null): ActivityHistory["freshness"]["status"] {
  if (!lastUpdatedOn) return null;
  const derived = deriveActivityFreshness({
    isOpen: true,
    asOf: new Date().toISOString().slice(0, 10),
    snapshots: [{ observedOn: lastUpdatedOn }],
  });
  return derived;
}

function freshnessLabel(status: ActivityHistory["freshness"]["status"]): {
  label: string;
  tone: "fresh" | "confirm" | "old";
} {
  if (status === "recent") return { label: "Récente", tone: "fresh" };
  if (status === "needs_confirmation") return { label: "À confirmer", tone: "confirm" };
  return { label: "Historique", tone: "old" };
}
function queryCommunity(
  kind: "job" | "employer",
  value: string,
  apply: (result: Record<string, string>) => void,
) {
  if (value.trim().length < 3) return;
  const controller = new AbortController();
  const timer = window.setTimeout(async () => {
    try {
      const response = await fetch("/api/activities", {
        method: "POST",
        signal: controller.signal,
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": readCookie("__Host-alumni_csrf"),
        },
        body: JSON.stringify({ action: "suggest", kind, value }),
      });
      if (!response.ok) return;
      const { suggestion } = await response.json();
      if (suggestion && !controller.signal.aborted) apply(suggestion);
    } catch {
      // Offline or cancelled lookups leave manual selection available.
    }
  }, 400);
  return () => {
    window.clearTimeout(timer);
    controller.abort();
  };
}
