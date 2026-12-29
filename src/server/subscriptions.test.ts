import { afterAll, describe, expect, it } from "vitest";
import { daysFromToday, makeSeller, makeStaff } from "../../tests/factories";
import { db } from "./db";
import { getSubscriptionForStaff, listPaidSellers } from "./subscriptions";

afterAll(() => db().$disconnect());

describe("payments recorded before selling became free", () => {
  it("lists only sellers with a recorded payment, and keeps who recorded what", async () => {
    const admin = await makeStaff();
    const paidUntil = daysFromToday(-3);
    const { seller: paid } = await makeSeller({ paidUntil });
    const { seller: free } = await makeSeller();
    await db().subscriptionChange.create({ data: { sellerId: paid.id, newPaidUntil: paidUntil, amountPaise: 200_050, reference: "UPI 4471", actorId: admin.id } });

    const ids = (await listPaidSellers()).map((s) => s.id);
    expect(ids).toContain(paid.id);
    expect(ids).not.toContain(free.id);
    const [payments] = await getSubscriptionForStaff(paid.id);
    expect(payments).toMatchObject([{ newPaidUntil: paidUntil, amountPaise: 200_050, reference: "UPI 4471", actor: { name: admin.name } }]);
  });
});
