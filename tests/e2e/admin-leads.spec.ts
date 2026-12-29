import { expect, test, type Page } from "@playwright/test";
import { choose, expectAccessible, fillLeadForm, newPage, unique } from "./helpers";
import { withDb } from "./member";
import { signInAs, STAFF, uniqueIp } from "./staff";

async function submitLead(page: Page, name: string, email: string) {
  await page.goto("/?utm_source=newsletter&utm_campaign=diwali&ignored=1"); // arrives by a campaign link
  await page.waitForFunction(() => sessionStorage.getItem("harsol27.utm"));
  await page.goto("/Seller-Registration");
  await fillLeadForm(page, { name, phone: "98250 54321", email, category: "Trading", industry: "Ceramics & Tiles" });
  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByRole("status")).toContainText("We have received your details");
}

test("payments from while registering had a fee stay on record, read-only: the lead, Subscriptions, and the UPI transactions tab with its download", async ({ browser }) => {
  const name = `Lead Upi Journey ${unique()}`;
  const upiTransactionId = `T${Date.now()}`;
  const visitor = await newPage(browser, uniqueIp());
  const email = `upi.${unique()}@example.test`;
  await submitLead(visitor, name, email);
  await visitor.close();
  // As the form and an admin left it back then: 12 months from 1 Nov 2026, payment approved.
  await withDb((db) =>
    db.query(
      `UPDATE "Lead" SET "upiTransactionId" = $2, "payment" = 'APPROVED', "tenureMonths" = 12, "subscriptionFrom" = '2026-11-01', "subscriptionUntil" = '2027-10-31' WHERE "email" = $1`,
      [email, upiTransactionId],
    ),
  );

  const page = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": uniqueIp() } })).newPage();
  await signInAs(page, STAFF.admin);
  await page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "UPI transactions" }).click();
  const row = page.getByRole("row").filter({ hasText: upiTransactionId });
  await expect(row.getByRole("link", { name })).toBeVisible();
  await expectAccessible(page);

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByRole("link", { name: "Download" }).click()]);
  expect(download.suggestedFilename()).toMatch(/^harsol27-upi-transactions-\d{4}-\d{2}-\d{2}\.xlsx$/);

  await row.getByRole("link", { name }).click();
  await expect(page.getByText(upiTransactionId)).toBeVisible();
  await expect(page.getByText("12 months: 1 Nov 2026 to 31 Oct 2027", { exact: true })).toBeVisible();
  await expect(page.getByRole("combobox", { name: /^Payment for/ })).toHaveCount(0);

  await page.goto("/admin/subscriptions");
  const paid = page.getByRole("region", { name: "Seller registrations" }).getByRole("row", { name: new RegExp(name) });
  for (const text of ["1 Nov 2026", "31 Oct 2027", "12 months"]) await expect(paid).toContainText(text);
});

test("admin finds a new lead, sees staff-only details, and changes its status with history", async ({ browser }) => {
  const ip = uniqueIp();
  const name = `Lead Admin Journey ${unique()}`;
  const visitor = await newPage(browser, ip); // the IP header goes to the app only: storage's CORS rule refuses it
  await submitLead(visitor, name, `journey.${unique()}@example.test`);
  await visitor.close();

  const page = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": uniqueIp() } })).newPage();
  await signInAs(page, STAFF.admin);
  await page.getByRole("navigation", { name: "Admin" }).getByRole("link", { name: "Leads" }).click();

  await page.getByLabel("Search name, email or phone").fill(name);
  await choose(page, "Status", "New");
  await page.getByRole("button", { name: "Apply" }).click();
  await expect(page).toHaveURL(/status=NEW/);
  await expect(page.getByText("1 lead")).toBeVisible();
  await expectAccessible(page);

  // The approval pill: Pending, then Approved, Rejected and back to Pending, straight from the list. The pill
  // shows a choice at once; each step waits for the save itself before reloading to check it stuck.
  const approval = page.getByRole("row", { name: new RegExp(name) }).getByRole("combobox", { name: new RegExp(`^Approval for ${name}`) });
  await expect(approval).toHaveText("Pending");
  for (const choice of ["Approved", "Rejected", "Pending"]) {
    await approval.click();
    await expect(page.getByRole("listbox").getByRole("option")).toHaveText(["Pending", "Approved", "Rejected"]);
    // The table scrolls sideways, which used to clip the list: every option must be fully on screen.
    await expect(page.getByRole("option", { name: "Rejected" })).toBeInViewport({ ratio: 1 });
    const saved = page.waitForResponse((r) => r.request().method() === "POST" && "next-action" in r.request().headers());
    await page.getByRole("option", { name: choice }).click();
    await saved;
    await expect(approval).toHaveText(choice);
    await page.reload();
    await expect(approval).toHaveText(choice);
  }

  await page.getByRole("link", { name }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByText("Payment", { exact: true })).toHaveCount(0); // registering is free
  await expect(page.getByText(ip)).toBeVisible(); // source IP is shown to staff
  await expect(page.getByText("source: newsletter · campaign: diwali")).toBeVisible(); // the campaign it came from
  await expect(page.getByText("Ceramics & Tiles")).toBeVisible();

  await choose(page, "New status", "Contacted");
  await page.getByLabel("Note (optional)").fill("Spoke on the phone");
  await page.getByRole("button", { name: "Save status" }).click();
  await expect(page.getByRole("status")).toContainText("Status updated.");

  const history = page.getByRole("region", { name: "Status history" });
  await expect(history.getByText("New → Contacted")).toBeVisible();
  await expect(history.getByText("Approval: Pending → Approved")).toBeVisible();
  await expect(history.getByText("Approval: Approved → Rejected")).toBeVisible();
  await expect(history.getByText("Approval: Rejected → Pending")).toBeVisible();
  await expect(history.getByText(`by ${STAFF.admin.name}`)).toHaveCount(4); // three approval changes, one status change
  await expect(history.getByText("Spoke on the phone")).toBeVisible();
  await expectAccessible(page);
});

