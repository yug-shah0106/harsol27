import { BUSINESS_CATEGORIES } from "@/lib/lead-schema";
import type { LeadDecisionValue } from "@/lib/lead-status";
import { formatDay, leadSubscription, type LeadSubscriptionFields } from "@/lib/subscription";

/** All staff-facing times are shown in India time, whatever the server's time zone. */
export function formatIst(date: Date): string {
  return date.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" });
}

export function categoryLabel(value: string): string {
  return BUSINESS_CATEGORIES.find((c) => c.value === value)?.label ?? value;
}

/** What a registration paid for while there was a fee, as staff see it: its length and dates, or why there is none. */
export function subscriptionText(lead: LeadSubscriptionFields & { payment: LeadDecisionValue }): string {
  const subscription = leadSubscription(lead);
  if (!subscription) return "None";
  if (lead.payment !== "APPROVED") return lead.payment === "REJECTED" ? "None (payment rejected)" : "None (payment not checked)";
  return `${subscription.months ? `${subscription.months} months: ` : ""}${formatDay(subscription.from)} to ${formatDay(subscription.until)}`;
}
