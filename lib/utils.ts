export function mergeClassNames(
  ...values: Array<string | false | null | undefined>
) {
  return values.filter(Boolean).join(" ");
}

export function formatCurrency(value: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(value);
}

/** A short code (max 6 characters) not yet in `taken`. Adds the result to it. */
export function uniqueShortCode(base: string, taken: Set<string>): string {
  let code = base;
  for (let counter = 1; taken.has(code); counter += 1) {
    code = base.slice(0, 6 - String(counter).length) + counter;
  }
  taken.add(code);
  return code;
}

export function generateRoomCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase();
}

export function formatCurrencyShort(value: number) {
  const compact = (amount: number) => {
    if (amount % 1 === 0) return String(amount);
    const fixed = amount.toFixed(2);
    return fixed.replace(/\.?0+$/, "");
  };

  if (value >= 10_000_000) {
    const crore = value / 10_000_000;
    return `Rs.${compact(crore)}Cr`;
  }

  if (value >= 100_000) {
    const lakh = value / 100_000;
    return `Rs.${compact(lakh)}L`;
  }

  if (value >= 1_000) {
    const thousand = value / 1_000;
    return `Rs.${compact(thousand)}K`;
  }

  return `Rs.${value}`;
}

export function formatIncrement(value: number) {
  if (value >= 10_000_000) return `${value / 10_000_000}Cr`;
  if (value >= 100_000) return `${value / 100_000}L`;
  return `${value / 1_000}K`;
}

export function formatAmountInput(value: number) {
  const compact = (amount: number) => {
    if (amount % 1 === 0) return String(amount);
    const fixed = amount.toFixed(2);
    return fixed.replace(/\.?0+$/, "");
  };

  if (value >= 10_000_000) {
    const cr = value / 10_000_000;
    return `${compact(cr)}Cr`;
  }

  if (value >= 100_000) {
    const lakh = value / 100_000;
    return `${compact(lakh)}L`;
  }

  if (value >= 1_000) {
    const thousand = value / 1_000;
    return `${compact(thousand)}K`;
  }

  return String(value);
}

export function parseAmountInput(value: string) {
  const normalized = value
    .trim()
    .replace(/,/g, "")
    .replace(/\s+/g, "")
    .replace(/rs\.?/gi, "")
    .replace(/inr/gi, "")
    .replace(/₹/g, "");

  if (!normalized) {
    throw new Error("Enter an amount like 50L or 2Cr.");
  }

  const match = normalized.match(/^([0-9]+(?:\.[0-9]+)?)(cr|crore|crores|l|lac|lakh|lakhs|k|thousand)?$/i);

  if (!match) {
    throw new Error("Use a purse amount like 50L, 1.5Cr, 250K, or 2500000.");
  }

  const amount = Number(match[1]);
  const suffix = (match[2] ?? "").toLowerCase();

  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error("Enter a valid non-negative purse amount.");
  }

  if (suffix === "cr" || suffix === "crore" || suffix === "crores") {
    return Math.round(amount * 10_000_000);
  }

  if (suffix === "l" || suffix === "lac" || suffix === "lakh" || suffix === "lakhs") {
    return Math.round(amount * 100_000);
  }

  if (suffix === "k" || suffix === "thousand") {
    return Math.round(amount * 1_000);
  }

  return Math.round(amount);
}

export function toErrorMessage(error: unknown) {
  // fetch() rejects with a browser text ("Failed to fetch", "Load failed", "NetworkError...")
  // when the request did not reach the server.
  if (error instanceof TypeError && /fetch|network|load failed/i.test(error.message)) {
    return "No connection to the server. Check your internet connection and try again.";
  }
  if (error instanceof Error) {
    return error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  return "Something went wrong.";
}

export function deriveRoleLabel(member: {
  isAdmin: boolean;
  isPlayer: boolean;
}) {
  if (member.isAdmin && member.isPlayer) {
    return "Admin + Player";
  }

  if (member.isAdmin) {
    return "Admin";
  }

  return "Player";
}

export function safeJsonParse<T>(value: string, fallback: T) {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}
