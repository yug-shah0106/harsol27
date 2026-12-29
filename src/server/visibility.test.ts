import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { daysFromToday, makeIndustry, makeProduct, makeSeller } from "../../tests/factories";
import { db } from "./db";
import { indiaToday, publicProductWhere } from "./visibility";

afterAll(() => db().$disconnect());

describe("indiaToday", () => {
  it("uses the date in India, not UTC", () => {
    // 19:00 UTC on 7 Oct is 00:30 on 8 Oct in India.
    expect(indiaToday(new Date("2026-10-07T19:00:00Z")).toISOString()).toBe("2026-10-08T00:00:00.000Z");
    // 18:29 UTC is still 23:59 on 7 Oct in India.
    expect(indiaToday(new Date("2026-10-07T18:29:00Z")).toISOString()).toBe("2026-10-07T00:00:00.000Z");
  });
});

describe("publicProductWhere", () => {
  let industryId: string;
  let inactiveIndustryId: string;
  beforeAll(async () => {
    industryId = (await makeIndustry()).id;
    inactiveIndustryId = (await makeIndustry(false)).id;
  });

  async function isPublic(productId: string) {
    return (await db().product.count({ where: { AND: [{ id: productId }, publicProductWhere()] } })) === 1;
  }

  it.each([
    ["never paid (selling is free)", {}],
    ["paid before selling was free, until a date that has passed", { paidUntil: daysFromToday(-1) }],
  ])("shows a listed product of an approved seller who %s", async (_label, options) => {
    const { seller } = await makeSeller(options);
    expect(await isPublic((await makeProduct(seller.id, industryId)).id)).toBe(true);
  });

  it.each([
    ["the seller is pending", { status: "PENDING" as const }],
    ["the seller is suspended", { status: "SUSPENDED" as const }],
    ["the seller was rejected", { status: "REJECTED" as const }],
  ])("hides products when %s", async (_label, options) => {
    const { seller } = await makeSeller(options);
    expect(await isPublic((await makeProduct(seller.id, industryId)).id)).toBe(false);
  });

  it("hides products that are hidden by the seller, removed by staff, or in an inactive industry", async () => {
    const { seller } = await makeSeller();
    expect(await isPublic((await makeProduct(seller.id, industryId, { isHidden: true })).id)).toBe(false);
    expect(await isPublic((await makeProduct(seller.id, industryId, { removedAt: new Date() })).id)).toBe(false);
    expect(await isPublic((await makeProduct(seller.id, inactiveIndustryId)).id)).toBe(false);
  });
});
