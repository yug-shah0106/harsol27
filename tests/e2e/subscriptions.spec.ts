import { expect, test } from "@playwright/test";
import { expectAccessible, newPage, unique, watchCsp } from "./helpers";
import { completeSignIn, makeApprovedSeller, randomMobile, sellerOf, withDb } from "./member";
import { signInAs, STAFF } from "./staff";

test("a payment recorded before selling was free stays on record for staff, with nothing left to fill in", async ({ browser }) => {
  const company = `Desai Brass ${unique()}`;
  const seller = await newPage(browser);
  const mobile = randomMobile();
  await seller.goto("/sign-in?next=/seller/dashboard");
  await completeSignIn(seller, mobile);
  await makeApprovedSeller(mobile.e164, company);
  const { id } = await sellerOf(mobile.e164);
  await withDb((db) =>
    db.query(
      `INSERT INTO "SubscriptionChange" ("id","sellerId","newPaidUntil","amountPaise","reference","actorId")
       SELECT gen_random_uuid(), $1, '2027-10-07', 200000, 'UPI 998877', "id" FROM "User" WHERE "email" = $2`,
      [id, STAFF.admin.email],
    ),
  );

  const admin = await newPage(browser);
  const csp = watchCsp(admin);
  await signInAs(admin, STAFF.admin);
  await admin.getByRole("link", { name: "Subscriptions", exact: true }).click();
  await expect(admin.getByRole("heading", { level: 1, name: "Subscriptions" })).toBeVisible();
  await expectAccessible(admin);
  await admin.getByRole("link", { name: company }).click();
  const past = admin.getByRole("region", { name: "Past subscription" });
  await expect(past).toContainText("Paid until (none) → 7 Oct 2027");
  await expect(past).toContainText("₹2,000 · ref. UPI 998877");
  await expect(past.getByRole("button")).toHaveCount(0);
  await expectAccessible(admin);
  expect(csp).toEqual([]);
});
