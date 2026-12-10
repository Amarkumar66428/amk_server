const crypto = require("crypto");
const mongoose = require("mongoose");
const ScheduledEmail = require("../models/ScheduledEmail");
const { buildEmailContent, deliverEmail } = require("./emailService");
const logger = require("../../config/logger");

const MAX_TIMEOUT_MS = 2147483647; // ~24.8 days (Node.js 32-bit timer limit)
const POLL_INTERVAL_MS = 10000;

const activeTimers = new Map();
const memoryStore = new Map();
let pollIntervalId = null;

function isDbConnected() {
  return mongoose.connection.readyState === 1;
}

/**
 * Parses scheduled time from ISO datetime, Unix timestamp, HH:mm(:ss), or delaySeconds/delayMinutes.
 */
function parseScheduledTime({ scheduledAt, delaySeconds, delayMinutes }) {
  const nowMs = Date.now();

  if (scheduledAt !== undefined && scheduledAt !== null && String(scheduledAt).trim() !== "") {
    const raw = String(scheduledAt).trim();

    // Time-of-day format: HH:mm or HH:mm:ss (schedules today or tomorrow if already passed)
    const timeOnlyMatch = raw.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
    if (timeOnlyMatch) {
      const hours = Number(timeOnlyMatch[1]);
      const minutes = Number(timeOnlyMatch[2]);
      const seconds = Number(timeOnlyMatch[3] || 0);

      if (hours > 23 || minutes > 59 || seconds > 59) {
        throw new Error("Invalid time format. Expected HH:mm or HH:mm:ss in 24-hour format");
      }

      const target = new Date();
      target.setHours(hours, minutes, seconds, 0);
      if (target.getTime() <= nowMs) {
        target.setDate(target.getDate() + 1);
      }
      return target;
    }

    // Numeric timestamp (seconds if < 1e12, otherwise milliseconds)
    if (/^\d+$/.test(raw)) {
      const numericValue = Number(raw);
      const ms = numericValue < 1e12 ? numericValue * 1000 : numericValue;
      const target = new Date(ms);
      if (Number.isNaN(target.getTime())) {
        throw new Error("Invalid scheduled timestamp");
      }
      if (target.getTime() <= nowMs) {
        throw new Error("Scheduled time must be in the future");
      }
      return target;
    }

    // ISO 8601 or standard date-time string
    const target = new Date(raw);
    if (Number.isNaN(target.getTime())) {
      throw new Error(
        "Invalid scheduledAt value. Provide an ISO datetime (e.g. 2026-11-30T15:30:00+05:30), Unix timestamp, or HH:mm"
      );
    }
    if (target.getTime() <= nowMs) {
      throw new Error("Scheduled time must be in the future");
    }
    return target;
  }

  const hasDelaySeconds =
    delaySeconds !== undefined && delaySeconds !== null && String(delaySeconds).trim() !== "";
  const hasDelayMinutes =
    delayMinutes !== undefined && delayMinutes !== null && String(delayMinutes).trim() !== "";

  if (hasDelaySeconds || hasDelayMinutes) {
    const sec = hasDelaySeconds ? Number(delaySeconds) : 0;
    const min = hasDelayMinutes ? Number(delayMinutes) : 0;
    const totalMs = (sec + min * 60) * 1000;

    if (!Number.isFinite(totalMs) || totalMs <= 0) {
      throw new Error("Delay must be a positive number");
    }
    return new Date(nowMs + totalMs);
  }

  throw new Error(
    "Scheduled time is required (provide scheduledAt, scheduleTime, sendAt, delayMinutes, or delaySeconds)"
  );
}

function formatScheduledRecord(doc) {
  return {
    id: String(doc._id || doc.id),
    to: doc.to,
    subject: doc.subject,
    body: doc.body,
    role: doc.role,
    template: doc.template,
    greeting: doc.greeting,
    attachmentFilename: doc.attachment?.filename || null,
    scheduledAt: doc.scheduledAt,
    status: doc.status,
    messageId: doc.messageId || null,
    sentAt: doc.sentAt || null,
    error: doc.error || null,
    createdAt: doc.createdAt || null,
  };
}

function clearTimerFor(id) {
  const key = String(id);
  const existing = activeTimers.get(key);
  if (existing) {
    clearTimeout(existing);
    activeTimers.delete(key);
  }
}

