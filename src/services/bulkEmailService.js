const crypto = require("crypto");
const mongoose = require("mongoose");
const BulkEmailBatch = require("../models/BulkEmailBatch");
const ScheduledEmail = require("../models/ScheduledEmail");
const {
  buildEmailContent,
  parseBulkRecipients,
  createTransporter,
  deliverEmail,
} = require("./emailService");
const { parseScheduledTime } = require("./emailSchedulerService");
const logger = require("../../config/logger");

const MAX_TIMEOUT_MS = 2147483647;
const DEFAULT_CONCURRENCY = Number(process.env.BULK_EMAIL_CONCURRENCY || 3);
const MAX_CONCURRENCY = 10;
const DEFAULT_MAX_RETRIES = Number(process.env.BULK_EMAIL_MAX_RETRIES || 2);
const DEFAULT_RETRY_DELAY_MS = Number(process.env.BULK_EMAIL_RETRY_DELAY_MS || 500);

const batchTimers = new Map();
const inFlightBatches = new Set();
const memoryBatches = new Map();
const memoryBatchJobs = new Map(); // batchId -> Array<job>

function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

function clampConcurrency(value) {
  if (value === undefined || value === null || value === "") {
    return Math.min(MAX_CONCURRENCY, Math.max(1, DEFAULT_CONCURRENCY));
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 1) {
    throw Object.assign(new Error("Concurrency must be at least 1"), { statusCode: 400 });
  }
  return Math.min(MAX_CONCURRENCY, Math.floor(num));
}

function isTransientSmtpError(error) {
  const transientCodes = new Set([
    "ETIMEDOUT",
    "ECONNRESET",
    "ECONNREFUSED",
    "ESOCKET",
    "EAI_AGAIN",
    "ENOTFOUND",
  ]);

  if (error?.code && transientCodes.has(error.code)) {
    return true;
  }

  const responseCode = Number(error?.responseCode);
  return responseCode >= 400 && responseCode < 500;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function deliverWithRetry({ to, subject, body, attachment, transporter, maxRetries = DEFAULT_MAX_RETRIES }) {
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      const delivery = await deliverEmail({
        to,
        subject,
        body,
        attachment,
        transporter,
      });
      return { delivery, attempts: attempt };
    } catch (error) {
      if (attempt <= maxRetries && isTransientSmtpError(error)) {
        await sleep(DEFAULT_RETRY_DELAY_MS * attempt);
        continue;
      }
      error.attempts = attempt;
      throw error;
    }
  }
}

function formatBatchSummary(batch) {
  return {
    batchId: String(batch._id || batch.id),
    mode: batch.mode,
    role: batch.role,
    template: batch.template,
    customGreet: batch.customGreet || null,
    attachmentFilename: batch.attachment?.filename || null,
    scheduledAt: batch.scheduledAt,
    status: batch.status,
    totalRecipients: batch.totalRecipients,
    sentCount: batch.sentCount,
    failedCount: batch.failedCount,
    cancelledCount: batch.cancelledCount,
    pendingCount: Math.max(
      0,
      batch.totalRecipients - batch.sentCount - batch.failedCount - batch.cancelledCount
    ),
    startedAt: batch.startedAt || null,
    completedAt: batch.completedAt || null,
    createdAt: batch.createdAt || null,
  };
}

function formatBatchJob(job) {
  return {
    id: String(job._id || job.id),
    to: job.to,
    subject: job.subject,
    greeting: job.greeting,
    status: job.status,
    attempts: job.attempts || 0,
    messageId: job.messageId || null,
    sentAt: job.sentAt || null,
    error: job.error || null,
  };
}

function clearBatchTimer(batchId) {
  const key = String(batchId);
  const existing = batchTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    batchTimers.delete(key);
  }
}

function armBatchTimer(batchId, scheduledAt, options = {}) {
  const key = String(batchId);
  clearBatchTimer(key);

  const delayMs = new Date(scheduledAt).getTime() - Date.now();
  if (delayMs > MAX_TIMEOUT_MS) {
    return;
  }

  const timer = setTimeout(() => {
    batchTimers.delete(key);
    processBulkBatch(key, options).catch((err) => {
      logger.error("Bulk batch timer dispatch failed", {
        batchId: key,
        message: err.message,
      });
    });
  }, Math.max(0, delayMs));

  if (typeof timer.unref === "function") {
    timer.unref();
  }

  batchTimers.set(key, timer);
}

