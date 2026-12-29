import "server-only";
import { db } from "./db";

// Selling is free (client, 2026-12-29). These are the payments the team recorded before that, read-only:
// nothing sets Seller.paidUntil any more, and visibility.ts does not read it.

/** Marketplace sellers with a recorded payment, for the Subscriptions tab: ending latest first. */
export function listPaidSellers() {
  return db().seller.findMany({
    where: { subscriptions: { some: {} } },
    orderBy: [{ paidUntil: "desc" }, { id: "asc" }],
    select: {
      id: true,
      companyName: true,
      city: true,
      paidUntil: true,
      subscriptions: { orderBy: { createdAt: "desc" }, take: 1, select: { createdAt: true } },
    },
  });
}

/** For the staff seller page: every change (with the internal note) and the reminders sent. */
export function getSubscriptionForStaff(sellerId: string) {
  return db().$transaction([
    db().subscriptionChange.findMany({ where: { sellerId }, orderBy: { createdAt: "desc" }, include: { actor: { select: { name: true } } } }),
    db().subscriptionReminder.findMany({ where: { sellerId, sentAt: { not: null } }, orderBy: { sentAt: "desc" }, take: 20 }),
  ]);
}
