import type { Job, JobResult, PgBoss } from "pg-boss";
// Worker code: never import modules that pull in Next.js (e.g. errors.ts → next/navigation); they
// cannot load in the worker process.
import { leadIndustryName } from "@/lib/lead-schema";
import { db } from "./db";
import { sendEmail, type Email, type EmailConfig } from "./email";
import { toDateInput } from "@/lib/subscription";
import { openIssuedPassword } from "./issued-password";
import { QUEUES, type InquiryJob, type LeadJob, type MemberLoginJob, type PasswordResetJob, type PhotoJob, type SellerChangeJob } from "./jobs";
import { leadConfirmationEmail, leadTeamAlertEmail, type LeadForEmail } from "./lead-emails";
import { logError, logInfo } from "./log";
import { memberLoginEmail, passwordResetEmail, type MemberLoginForEmail, type PasswordResetForEmail } from "./member-emails";
import { getOpsStatus, opsAlertEmail } from "./ops";
import { purgeExpiredRequestMetadata, purgeStaleOtpChallenges, purgeUnclaimedUploads } from "./retention";
import { processPhoto } from "./photo-processing";
import { isStaffRole } from "./staff-policy";
import {
  newInquiryEmail,
  sellerApplicationAlertEmail,
  sellerDecisionEmail,
  type InquiryForEmail,
  type SellerChangeForEmail,
} from "./seller-emails";
import { indiaToday } from "./visibility";

/** `authSecret` (BETTER_AUTH_SECRET) opens the issued member passwords it emails (issued-password.ts). */
export type WorkerConfig = { email: EmailConfig; teamAlertEmails: string[]; appUrl: string; authSecret: string };

// Batches let pg-boss fetch again immediately while the queue is full (with a batch of 1 it waits a
// polling interval between jobs). Results are reported per job: one failed email is retried on its
// own and never makes the others in its batch send again.
const WORK_OPTIONS = { batchSize: 10, perJobResults: true } as const;

async function loadLead({ leadId }: LeadJob): Promise<LeadForEmail | null> {
  const lead = await db().lead.findUnique({ where: { id: leadId }, include: { industries: { select: { name: true }, orderBy: { sortOrder: "asc" } } } });
  return lead && { ...lead, industryName: leadIndustryName(lead) };
}

function loadSellerChange({ changeId }: SellerChangeJob): Promise<SellerChangeForEmail | null> {
  return db().sellerStatusChange.findUnique({
    where: { id: changeId },
    select: {
      id: true,
      fromStatus: true,
      toStatus: true,
      reason: true,
      seller: { select: { id: true, companyName: true, contactName: true, contactEmail: true, city: true, state: true } },
    },
  });
}

/** Server-side only: the seller's own contact address, to email them (allowed by the contact guard). */
function loadInquiry({ inquiryId }: InquiryJob): Promise<InquiryForEmail | null> {
  return db().inquiry.findUnique({
    where: { id: inquiryId },
    select: {
      id: true,
      buyerName: true,
      buyerPhone: true,
      message: true,
      product: { select: { name: true } },
      seller: { select: { companyName: true, contactName: true, contactEmail: true } },
    },
  });
}

/**
 * A login the team made or reset, for the member's own address. Not sent to a switched-off login, nor when the
 * issued password can't be opened (then the admin page says "Not known" and they reset it).
 */
async function loadMemberLogin(job: MemberLoginJob, authSecret: string): Promise<MemberLoginForEmail | null> {
  const user = await db().user.findUnique({ where: { id: job.userId }, select: { email: true, name: true, username: true, role: true, disabledAt: true, issuedPassword: true } });
  if (!user || user.role !== "MEMBER" || user.disabledAt) return null;
  const password = job.kind === "linked" ? null : openIssuedPassword(user.issuedPassword, authSecret);
  if (job.kind !== "linked" && !password) return null;
  return { ...job, email: user.email, name: user.name, username: user.username, password };
}

/**
 * A reset link for an active account: staff, or a member (since 2026-10-30). Until then only members passed here
 * while only staff were queued, so staff reset emails were never sent.
 */
async function loadPasswordReset({ userId, token }: PasswordResetJob): Promise<PasswordResetForEmail | null> {
  const user = await db().user.findUnique({ where: { id: userId }, select: { email: true, name: true, role: true, disabledAt: true } });
  if (!user || user.disabledAt || (user.role !== "MEMBER" && !isStaffRole(user.role))) return null;
  return { email: user.email, name: user.name, token, staff: isStaffRole(user.role) };
}

/**
 * Loads the record a job points at and sends the email built from it. A deleted record needs no email.
 */
