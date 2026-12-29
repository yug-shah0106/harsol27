import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { db } from "./db";
import { UserFacingError } from "./errors";
import { getBoss, QUEUES } from "./jobs";
import { changeLeadStatus, countPerIndiaDay, decideLead, indiaDay, LEAD_IP_RULE, leadListParamsSchema, listLeads, listPaidLeads, submitLead } from "./leads";
import { createLeadLogin, generatePassword } from "./member-logins";
import { verifyPassword } from "./password";
import type { StaffUser } from "./staff-policy";

const run = crypto.randomUUID().slice(0, 8);
let industryId: string;
let inactiveIndustryId: string;
let admin: StaffUser;

const headersFor = (ip: string) => new Headers({ "x-forwarded-for": ip, "user-agent": "vitest" });
const uniqueIp = () => `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

/** A complete form. */
function form(overrides: Record<string, string | string[]> = {}) {
  const fd = new FormData();
  const values = {
    firstName: "Asha",
    fatherName: "Ramesh",
    lastName: "Patel",
    nativePlace: "Harsol",
    address: "12 Station Road",
    city: "Talod",
    state: "Gujarat",
    pincode: "383 215",
    phone: "98765 43210",
    email: `Asha.${run}@Example.com`,
    businessCategory: "MANUFACTURING",
    industryIds: [industryId],
    ...overrides,
  };
  for (const [k, v] of Object.entries(values)) for (const one of [v].flat()) fd.append(k, one);
  return fd;
}

async function expectFieldError(promise: Promise<unknown>, field: string) {
  const error = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(UserFacingError);
  expect((error as UserFacingError).fields?.[field]).toBeTruthy();
}

beforeAll(async () => {
  const active = await db().industry.create({ data: { name: `Test ${run}`, nameKey: `test ${run}`, slug: `test-${run}`, sortOrder: 9000 } });
  const inactive = await db().industry.create({
    data: { name: `Old ${run}`, nameKey: `old ${run}`, slug: `old-${run}`, sortOrder: 9001, isActive: false },
  });
  industryId = active.id;
  inactiveIndustryId = inactive.id;
  const user = await db().user.create({ data: { name: "Lead Admin", email: `lead-admin-${run}@example.test`, role: "ADMIN" } });
  admin = { id: user.id, name: user.name, email: user.email, role: "ADMIN" };
});

afterAll(async () => {
  await (await getBoss()).stop({ graceful: false });
  await db().$disconnect();
});

describe("submitLead", () => {
  it("saves a normalised lead and queues both emails in the same transaction", async () => {
    const email = `asha.${run}@example.com`;
    await submitLead(form(), headersFor("203.0.113.7"));
    const lead = await db().lead.findFirstOrThrow({ where: { email } });
    expect(lead).toMatchObject({ phone: "+919876543210", status: "NEW", sourceIp: "203.0.113.7", userAgent: "vitest" });
    // The name in its parts, and whole (as staff see it); the address in its parts.
    expect(lead).toMatchObject({ firstName: "Asha", fatherName: "Ramesh", lastName: "Patel", fullName: "Asha Ramesh Patel" });
    expect(lead).toMatchObject({ address: "12 Station Road", city: "Talod", state: "Gujarat", pincode: "383215" });
    expect(lead).toMatchObject({ tenureMonths: null, paymentProofKey: null, upiTransactionId: null }); // registering is free

    const jobs = await db().$queryRaw<{ name: string }[]>`
      SELECT name FROM pgboss.job WHERE data->>'leadId' = ${lead.id} ORDER BY name`;
    expect(jobs.map((j) => j.name)).toEqual([QUEUES.leadConfirmation, QUEUES.leadTeamAlert].sort());
  });

  it("saves a registration whatever extra fields the browser's autofill adds (the old honeypot dropped them)", async () => {
    const email = `autofill.${run}@example.com`;
    await submitLead(form({ email, company_website: "Patel Traders" }), headersFor(uniqueIp()));
    expect(await db().lead.count({ where: { email } })).toBe(1);
  });

  it("re-validates every field on the server", async () => {
    await expectFieldError(submitLead(form({ email: "nope" }), headersFor(uniqueIp())), "email");
    await expectFieldError(submitLead(form({ phone: "12345" }), headersFor(uniqueIp())), "phone");
    await expectFieldError(submitLead(form({ businessCategory: "FARMING" }), headersFor(uniqueIp())), "businessCategory");
  });

  it("saves 'Other' as the visitor's own words, with no listed industry", async () => {
    const email = `other.${run}@example.com`;
    await submitLead(form({ email, industryIds: ["other"], industryOther: "  Solar panels " }), headersFor(uniqueIp()));
    const lead = await db().lead.findFirstOrThrow({ where: { email }, include: { industries: true } });
    expect(lead).toMatchObject({ industries: [], industryOther: "Solar panels" });
    await expectFieldError(submitLead(form({ email: `other2.${run}@example.com`, industryIds: ["other"] }), headersFor(uniqueIp())), "industryOther");
  });

  it("saves the one chosen industry, plus the optional links, and refuses a second industry", async () => {
    const email = `one.${run}@example.com`;
    await submitLead(form({ email, industryIds: [industryId], website: "shah.example", instagram: "@shah", mapsLink: "" }), headersFor(uniqueIp()));
    const lead = await db().lead.findFirstOrThrow({ where: { email }, include: { industries: { select: { id: true } } } });
    expect(lead.industries.map((i) => i.id)).toEqual([industryId]);
    expect(lead).toMatchObject({ website: "https://shah.example/", instagram: "shah", mapsLink: null, industryOther: null });

    // Its own second industry: CI's database holds only the one the tests create.
    const second = (await db().industry.create({ data: { name: `Second ${run}`, nameKey: `second ${run}`, slug: `second-${run}`, sortOrder: 999 } })).id;
    await expectFieldError(submitLead(form({ email: `two.${run}@example.com`, industryIds: [industryId, second] }), headersFor(uniqueIp())), "industryIds");
  });

  it("rejects an industry that is inactive or does not exist", async () => {
    await expectFieldError(submitLead(form({ industryIds: [inactiveIndustryId] }), headersFor(uniqueIp())), "industryIds");
    await expectFieldError(submitLead(form({ industryIds: [industryId, crypto.randomUUID()] }), headersFor(uniqueIp())), "industryIds");
  });

  it("rate-limits submissions per IP", async () => {
    const ip = uniqueIp();
    for (let i = 0; i < LEAD_IP_RULE.max; i++) await submitLead(form({ email: `rl${i}.${run}@example.com` }), headersFor(ip));
    await expect(submitLead(form({ email: `rl-over.${run}@example.com` }), headersFor(ip))).rejects.toThrow(/Too many submissions/);
  });
});

describe("the overview's days", () => {
  it("counts registrations per India-time day, ending today", () => {
    const now = new Date("2026-10-19T10:00:00Z"); // 3:30 pm in India
    expect(indiaDay(new Date("2026-10-18T18:29:00Z"))).toBe("2026-10-18"); // 11:59 pm in India
    expect(indiaDay(new Date("2026-10-18T18:30:00Z"))).toBe("2026-10-19"); // midnight in India
    const dates = ["2026-10-18T18:30:00Z", "2026-10-19T09:00:00Z", "2026-10-18T10:00:00Z", "2026-10-01T10:00:00Z"].map((d) => new Date(d));
    expect(countPerIndiaDay(dates, now, 3)).toEqual([
      { day: "2026-10-17", count: 0 },
      { day: "2026-10-18", count: 1 },
      { day: "2026-10-19", count: 2 }, // the one older than three days is left out
    ]);
  });
});

describe("decideLead", () => {
  it("approves a lead, lets the decision be changed later (back to pending too), and records each change", async () => {
    const email = `decide.${run}@example.com`;
    await submitLead(form({ email }), headersFor(uniqueIp()));
    const lead = await db().lead.findFirstOrThrow({ where: { email } });
    expect(lead.decision).toBe("PENDING");

    await decideLead({ leadId: lead.id, decision: "APPROVED" }, admin);
    await decideLead({ leadId: lead.id, decision: "PENDING" }, admin);
    await decideLead({ leadId: lead.id, decision: "REJECTED" }, admin);

    const history = await db().leadDecisionChange.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "asc" } });
    expect(history.map((h) => [h.fromDecision, h.toDecision, h.actorId])).toEqual([
      ["PENDING", "APPROVED", admin.id],
      ["APPROVED", "PENDING", admin.id],
      ["PENDING", "REJECTED", admin.id],
    ]);
    expect((await db().lead.findUniqueOrThrow({ where: { id: lead.id } })).decision).toBe("REJECTED");
    expect((await db().lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("NEW"); // the contact status is separate

    await expect(decideLead({ leadId: lead.id, decision: "REJECTED" }, admin)).rejects.toThrow(/already rejected/);
    await expectFieldError(decideLead({ leadId: lead.id, decision: "MAYBE" }, admin), "decision");
    await expect(decideLead({ leadId: crypto.randomUUID(), decision: "APPROVED" }, admin)).rejects.toThrow(/no longer exists/);
  });

  it("still lists the registrations that paid while there was a fee, with the dates on record", async () => {
    const paidEmail = `payment.${run}@example.com`;
    await submitLead(form({ email: paidEmail }), headersFor(uniqueIp()));
    const [subscriptionFrom, subscriptionUntil] = [new Date("2026-11-01T00:00:00Z"), new Date("2027-10-31T00:00:00Z")];
    const lead = await db().lead.update({
      where: { id: (await db().lead.findFirstOrThrow({ where: { email: paidEmail } })).id },
      data: { payment: "APPROVED", tenureMonths: 12, subscriptionFrom, subscriptionUntil },
    });
    expect((await listPaidLeads()).find((l) => l.id === lead.id)?.subscription).toEqual({ from: subscriptionFrom, until: subscriptionUntil, months: 12 });
  });
});

describe("member logins", () => {
  it("are made by an admin for an approved registration, once, with a unique username and a password shown only then", async () => {
    const email = `login.${run}@example.com`;
    await submitLead(form({ email }), headersFor(uniqueIp()));
    const lead = await db().lead.findFirstOrThrow({ where: { email } });
    const username = `asha.${run}`;

    await expect(createLeadLogin({ leadId: lead.id, username }, admin)).rejects.toThrow(/once the registration is approved/);
    await decideLead({ leadId: lead.id, decision: "APPROVED" }, admin);
    await expectFieldError(createLeadLogin({ leadId: lead.id, username: "A b" }, admin), "username");

    const login = await createLeadLogin({ leadId: lead.id, username: username.toUpperCase() }, admin); // stored lowercase
    expect(login.username).toBe(username);
    expect(login.password).toMatch(/^[a-zA-Z2-9]{12}$/);
    const user = await db().user.findUniqueOrThrow({ where: { username }, include: { accounts: true } });
    expect(user).toMatchObject({ role: "MEMBER", email, name: "Asha Ramesh Patel", mobile: "+919876543210", disabledAt: null });
    expect(await verifyPassword({ hash: user.accounts[0]!.password!, password: login.password! })).toBe(true); // only its hash is kept
    expect((await db().lead.findUniqueOrThrow({ where: { id: lead.id } })).userId).toBe(user.id);
    expect(await db().auditLog.count({ where: { action: "MEMBER_LOGIN_CREATED", entityId: lead.id } })).toBe(1);

    await expect(createLeadLogin({ leadId: lead.id, username: `other.${run}` }, admin)).rejects.toThrow(/already has a login/);

    // A second registration can't take the same username.
    const second = `login2.${run}@example.com`;
    await submitLead(form({ email: second }), headersFor(uniqueIp()));
    const other = await db().lead.findFirstOrThrow({ where: { email: second } });
    await decideLead({ leadId: other.id, decision: "APPROVED" }, admin);
    await expectFieldError(createLeadLogin({ leadId: other.id, username }, admin), "username");
  });

  it("links the person's own buyer account when its email and mobile number match, and refuses another's", async () => {
    const email = `own.${run}@example.com`;
    const username = `own.${run}`.slice(0, 30);
    const buyer = await db().user.create({ data: { name: "Asha Patel", email, mobile: "+919876543210", role: "MEMBER" } }); // buyers have no username
    await submitLead(form({ email }), headersFor(uniqueIp()));
    const lead = await db().lead.findFirstOrThrow({ where: { email } });
    await decideLead({ leadId: lead.id, decision: "APPROVED" }, admin);

    const login = await createLeadLogin({ leadId: lead.id, username }, admin);
    expect(login).toEqual({ username, password: null, linked: true });
    expect((await db().user.findUniqueOrThrow({ where: { id: buyer.id } })).username).toBe(username); // for the seller sign-in
    expect((await db().lead.findUniqueOrThrow({ where: { id: lead.id } })).userId).toBe(buyer.id);
    expect(await db().auditLog.count({ where: { action: "MEMBER_LOGIN_LINKED", entityId: lead.id } })).toBe(1);

    // Same email, another mobile number: not linked.
    const email2 = `notmine.${run}@example.com`;
    await db().user.create({ data: { name: "Someone Else", email: email2, username: `nm.${run}`.slice(0, 30), mobile: "+919000000001", role: "MEMBER" } });
    await submitLead(form({ email: email2 }), headersFor(uniqueIp()));
    const lead2 = await db().lead.findFirstOrThrow({ where: { email: email2 } });
    await decideLead({ leadId: lead2.id, decision: "APPROVED" }, admin);
    await expect(createLeadLogin({ leadId: lead2.id, username: `x.${run}`.slice(0, 30) }, admin)).rejects.toThrow(/Another account already uses/);
  });

  it("works only while the registration is approved: rejecting switches it off and signs it out, approving turns it back on", async () => {
    const email = `switch.${run}@example.com`;
    await submitLead(form({ email }), headersFor(uniqueIp()));
    const lead = await db().lead.findFirstOrThrow({ where: { email } });
    await decideLead({ leadId: lead.id, decision: "APPROVED" }, admin);
    await createLeadLogin({ leadId: lead.id, username: `switch.${run}` }, admin);
    const { userId } = await db().lead.findUniqueOrThrow({ where: { id: lead.id }, select: { userId: true } });
    await db().session.create({ data: { userId: userId!, token: `t-${run}`, expiresAt: new Date(Date.now() + 3_600_000) } });

    await decideLead({ leadId: lead.id, decision: "REJECTED" }, admin);
    expect((await db().user.findUniqueOrThrow({ where: { id: userId! } })).disabledAt).not.toBeNull();
    expect(await db().session.count({ where: { userId: userId! } })).toBe(0);

    await decideLead({ leadId: lead.id, decision: "APPROVED" }, admin);
    expect((await db().user.findUniqueOrThrow({ where: { id: userId! } })).disabledAt).toBeNull();
  });

  it("generates passwords without look-alike characters", () => {
    for (let i = 0; i < 50; i++) expect(generatePassword()).toMatch(/^[a-hjkmnp-zA-HJ-NP-Z2-9]{12}$/);
  });
});

describe("changeLeadStatus", () => {
  it("updates the status and records who changed it, from what and to what", async () => {
    const lead = await db().lead.findFirstOrThrow({ where: { email: `asha.${run}@example.com` } });
    await changeLeadStatus({ leadId: lead.id, status: "CONTACTED", note: "Called, interested" }, admin);
    await changeLeadStatus({ leadId: lead.id, status: "CONVERTED" }, admin);

    const history = await db().leadStatusChange.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: "asc" } });
    expect(history.map((h) => [h.fromStatus, h.toStatus, h.actorId, h.note])).toEqual([
      ["NEW", "CONTACTED", admin.id, "Called, interested"],
      ["CONTACTED", "CONVERTED", admin.id, null],
    ]);
    expect((await db().lead.findUniqueOrThrow({ where: { id: lead.id } })).status).toBe("CONVERTED");
  });

  it("refuses a change to the current status, an unknown status or an unknown lead", async () => {
    const lead = await db().lead.findFirstOrThrow({ where: { email: `asha.${run}@example.com` } });
    await expect(changeLeadStatus({ leadId: lead.id, status: "CONVERTED" }, admin)).rejects.toThrow(/already has this status/);
    await expectFieldError(changeLeadStatus({ leadId: lead.id, status: "WON" }, admin), "status");
    await expect(changeLeadStatus({ leadId: crypto.randomUUID(), status: "CLOSED" }, admin)).rejects.toThrow(/no longer exists/);
  });

  it("applies a duplicate change only once, even when both requests arrive together", async () => {
    const email = `race.${run}@example.com`;
    await submitLead(form({ email }), headersFor(uniqueIp()));
    const lead = await db().lead.findFirstOrThrow({ where: { email } });
    const results = await Promise.allSettled([
      changeLeadStatus({ leadId: lead.id, status: "CONTACTED" }, admin),
      changeLeadStatus({ leadId: lead.id, status: "CONTACTED" }, admin),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(await db().leadStatusChange.count({ where: { leadId: lead.id } })).toBe(1);
  });
});

describe("listLeads", () => {
  it("filters, searches and paginates", async () => {
    const params = leadListParamsSchema.parse({ industry: industryId, q: `rl1.${run}` });
    const { total, items } = await listLeads(params);
    expect(total).toBe(1);
    expect(items[0]?.email).toBe(`rl1.${run}@example.com`);

    const byStatus = await listLeads(leadListParamsSchema.parse({ industry: industryId, status: "CONVERTED" }));
    expect(byStatus.items.every((l) => l.status === "CONVERTED")).toBe(true);
  });

  it("ignores malformed URL parameters instead of failing", () => {
    expect(leadListParamsSchema.parse({ status: "HACKED", page: "-4", sort: ["oldest", "x"], industry: "1 OR 1=1" })).toEqual({
      status: undefined,
      industry: undefined,
      category: undefined,
      q: undefined,
      sort: "oldest",
      page: 1,
    });
  });
});