function resolveBatchStatus({ totalRecipients, sentCount, failedCount, cancelledCount }) {
  const finished = sentCount + failedCount + cancelledCount;
  if (finished < totalRecipients) {
    return "processing";
  }
  if (cancelledCount === totalRecipients) {
    return "cancelled";
  }
  if (failedCount === 0 && sentCount > 0) {
    return "completed";
  }
  if (sentCount === 0 && failedCount > 0) {
    return "failed";
  }
  if (sentCount > 0 && (failedCount > 0 || cancelledCount > 0)) {
    return "partial_failure";
  }
  return "completed";
}

async function syncDbBatchStats(batchId) {
  const batch = await BulkEmailBatch.findById(batchId).select("-attachment.content");
  if (!batch) {
    return null;
  }

  const counts = await ScheduledEmail.aggregate([
    { $match: { batchId: batch._id } },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);

  const countMap = new Map(counts.map((item) => [item._id, item.count]));
  const sentCount = countMap.get("sent") || 0;
  const failedCount = countMap.get("failed") || 0;
  const cancelledCount = countMap.get("cancelled") || 0;
  const pendingOrProcessing = (countMap.get("pending") || 0) + (countMap.get("processing") || 0);

  batch.sentCount = sentCount;
  batch.failedCount = failedCount;
  batch.cancelledCount = cancelledCount;

  if (pendingOrProcessing === 0) {
    batch.status = resolveBatchStatus({
      totalRecipients: batch.totalRecipients,
      sentCount,
      failedCount,
      cancelledCount,
    });
    batch.completedAt = new Date();
  } else if (batch.status !== "cancelled") {
    batch.status = "processing";
  }

  await batch.save();
  return batch;
}

async function processBulkBatch(batchId, { concurrency } = {}) {
  const key = String(batchId);
  if (inFlightBatches.has(key)) {
    return null;
  }

  clearBatchTimer(key);
  inFlightBatches.add(key);

  let transporter = null;

  try {
    const workerCount = clampConcurrency(concurrency);

    if (isDbConnected()) {
      const batch = await BulkEmailBatch.findById(key);
      if (!batch || batch.status === "cancelled") {
        return null;
      }

      const now = new Date();
      const pendingIds = await ScheduledEmail.find({
        batchId: batch._id,
        status: "pending",
        scheduledAt: { $lte: now },
      })
        .select("_id")
        .lean();

      if (pendingIds.length === 0) {
        return await syncDbBatchStats(batch._id);
      }

      batch.status = "processing";
      batch.startedAt = batch.startedAt || new Date();
      await batch.save();

      transporter = createTransporter({
        pool: true,
        maxConnections: workerCount,
      });

      const batchAttachment = batch.attachment?.content
        ? {
            filename: batch.attachment.filename,
            content: batch.attachment.content,
          }
        : null;

      let cursor = 0;
      const runWorker = async () => {
        while (cursor < pendingIds.length) {
          const jobId = pendingIds[cursor]._id;
          cursor += 1;

          const job = await ScheduledEmail.findOneAndUpdate(
            { _id: jobId, status: "pending" },
            { $set: { status: "processing" } },
            { new: true }
          );

          if (!job) {
            continue;
          }

          try {
            const { delivery, attempts } = await deliverWithRetry({
              to: job.to,
              subject: job.subject,
              body: job.body,
              attachment: batchAttachment,
              transporter,
            });

            job.status = "sent";
            job.attempts = attempts;
            job.messageId = delivery.messageId;
            job.sentAt = new Date();
            job.error = null;
            await job.save();
          } catch (error) {
            job.status = "failed";
            job.attempts = error.attempts || 1;
            job.error = error.message;
            await job.save();

            logger.error("Bulk email item failed", {
              batchId: key,
              jobId: String(job._id),
              to: job.to,
              message: error.message,
            });
          }
        }
      };

      const workers = Array.from(
        { length: Math.min(workerCount, pendingIds.length) },
        () => runWorker()
      );
      await Promise.all(workers);

      const updatedBatch = await syncDbBatchStats(batch._id);
      logger.info("Bulk email batch processed", {
        batchId: key,
        status: updatedBatch?.status,
        sentCount: updatedBatch?.sentCount,
        failedCount: updatedBatch?.failedCount,
      });
      return updatedBatch ? formatBatchSummary(updatedBatch) : null;
    }

    // In-memory fallback
    const batch = memoryBatches.get(key);
    const jobs = memoryBatchJobs.get(key) || [];
    if (!batch || batch.status === "cancelled") {
      return null;
    }

    const nowMs = Date.now();
    const dueJobs = jobs.filter(
      (job) => job.status === "pending" && new Date(job.scheduledAt).getTime() <= nowMs
    );

    if (dueJobs.length === 0) {
      return formatBatchSummary(batch);
    }

    batch.status = "processing";
    batch.startedAt = batch.startedAt || new Date();

    transporter = createTransporter({
      pool: true,
      maxConnections: workerCount,
    });

    const batchAttachment = batch.attachment || null;
    let cursor = 0;

    const runMemoryWorker = async () => {
      while (cursor < dueJobs.length) {
        const job = dueJobs[cursor];
        cursor += 1;

        if (job.status !== "pending") {
          continue;
        }
        job.status = "processing";

        try {
          const { delivery, attempts } = await deliverWithRetry({
            to: job.to,
            subject: job.subject,
            body: job.body,
            attachment: batchAttachment,
            transporter,
          });

          job.status = "sent";
          job.attempts = attempts;
          job.messageId = delivery.messageId;
          job.sentAt = new Date();
          job.error = null;
        } catch (error) {
          job.status = "failed";
          job.attempts = error.attempts || 1;
          job.error = error.message;

          logger.error("Bulk email item failed", {
            batchId: key,
            jobId: job.id,
            to: job.to,
            message: error.message,
          });
        }
      }
    };

    const workers = Array.from(
      { length: Math.min(workerCount, dueJobs.length) },
      () => runMemoryWorker()
    );
    await Promise.all(workers);

    batch.sentCount = jobs.filter((j) => j.status === "sent").length;
    batch.failedCount = jobs.filter((j) => j.status === "failed").length;
    batch.cancelledCount = jobs.filter((j) => j.status === "cancelled").length;
    batch.status = resolveBatchStatus(batch);
    if (batch.status !== "processing") {
      batch.completedAt = new Date();
    }

    logger.info("Bulk email batch processed", {
      batchId: key,
      status: batch.status,
      sentCount: batch.sentCount,
      failedCount: batch.failedCount,
    });

    return formatBatchSummary(batch);
  } finally {
    inFlightBatches.delete(key);
    if (transporter && typeof transporter.close === "function") {
      try {
        transporter.close();
      } catch {
        // Ignore close errors on stubbed transports
      }
    }
  }
}

async function enqueueBulkEmails({
  recipients,
  subject,
  body,
  role,
  template,
  customGreet,
  attachment,
  mode = "send",
  scheduledAt,
  delaySeconds,
  delayMinutes,
  concurrency,
}) {
  const uniqueEmails = parseBulkRecipients(recipients);
  const workerCount = clampConcurrency(concurrency);

  const targetDate =
    mode === "schedule"
      ? parseScheduledTime({ scheduledAt, delaySeconds, delayMinutes })
      : new Date();

  const preparedItems = uniqueEmails.map((email) =>
    buildEmailContent({
      to: email,
      subject,
      body,
      role,
      template,
      customGreet,
    })
  );

  const firstItem = preparedItems[0];
  const initialStatus = mode === "schedule" ? "scheduled" : "queued";

  if (isDbConnected()) {
    const batch = await BulkEmailBatch.create({
      mode,
      role: firstItem.role,
      template: firstItem.template,
      customGreet: customGreet ? String(customGreet).trim() : null,
      attachment: attachment
        ? {
            filename: attachment.filename || "attachment.pdf",
            content: attachment.content,
            contentType: "application/pdf",
          }
        : undefined,
      scheduledAt: targetDate,
      status: initialStatus,
      totalRecipients: preparedItems.length,
    });

    const jobDocs = await ScheduledEmail.insertMany(
      preparedItems.map((item) => ({
        batchId: batch._id,
        to: item.to,
        subject: item.subject,
        body: item.body,
        role: item.role,
        template: item.template,
        greeting: item.greeting,
        scheduledAt: targetDate,
        status: "pending",
      }))
    );

    if (mode === "send") {
      setImmediate(() => {
        processBulkBatch(batch._id, { concurrency: workerCount }).catch((err) => {
          logger.error("Async bulk send failed", {
            batchId: String(batch._id),
            message: err.message,
          });
        });
      });
    } else {
      armBatchTimer(batch._id, targetDate, { concurrency: workerCount });
    }

    return {
      ...formatBatchSummary(batch),
      recipients: jobDocs.map(formatBatchJob),
    };
  }

  // In-memory fallback
  const batchId = crypto.randomUUID();
  const batchRecord = {
    id: batchId,
    mode,
    role: firstItem.role,
    template: firstItem.template,
    customGreet: customGreet ? String(customGreet).trim() : null,
    attachment: attachment
      ? {
          filename: attachment.filename || "attachment.pdf",
          content: attachment.content,
          contentType: "application/pdf",
        }
      : null,
    scheduledAt: targetDate,
    status: initialStatus,
    totalRecipients: preparedItems.length,
    sentCount: 0,
    failedCount: 0,
    cancelledCount: 0,
    startedAt: null,
    completedAt: null,
    createdAt: new Date(),
  };

  const jobRecords = preparedItems.map((item) => ({
    id: crypto.randomUUID(),
    batchId,
    to: item.to,
    subject: item.subject,
    body: item.body,
    role: item.role,
    template: item.template,
    greeting: item.greeting,
    scheduledAt: targetDate,
    status: "pending",
    attempts: 0,
    messageId: null,
    sentAt: null,
    error: null,
  }));

  memoryBatches.set(batchId, batchRecord);
  memoryBatchJobs.set(batchId, jobRecords);

  if (mode === "send") {
    setImmediate(() => {
      processBulkBatch(batchId, { concurrency: workerCount }).catch((err) => {
        logger.error("Async bulk send failed", {
          batchId,
          message: err.message,
        });
      });
    });
  } else {
    armBatchTimer(batchId, targetDate, { concurrency: workerCount });
  }

  return {
    ...formatBatchSummary(batchRecord),
    recipients: jobRecords.map(formatBatchJob),
  };
}

async function listBulkBatches({ status } = {}) {
  if (isDbConnected()) {
    const query = status ? { status } : {};
    const batches = await BulkEmailBatch.find(query)
      .select("-attachment.content")
      .sort({ createdAt: -1 });
    return batches.map(formatBatchSummary);
  }

  const all = Array.from(memoryBatches.values());
  const filtered = status ? all.filter((item) => item.status === status) : all;
  return filtered
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .map(formatBatchSummary);
}

async function getBulkBatchById(batchId) {
  const key = String(batchId);

  if (isDbConnected()) {
    if (!mongoose.Types.ObjectId.isValid(key)) {
      return null;
    }
    const batch = await BulkEmailBatch.findById(key).select("-attachment.content");
    if (!batch) {
      return null;
    }
    const jobs = await ScheduledEmail.find({ batchId: batch._id })
      .select("-attachment.content")
      .sort({ createdAt: 1 });

    return {
      ...formatBatchSummary(batch),
      recipients: jobs.map(formatBatchJob),
    };
  }

  const batch = memoryBatches.get(key);
  if (!batch) {
    return null;
  }
  const jobs = memoryBatchJobs.get(key) || [];
  return {
    ...formatBatchSummary(batch),
    recipients: jobs.map(formatBatchJob),
  };
}

async function cancelBulkBatch(batchId) {
  const key = String(batchId);

  if (isDbConnected()) {
    if (!mongoose.Types.ObjectId.isValid(key)) {
      return { found: false };
    }
    const batch = await BulkEmailBatch.findById(key).select("-attachment.content");
    if (!batch) {
      return { found: false };
    }

    if (["completed", "failed", "cancelled", "partial_failure"].includes(batch.status)) {
      return {
        found: true,
        cancelled: false,
        record: formatBatchSummary(batch),
      };
    }

    clearBatchTimer(key);
    await ScheduledEmail.updateMany(
      { batchId: batch._id, status: "pending" },
      { $set: { status: "cancelled" } }
    );

    const updated = await syncDbBatchStats(batch._id);
    return {
      found: true,
      cancelled: true,
      record: formatBatchSummary(updated),
    };
  }

  const batch = memoryBatches.get(key);
  if (!batch) {
    return { found: false };
  }

  if (["completed", "failed", "cancelled", "partial_failure"].includes(batch.status)) {
    return {
      found: true,
      cancelled: false,
      record: formatBatchSummary(batch),
    };
  }

  clearBatchTimer(key);
  const jobs = memoryBatchJobs.get(key) || [];
  for (const job of jobs) {
    if (job.status === "pending") {
      job.status = "cancelled";
    }
  }

  batch.sentCount = jobs.filter((j) => j.status === "sent").length;
  batch.failedCount = jobs.filter((j) => j.status === "failed").length;
  batch.cancelledCount = jobs.filter((j) => j.status === "cancelled").length;
  batch.status = resolveBatchStatus(batch);
  batch.completedAt = new Date();

  return {
    found: true,
    cancelled: true,
    record: formatBatchSummary(batch),
  };
}

function stopBulkTimers() {
  for (const timer of batchTimers.values()) {
    clearTimeout(timer);
  }
  batchTimers.clear();
}

module.exports = {
  enqueueBulkEmails,
  processBulkBatch,
  listBulkBatches,
  getBulkBatchById,
  cancelBulkBatch,
  armBatchTimer,
  stopBulkTimers,
};