function emailHandler<T extends object, R>(
  config: WorkerConfig,
  load: (data: T) => Promise<R | null>,
  build: (record: R) => Email | null,
) {
  return async (jobs: Job<T>[]): Promise<JobResult[]> =>
    Promise.all(
      jobs.map(async (job): Promise<JobResult> => {
        try {
          const record = await load(job.data);
          const email = record && build(record);
          if (email) await sendEmail(config.email, email);
          return { id: job.id, status: "completed" };
        } catch (error) {
          logError(error, { queue: job.name, jobId: job.id, retry: job.retryCount });
          return { id: job.id, status: "failed", output: { message: error instanceof Error ? error.message : String(error) } };
        }
      }),
    );
}

/**
 * Attaches a handler to every queue (or only to `only`, e.g. in end-to-end tests that must not send
 * email). A failed job is retried by pg-boss with backoff.
 */
export async function registerWorkers(boss: PgBoss, config: WorkerConfig, only?: ReadonlySet<string>): Promise<void> {
  const { teamAlertEmails: team, appUrl } = config;
  const wanted = (queue: string) => !only || only.has(queue);
  if (wanted(QUEUES.leadConfirmation)) await boss.work<LeadJob>(QUEUES.leadConfirmation, WORK_OPTIONS, emailHandler(config, loadLead, leadConfirmationEmail));
  if (wanted(QUEUES.leadTeamAlert)) await boss.work<LeadJob>(QUEUES.leadTeamAlert, WORK_OPTIONS, emailHandler(config, loadLead, (lead) => leadTeamAlertEmail(lead, team, appUrl)));
  if (wanted(QUEUES.sellerApplicationAlert)) await boss.work<SellerChangeJob>(QUEUES.sellerApplicationAlert,
    WORK_OPTIONS,
    emailHandler(config, loadSellerChange, (change) => sellerApplicationAlertEmail(change, team, appUrl)),
  );
  if (wanted(QUEUES.sellerDecision)) await boss.work<SellerChangeJob>(QUEUES.sellerDecision,
    WORK_OPTIONS,
    emailHandler(config, loadSellerChange, (change) => sellerDecisionEmail(change, appUrl)),
  );

  if (wanted(QUEUES.passwordResetEmail)) await boss.work<PasswordResetJob>(QUEUES.passwordResetEmail, WORK_OPTIONS, emailHandler(config, loadPasswordReset, (reset) => passwordResetEmail(reset, appUrl)));
  if (wanted(QUEUES.memberLoginEmail)) await boss.work<MemberLoginJob>(QUEUES.memberLoginEmail, WORK_OPTIONS,
    emailHandler(config, (job: MemberLoginJob) => loadMemberLogin(job, config.authSecret), (login) => memberLoginEmail(login, appUrl)),
  );

  if (wanted(QUEUES.inquiryNotification)) await boss.work<InquiryJob>(QUEUES.inquiryNotification, WORK_OPTIONS, emailHandler(config, loadInquiry, (inquiry) => newInquiryEmail(inquiry, appUrl)));

  // Selling is free (2026-12-29): the renewal reminders and the weekly renewal list stopped. pg-boss keeps schedules in
  // the database, so the ones earlier versions registered are taken out here.
  for (const queue of ["subscription-reminders", "subscription-summary"]) await boss.unschedule(queue);

  // Daily at 09:15 India time (after the nightly backup): email the team only if something needs attention.
  if (wanted(QUEUES.opsCheck)) {
    await boss.schedule(QUEUES.opsCheck, "15 9 * * *", {}, { tz: "Asia/Kolkata" });
    await boss.work<object>(QUEUES.opsCheck, WORK_OPTIONS, emailHandler(config, () => getOpsStatus(), (status) => opsAlertEmail(status, team, toDateInput(indiaToday()))));
  }

  // Photos are processed one batch of 2 at a time per worker: resizing is CPU- and memory-heavy.
  if (wanted(QUEUES.productPhoto)) await boss.work<PhotoJob>(QUEUES.productPhoto, { batchSize: 2, perJobResults: true }, async (jobs) =>
    Promise.all(
      jobs.map(async (job): Promise<JobResult> => {
        try {
          return { id: job.id, status: "completed", output: { result: await processPhoto(job.data.photoId) } };
        } catch (error) {
          logError(error, { queue: job.name, jobId: job.id, retry: job.retryCount });
          return { id: job.id, status: "failed", output: { message: error instanceof Error ? error.message : String(error) } };
        }
      }),
    ),
  );

  // Nightly at 03:15 India time. Every step is idempotent, so a missed or repeated run is harmless.
  if (wanted(QUEUES.dataRetention)) await boss.schedule(QUEUES.dataRetention, "15 3 * * *", null, { tz: "Asia/Kolkata" });
  if (wanted(QUEUES.dataRetention)) await boss.work(QUEUES.dataRetention, async () => {
    logInfo("retention run", {
      requestMetadata: await purgeExpiredRequestMetadata(),
      otpChallenges: await purgeStaleOtpChallenges(),
      unclaimedUploads: await purgeUnclaimedUploads(),
    });
  });
}