test("a viewer can read leads but gets no controls to change them", async ({ browser }) => {
  const name = `Lead Viewer Journey ${unique()}`;
  const visitor = await newPage(browser);
  await submitLead(visitor, name, `viewer.${unique()}@example.test`);
  await visitor.close();

  const page = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": uniqueIp() } })).newPage();
  await signInAs(page, STAFF.viewer);
  await page.goto(`/admin/leads?q=${encodeURIComponent(name)}`);
  await expect(page.getByRole("row", { name: new RegExp(name) }).getByText("Pending")).toBeVisible(); // the decision, read only
  await expect(page.getByRole("combobox", { name: /^Approval for/ })).toHaveCount(0);
  await page.getByRole("link", { name }).click();
  await expect(page.getByText("You have view-only access.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save status" })).toHaveCount(0);
});

test("the overview shows seller registrations by approval, and its cards open the filtered list", async ({ browser }) => {
  const visitor = await newPage(browser);
  await submitLead(visitor, `Lead Overview ${unique()}`, `overview.${unique()}@example.test`);
  await visitor.close();

  const page = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": uniqueIp() } })).newPage();
  await signInAs(page, STAFF.admin);
  for (const heading of ["Seller registrations", "Registrations, last 14 days", "Waiting for approval", "Top native places", "By category", "Marketplace"]) {
    await expect(page.getByRole("heading", { name: heading })).toBeVisible();
  }
  await expect(page.getByRole("img", { name: /^Registrations per day:/ })).toBeVisible();
  await expectAccessible(page);

  await page.getByRole("link", { name: /^Pending/ }).click();
  await expect(page).toHaveURL(/\/admin\/leads\?decision=PENDING$/);
  await expect(page.getByRole("combobox", { name: "Approval", exact: true })).toHaveText("Pending");
  await expect(page.getByRole("row").nth(1).getByRole("combobox", { name: /^Approval for/ })).toHaveText("Pending");
});

