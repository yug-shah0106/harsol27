import { describe, expect, it } from "vitest";
import { addMonths, formatDay, formatRupees, leadSubscription, registrationSubscription } from "./subscription";

const d = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("money and dates", () => {
  it("formats for India", () => {
    expect(formatRupees(250_000_00)).toBe("₹2,50,000");
    expect(formatRupees(200_050)).toBe("₹2,000.50");
    expect(formatDay(d("2027-10-07"))).toBe("7 Oct 2027");
  });
});

describe("a Seller registration's subscription", () => {
  const day = (ymd: string) => new Date(`${ymd}T00:00:00.000Z`);

  it("runs from the India-time day they registered, through the day before the same date months later", () => {
    expect(registrationSubscription(new Date("2026-10-19T07:00:00Z"), 15)).toEqual({ from: day("2026-10-19"), until: day("2028-01-18"), months: 15 });
    // 5:00 am in India on 19 Oct is still 18 Oct in UTC: it counts as the 19th.
    expect(registrationSubscription(new Date("2026-10-18T23:30:00Z"), 15).from).toEqual(day("2026-10-19"));
  });

  it("ends on a shorter month's last day", () => {
    expect(addMonths(day("2027-01-31"), 1)).toEqual(day("2027-02-28"));
    expect(addMonths(day("2027-11-30"), 3)).toEqual(day("2028-02-29")); // a leap year
    expect(registrationSubscription(new Date("2027-01-31T06:00:00Z"), 1).until).toEqual(day("2027-02-28"));
    expect(registrationSubscription(new Date("2027-03-01T06:00:00Z"), 1).until).toEqual(day("2027-03-31"));
  });

  it("uses the dates an admin set, else the registration day and tenure, else none (before the fee)", () => {
    const registered = { createdAt: new Date("2026-10-19T07:00:00Z"), tenureMonths: 15, subscriptionFrom: null, subscriptionUntil: null };
    expect(leadSubscription(registered)).toEqual({ from: day("2026-10-19"), until: day("2028-01-18"), months: 15 });
    expect(leadSubscription({ ...registered, tenureMonths: 12, subscriptionFrom: day("2026-11-01"), subscriptionUntil: day("2027-12-31") })).toEqual({ from: day("2026-11-01"), until: day("2027-12-31"), months: 12 });
    expect(leadSubscription({ ...registered, tenureMonths: null })).toBeNull();
  });
});
