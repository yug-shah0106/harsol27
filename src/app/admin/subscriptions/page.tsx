import type { Metadata } from "next";
import Link from "next/link";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDay } from "@/lib/subscription";
import { requireStaff } from "@/server/authz";
import { listPaidLeads } from "@/server/leads";
import { listPaidSellers } from "@/server/subscriptions";
import { categoryLabel, formatIst } from "../leads/format";

export const metadata: Metadata = { title: "Subscriptions" };

// Read-only: registering and selling are free since 2026-12-29. What was paid before that stays on record here.
export default async function SubscriptionsPage() {
  await requireStaff();
  const [paidLeads, sellers] = await Promise.all([listPaidLeads(), listPaidSellers()]);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="text-2xl font-bold">Subscriptions</h1>
        <p className="mt-1 text-muted-foreground">Registering and selling are free now. These are the payments from before that; they change nothing on the site.</p>
      </div>

      {/* Seller registrations whose payment an admin approved, ending soonest first. */}
      <section aria-labelledby="paid-registrations-heading" className="flex flex-col gap-3">
        <div>
          <h2 id="paid-registrations-heading" className="text-lg font-semibold">
            Seller registrations
          </h2>
          <p className="mt-1 text-muted-foreground">Registrations whose payment was approved.</p>
        </div>
        {paidLeads.length === 0 ? (
          <p className="text-sm text-muted-foreground">No approved payments.</p>
        ) : (
          <div className="rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Name</TableHead>
                  <TableHead scope="col">WhatsApp number</TableHead>
                  <TableHead scope="col">Category</TableHead>
                  <TableHead scope="col">Start</TableHead>
                  <TableHead scope="col">End</TableHead>
                  <TableHead scope="col">Tenure</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {paidLeads.map((lead) => (
                  <TableRow key={lead.id}>
                    <TableCell className="font-medium whitespace-normal">
                      <Link href={`/admin/leads/${lead.id}`} className="text-primary underline">
                        {lead.fullName}
                      </Link>
                    </TableCell>
                    <TableCell>{lead.phone}</TableCell>
                    <TableCell>{categoryLabel(lead.businessCategory)}</TableCell>
                    <TableCell>{formatDay(lead.subscription!.from)}</TableCell>
                    <TableCell>{formatDay(lead.subscription!.until)}</TableCell>
                    <TableCell>{lead.subscription!.months ? `${lead.subscription!.months} months` : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>

      <section aria-labelledby="paid-sellers-heading" className="flex flex-col gap-3">
        <div>
          <h2 id="paid-sellers-heading" className="text-lg font-semibold">
            Marketplace sellers
          </h2>
          <p className="mt-1 text-muted-foreground">Sellers with a recorded payment. Open one to see its payments.</p>
        </div>
        {sellers.length === 0 ? (
          <p className="text-sm text-muted-foreground">No recorded payments.</p>
        ) : (
          <div className="rounded-xl border border-border bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">Company</TableHead>
                  <TableHead scope="col">City</TableHead>
                  <TableHead scope="col">Paid until</TableHead>
                  <TableHead scope="col">Last payment recorded (IST)</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sellers.map((seller) => (
                  <TableRow key={seller.id}>
                    <TableCell className="font-medium">
                      <Link href={`/admin/sellers/${seller.id}#subscription`} className="text-primary underline">
                        {seller.companyName}
                      </Link>
                    </TableCell>
                    <TableCell>{seller.city}</TableCell>
                    <TableCell className="whitespace-nowrap">{seller.paidUntil ? formatDay(seller.paidUntil) : "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">{seller.subscriptions[0] ? formatIst(seller.subscriptions[0].createdAt) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </section>
    </div>
  );
}