test("an approved registration gets a login from the team; an admin can reset its password; it stops working once rejected", async ({ browser }) => {
  test.setTimeout(150_000); // deliberately slow password hashes (argon2id)
  const name = `Lead Login ${unique()}`;
  const visitor = await newPage(browser);
  await submitLead(visitor, name, `login.${unique()}@example.test`);
  await visitor.close();

  const page = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": uniqueIp() } })).newPage();
  await signInAs(page, STAFF.admin);
  await page.goto(`/admin/leads?q=${encodeURIComponent(name)}`);
  const approval = page.getByRole("combobox", { name: /^Approval for/ });
  await page.getByRole("link", { name }).click();
  const login = page.getByRole("region", { name: "Seller login" });
  await expect(login).toContainText("A login can be made once the registration is approved.");

  // Approve, then make the login: the username is suggested from the name; the password is generated.
  await approval.click();
  const saved = page.waitForResponse((r) => r.request().method() === "POST" && "next-action" in r.request().headers());
  await page.getByRole("option", { name: "Approved" }).click();
  await saved;
  await page.reload();
  const username = `${name.split(" ")[2]!.toLowerCase()}`; // the unique part, so no other test has it
  await login.getByLabel("Username").fill(username);
  await login.getByRole("button", { name: "Create login" }).click();
  await expect(login).toContainText("Login made and emailed to"); // the worker in these tests runs photos only: nothing is really sent
  const password = (await login.locator("dd").nth(1).innerText()).trim();
  expect(password).toMatch(/^[a-zA-Z2-9]{12}$/);
  await expect(login.getByRole("button", { name: "Copy username and password" })).toBeVisible();
  await expectAccessible(page);
  await page.reload();
  await expect(login.locator("dd").nth(0)).toHaveText(username); // both stay for admins
  await expect(login.locator("dd").nth(1)).toHaveText(password);

  // The seller signs in with it on the seller sign-in, lands on their dashboard, and sees their registration on
  // their account page.
  const seller = await newPage(browser);
  await seller.goto("/seller/sign-in");
  await seller.getByLabel("Username").fill(username);
  await seller.getByLabel("Password", { exact: true }).fill(password);
  await seller.getByRole("button", { name: "Sign in" }).click();
  await expect(seller).toHaveURL(/\/seller\/dashboard$/, { timeout: 20_000 });
  await seller.goto("/account");
  const registration = seller.getByRole("region", { name: "Your seller registration" });
  await expect(registration).toContainText("Approved");

  // Forgotten password: only an admin can reset it. The new one replaces the old, which stops working, and
  // the seller is signed out.
  await login.getByRole("button", { name: "Reset password" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Reset password" }).click();
  await expect(login).toContainText("Password reset and emailed to", { timeout: 20_000 });
  const newPassword = (await login.locator("dd").nth(1).innerText()).trim();
  expect(newPassword).toMatch(/^[a-zA-Z2-9]{12}$/);
  expect(newPassword).not.toBe(password);
  await page.reload();
  await expect(login.locator("dd").nth(1)).toHaveText(newPassword);

  // A viewer sees the username, never the password.
  const viewer = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": uniqueIp() } })).newPage();
  await signInAs(viewer, STAFF.viewer);
  await viewer.goto(page.url());
  const viewerLogin = viewer.getByRole("region", { name: "Seller login" });
  await expect(viewerLogin).toContainText(username);
  await expect(viewerLogin).not.toContainText(newPassword);
  await expect(viewerLogin.getByRole("button")).toHaveCount(0);
  await seller.goto("/seller/dashboard");
  await expect(seller).toHaveURL(/\/seller\/sign-in\?next=%2Fseller%2Fdashboard$/);
  await seller.getByLabel("Username").fill(username);
  await seller.getByLabel("Password", { exact: true }).fill(password);
  await seller.getByRole("button", { name: "Sign in" }).click();
  await expect(seller.getByRole("main").getByRole("alert")).toContainText("Username or password is incorrect", { timeout: 20_000 });
  await seller.getByLabel("Password", { exact: true }).fill(newPassword);
  await seller.getByRole("button", { name: "Sign in" }).click();
  await expect(seller).toHaveURL(/\/seller\/dashboard$/, { timeout: 20_000 });
  await page.reload();

  // Rejected: the login stops working at once, even for the open session.
  await approval.click();
  const rejected = page.waitForResponse((r) => r.request().method() === "POST" && "next-action" in r.request().headers());
  await page.getByRole("option", { name: "Rejected" }).click();
  await rejected;
  await seller.goto("/seller/dashboard");
  await expect(seller).toHaveURL(/\/seller\/sign-in\?next=%2Fseller%2Fdashboard$/);
  await seller.getByLabel("Username").fill(username);
  await seller.getByLabel("Password", { exact: true }).fill(newPassword);
  await seller.getByRole("button", { name: "Sign in" }).click();
  await expect(seller.getByRole("main").getByRole("alert")).toContainText("Username or password is incorrect", { timeout: 20_000 });
});

test("a new registration shows on the open leads list without a reload", async ({ browser }) => {
  const page = await (await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": uniqueIp() } })).newPage();
  await signInAs(page, STAFF.viewer);
  await page.goto("/admin/leads");
  const name = `Lead Live ${unique()}`;
  const visitor = await newPage(browser);
  await submitLead(visitor, name, `live.${unique()}@example.test`);
  await expect(page.getByRole("link", { name })).toBeVisible({ timeout: 25_000 }); // checked every 10 seconds
});

test("a lead that does not exist shows the admin's own not-found page", async ({ browser }) => {
  const page = await newPage(browser);
  await signInAs(page, STAFF.admin);
  expect((await page.goto(`/admin/leads/${crypto.randomUUID()}`))?.status()).toBe(404);
  await expect(page.getByRole("heading", { level: 1, name: "Not found" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Admin" })).toBeVisible();
  await expect(page.locator("header")).toHaveCount(1);
});

test("lead pages are staff-only", async ({ page }) => {
  await page.goto("/admin/leads");
  await expect(page).toHaveURL(/\/staff\/sign-in$/);
});