function armTimer(id, scheduledAt) {
  const key = String(id);
  clearTimerFor(key);

  const delayMs = new Date(scheduledAt).getTime() - Date.now();
  if (delayMs > MAX_TIMEOUT_MS) {
    // Periodic poller will pick it up once within the 32-bit timer window
    return;
  }

  const timer = setTimeout(() => {
    activeTimers.delete(key);
    dispatchScheduledEmail(key).catch((err) => {
      logger.error("Scheduled email dispatch error", {
        id: key,
        message: err.message,
      });
    });
  }, Math.max(0, delayMs));

  if (typeof timer.unref === "function") {
    timer.unref();
  }

  activeTimers.set(key, timer);
}

async function dispatchScheduledEmail(id) {
  const key = String(id);
  clearTimerFor(key);

  if (isDbConnected()) {
    const job = await ScheduledEmail.findOneAndUpdate(
      { _id: key, status: "pending" },
      { $set: { status: "processing" } },
      { new: true }
    );

    if (!job) {
      return null;
    }

    try {
      const delivery = await deliverEmail({
        to: job.to,
        subject: job.subject,
        body: job.body,
        attachment: job.attachment?.content
          ? {
              filename: job.attachment.filename,
              content: job.attachment.content,
            }
          : null,
      });

      job.status = "sent";
      job.messageId = delivery.messageId;
      job.sentAt = new Date();
      job.error = null;
      await job.save();

      logger.info("Scheduled email sent", {
        id: key,
        to: job.to,
        messageId: delivery.messageId,
      });

      return formatScheduledRecord(job);
    } catch (error) {
      job.status = "failed";
      job.error = error.message;
      await job.save();

      logger.error("Scheduled email failed", {
        id: key,
        to: job.to,
        message: error.message,
      });

      return formatScheduledRecord(job);
    }
  }

  const memJob = memoryStore.get(key);
  if (!memJob || memJob.status !== "pending") {
    return null;
  }

  memJob.status = "processing";
  try {
    const delivery = await deliverEmail({
      to: memJob.to,
      subject: memJob.subject,
      body: memJob.body,
      attachment: memJob.attachment || null,
    });

    memJob.status = "sent";
    memJob.messageId = delivery.messageId;
    memJob.sentAt = new Date();
    memJob.error = null;

    logger.info("Scheduled email sent", {
      id: key,
      to: memJob.to,
      messageId: delivery.messageId,
    });

    return formatScheduledRecord(memJob);
  } catch (error) {
    memJob.status = "failed";
    memJob.error = error.message;

    logger.error("Scheduled email failed", {
      id: key,
      to: memJob.to,
      message: error.message,
    });

    return formatScheduledRecord(memJob);
  }
}

async function scheduleEmail({
  to,
  subject,
  body,
  role,
  template,
  customGreet,
  attachment,
  scheduledAt,
  delaySeconds,
  delayMinutes,
}) {
  const targetDate = parseScheduledTime({
    scheduledAt,
    delaySeconds,
    delayMinutes,
  });
  const content = buildEmailContent({
    to,
    subject,
    body,
    role,
    template,
    customGreet,
  });

  if (isDbConnected()) {
    const doc = await ScheduledEmail.create({
      to: content.to,
      subject: content.subject,
      body: content.body,
      role: content.role,
      template: content.template,
      greeting: content.greeting,
      attachment: attachment
        ? {
            filename: attachment.filename || "attachment.pdf",
            content: attachment.content,
            contentType: "application/pdf",
          }
        : undefined,
      scheduledAt: targetDate,
      status: "pending",
    });

    armTimer(doc._id, doc.scheduledAt);
    return formatScheduledRecord(doc);
  }

  const id = crypto.randomUUID();
  const record = {
    id,
    to: content.to,
    subject: content.subject,
    body: content.body,
    role: content.role,
    template: content.template,
    greeting: content.greeting,
    attachment: attachment
      ? {
          filename: attachment.filename || "attachment.pdf",
          content: attachment.content,
          contentType: "application/pdf",
        }
      : null,
    scheduledAt: targetDate,
    status: "pending",
    messageId: null,
    sentAt: null,
    error: null,
    createdAt: new Date(),
  };

  memoryStore.set(id, record);
  armTimer(id, record.scheduledAt);
  return formatScheduledRecord(record);
}

