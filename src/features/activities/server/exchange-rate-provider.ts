export interface ExchangeRateRequest {
  currency: string;
  observedOn: string;
}

export interface ExchangeRateQuote {
  currency: string;
  rateMillionths: number;
  rateDate: string;
  source: string;
}

export type ExchangeRateProvider = (request: ExchangeRateRequest) => Promise<ExchangeRateQuote>;

interface FrankfurterRateResponse {
  date?: unknown;
  rate?: unknown;
}

export const frankfurterEcbExchangeRateProvider: ExchangeRateProvider = async ({
  currency,
  observedOn,
}) => {
  if (currency === "EUR") {
    return {
      currency,
      rateMillionths: 1_000_000,
      rateDate: observedOn,
      source: "identity:EUR",
    };
  }

  const url = new URL(
    `https://api.frankfurter.dev/v2/providers/ecb/rate/${encodeURIComponent(currency.toLowerCase())}/eur`,
  );
  url.searchParams.set("date", observedOn);
  const response = await fetch(url, { headers: { accept: "application/json" } });
  if (!response.ok) throw new Error("exchange_rate_unavailable");
  const body = (await response.json()) as FrankfurterRateResponse;
  if (
    typeof body.rate !== "number" ||
    !Number.isFinite(body.rate) ||
    body.rate <= 0 ||
    typeof body.date !== "string" ||
    !/^\d{4}-\d{2}-\d{2}$/.test(body.date)
  ) {
    throw new Error("exchange_rate_invalid");
  }
  return {
    currency,
    rateMillionths: Math.round(body.rate * 1_000_000),
    rateDate: body.date,
    source: "frankfurter:ecb",
  };
};
