// The subscriptions from before selling became free (client, 2026-12-29), for the admin's read-only records.
// Dates are whole days stored as UTC midnight (Postgres `date`).

const DAY_MS = 86_400_000;

/** Stored as `daysBefore` for the "your listings are now hidden" email, which was sent the day after paid-until. */
export const EXPIRED_NOTICE = -1;
export const addDays = (day: Date, days: number) => new Date(day.getTime() + days * DAY_MS);

/** The same day `months` later; the month's last day when it is shorter (31 Jan + 1 month → 28 Feb). */
export function addMonths(day: Date, months: number): Date {
  const next = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + months, day.getUTCDate()));
  return next.getUTCDate() === day.getUTCDate() ? next : new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth() + months + 1, 0));
}

/**
 * A Seller registration's subscription: it starts the India-time day they registered (and paid) and runs
 * `months` months, through the day before the same date (19 Oct 2026, 15 months → 18 Jan 2028).
 */
export function registrationSubscription(registeredAt: Date, months: number): { from: Date; until: Date; months: number } {
  const from = new Date(`${new Date(registeredAt.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10)}T00:00:00.000Z`);
  return { from, until: subscriptionEnd(from, months), months };
}

/** The last day of a subscription starting on `from` for `months` months: the day before the same date. */
export function subscriptionEnd(from: Date, months: number): Date {
  const end = addMonths(from, months);
  // A shorter month already ends early (31 Jan + 1 month → 28 Feb): that day is the last one.
  return end.getUTCDate() === from.getUTCDate() ? addDays(end, -1) : end;
}

export type LeadSubscriptionFields = { createdAt: Date; tenureMonths: number | null; subscriptionFrom: Date | null; subscriptionUntil: Date | null };

/**
 * A Seller registration's subscription: the dates an admin set, or else from the registration day for its
 * tenure. Null for registrations from before the fee. It counts only once the payment is approved.
 */
export function leadSubscription(lead: LeadSubscriptionFields): { from: Date; until: Date; months: number | null } | null {
  if (lead.subscriptionFrom && lead.subscriptionUntil) return { from: lead.subscriptionFrom, until: lead.subscriptionUntil, months: lead.tenureMonths };
  return lead.tenureMonths ? registrationSubscription(lead.createdAt, lead.tenureMonths) : null;
}

/** "7 Oct 2027". */
export function formatDay(day: Date): string {
  return day.toLocaleDateString("en-IN", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });
}

/** "2027-10-07". */
export const toDateInput = (day: Date) => day.toISOString().slice(0, 10);

export function formatRupees(paise: number): string {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: paise % 100 ? 2 : 0 }).format(paise / 100);
}