async function listScheduledEmails({ status } = {}) {
  if (isDbConnected()) {
    const query = status ? { status } : {};
    const docs = await ScheduledEmail.find(query)
      .select("-attachment.content")
      .sort({ scheduledAt: 1 });
    return docs.map(formatScheduledRecord);
  }

  const all = Array.from(memoryStore.values());
  const filtered = status ? all.filter((item) => item.status === status) : all;
  return filtered
    .sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt))
    .map(formatScheduledRecord);
}

async function getScheduledEmailById(id) {
  if (isDbConnected()) {
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return null;
    }
    const doc = await ScheduledEmail.findById(id).select("-attachment.content");
    return doc ? formatScheduledRecord(doc) : null;
  }

  const record = memoryStore.get(String(id));
  return record ? formatScheduledRecord(record) : null;
}

async function cancelScheduledEmail(id) {
  const key = String(id);

  if (isDbConnected()) {
    if (!mongoose.Types.ObjectId.isValid(key)) {
      return { found: false };
    }

    const doc = await ScheduledEmail.findById(key).select("-attachment.content");
    if (!doc) {
      return { found: false };
    }

    if (doc.status !== "pending") {
      return {
        found: true,
        cancelled: false,
        record: formatScheduledRecord(doc),
      };
    }

    clearTimerFor(key);
    doc.status = "cancelled";
    await doc.save();

    return {
      found: true,
      cancelled: true,
      record: formatScheduledRecord(doc),
    };
  }

  const record = memoryStore.get(key);
  if (!record) {
    return { found: false };
  }

  if (record.status !== "pending") {
    return {
      found: true,
      cancelled: false,
      record: formatScheduledRecord(record),
    };
  }

  clearTimerFor(key);
  record.status = "cancelled";
  return {
    found: true,
    cancelled: true,
    record: formatScheduledRecord(record),
  };
}

async function processDueEmails() {
  if (!isDbConnected()) {
    return;
  }

  const {
    processBulkBatch,
    armBatchTimer,
  } = require("./bulkEmailService");

  const now = new Date();
  const dueJobs = await ScheduledEmail.find({
    status: "pending",
    scheduledAt: { $lte: now },
  })
    .select("_id batchId")
    .lean();

  const dueBatchIds = new Set();
  for (const job of dueJobs) {
    if (job.batchId) {
      dueBatchIds.add(String(job.batchId));
    } else {
      await dispatchScheduledEmail(job._id);
    }
  }

  for (const batchId of dueBatchIds) {
    processBulkBatch(batchId).catch((err) => {
      logger.error("Scheduled bulk batch dispatch failed", {
        batchId,
        message: err.message,
      });
    });
  }

  const upcomingJobs = await ScheduledEmail.find({
    status: "pending",
    scheduledAt: {
      $gt: now,
      $lte: new Date(now.getTime() + MAX_TIMEOUT_MS),
    },
  })
    .select("_id batchId scheduledAt")
    .lean();

  const armedUpcomingBatches = new Set();
  for (const job of upcomingJobs) {
    if (job.batchId) {
      const batchKey = String(job.batchId);
      if (!armedUpcomingBatches.has(batchKey)) {
        armedUpcomingBatches.add(batchKey);
        armBatchTimer(batchKey, job.scheduledAt);
      }
      continue;
    }

    const key = String(job._id);
    if (!activeTimers.has(key)) {
      armTimer(key, job.scheduledAt);
    }
  }
}

function startEmailScheduler() {
  if (pollIntervalId) {
    return;
  }

  processDueEmails().catch((err) => {
    logger.error("Initial scheduled email sync failed", { message: err.message });
  });

  pollIntervalId = setInterval(() => {
    processDueEmails().catch((err) => {
      logger.error("Scheduled email poll failed", { message: err.message });
    });
  }, POLL_INTERVAL_MS);

  if (typeof pollIntervalId.unref === "function") {
    pollIntervalId.unref();
  }

  logger.info("Email scheduler started");
}

function stopEmailScheduler() {
  if (pollIntervalId) {
    clearInterval(pollIntervalId);
    pollIntervalId = null;
  }
  for (const timer of activeTimers.values()) {
    clearTimeout(timer);
  }
  activeTimers.clear();

  const { stopBulkTimers } = require("./bulkEmailService");
  stopBulkTimers();
}

module.exports = {
  parseScheduledTime,
  scheduleEmail,
  listScheduledEmails,
  getScheduledEmailById,
  cancelScheduledEmail,
  dispatchScheduledEmail,
  processDueEmails,
  startEmailScheduler,
  stopEmailScheduler,
};
