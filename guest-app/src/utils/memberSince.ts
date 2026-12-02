export function normalizeMemberSince(value: unknown): string {
  if (!value) return "";
  if (typeof value === "string") return value.trim();
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? "" : value.toISOString();
  }
  if (typeof value === "object") {
    const candidate = value as {
      toDate?: () => unknown;
      seconds?: number;
      nanoseconds?: number;
      _seconds?: number;
      _nanoseconds?: number;
    };
    if (typeof candidate.toDate === "function") {
      const date = candidate.toDate();
      if (date instanceof Date && !Number.isNaN(date.getTime())) {
        return date.toISOString();
      }
      return "";
    }
    const seconds =
      typeof candidate.seconds === "number"
        ? candidate.seconds
        : typeof candidate._seconds === "number"
          ? candidate._seconds
          : null;
    if (seconds !== null) {
      const nanoseconds =
        typeof candidate.nanoseconds === "number"
          ? candidate.nanoseconds
          : typeof candidate._nanoseconds === "number"
            ? candidate._nanoseconds
            : 0;
      const date = new Date(seconds * 1000 + Math.floor(nanoseconds / 1_000_000));
      return Number.isNaN(date.getTime()) ? "" : date.toISOString();
    }
  }
  return "";
}

export function formatMemberSince(value: unknown, locale: string): string {
  const normalized = normalizeMemberSince(value);
  if (!normalized) return "—";
  const parsed = new Date(normalized);
  if (Number.isNaN(parsed.getTime())) return "—";
  return parsed.toLocaleDateString(locale, { month: "short", year: "numeric" });
}
