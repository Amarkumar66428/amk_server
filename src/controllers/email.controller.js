const path = require("path");
const { z } = require("zod");
const {
  ROLE_ENUM_MAP,
  listEmailTemplates,
  buildEmailContent,
  sendEmail: sendEmailService,
} = require("../services/emailService");
const {
  scheduleEmail: scheduleEmailService,
  listScheduledEmails: listScheduledEmailsService,
  getScheduledEmailById,
  cancelScheduledEmail: cancelScheduledEmailService,
} = require("../services/emailSchedulerService");
const { successResponse, errorResponse } = require("../utils/response");
const logger = require("../../config/logger");

const sendEmailSchema = z.object({
  to: z.string().trim().email("Valid recipient email (to) is required"),
  subject: z.string().max(300, "Subject must be at most 300 characters").optional(),
  body: z.string().max(20000, "Body must be at most 20000 characters").optional(),
  role: z.union([z.string(), z.number()]).optional(),
  template: z.union([z.literal(1), z.literal(2), z.literal("1"), z.literal("2")]).optional(),
  attachment: z
    .union([
      z.string(),
      z.object({
        filename: z.string().optional(),
        content: z.string().min(1, "Attachment base64 content is required"),
        contentType: z.string().optional(),
      }),
    ])
    .optional(),
});

const scheduleEmailSchema = sendEmailSchema.extend({
  scheduledAt: z.union([z.string(), z.number()]).optional(),
  scheduleTime: z.union([z.string(), z.number()]).optional(),
  sendAt: z.union([z.string(), z.number()]).optional(),
  delaySeconds: z.coerce.number().positive().optional(),
  delayMinutes: z.coerce.number().positive().optional(),
});

function handleEmailError(res, error, fallbackMessage, logContext) {
  if (error?.name === "ZodError") {
    return res.status(400).json({
      success: false,
      message: "Validation failed",
      issues: error.issues,
    });
  }

  const isClientError =
    error.message?.includes("Invalid") ||
    error.message?.includes("required") ||
    error.message?.includes("Only PDF") ||
    error.message?.includes("future") ||
    error.message?.includes("Delay");

  const statusCode = error.statusCode || (isClientError ? 400 : 500);

  if (logContext) {
    logger.error(logContext, {
      message: error.message,
      stack: error.stack,
    });
  }

  return errorResponse(res, error.message || fallbackMessage, statusCode);
}

function sanitizePdfFilename(filename) {
  let clean = String(filename || "attachment.pdf")
    .replace(/[\r\n"]/g, "")
    .replace(/[<>:"/\\|?*]/g, "_")
    .trim();

  if (!clean.toLowerCase().endsWith(".pdf")) {
    clean += ".pdf";
  }

  return clean;
}

function extractPdfAttachment(req) {
  const uploadedFile =
    req.file ||
    (Array.isArray(req.files) && req.files.length > 0 ? req.files[0] : null);

  if (uploadedFile) {
    const ext = path.extname(uploadedFile.originalname || "").toLowerCase();
    const isPdfMime = uploadedFile.mimetype === "application/pdf";
    const isOctetPdf =
      uploadedFile.mimetype === "application/octet-stream" && ext === ".pdf";

    if (!isPdfMime && !isOctetPdf) {
      const error = new Error("Only PDF attachments are allowed");
      error.statusCode = 400;
      throw error;
    }

    if (!uploadedFile.buffer || uploadedFile.buffer.length === 0) {
      const error = new Error("Uploaded PDF file is empty");
      error.statusCode = 400;
      throw error;
    }

    return {
      filename: sanitizePdfFilename(uploadedFile.originalname),
      content: uploadedFile.buffer,
    };
  }

  const bodyAttachment = req.body?.attachment;
  if (!bodyAttachment) {
    return null;
  }

  if (typeof bodyAttachment === "string") {
    const base64Match = bodyAttachment.match(/^data:([^;]+);base64,(.+)$/);
    if (base64Match) {
      if (base64Match[1] !== "application/pdf") {
        const error = new Error("Only PDF attachments are allowed");
        error.statusCode = 400;
        throw error;
      }
      return {
        filename: "attachment.pdf",
        content: Buffer.from(base64Match[2], "base64"),
      };
    }

    return {
      filename: "attachment.pdf",
      content: Buffer.from(bodyAttachment, "base64"),
    };
  }

  if (typeof bodyAttachment === "object") {
    if (
      bodyAttachment.contentType &&
      bodyAttachment.contentType !== "application/pdf"
    ) {
      const error = new Error("Only PDF attachments are allowed");
      error.statusCode = 400;
      throw error;
    }

    const base64Content = String(bodyAttachment.content).replace(
      /^data:application\/pdf;base64,/,
      ""
    );

    return {
      filename: sanitizePdfFilename(bodyAttachment.filename || "attachment.pdf"),
      content: Buffer.from(base64Content, "base64"),
    };
  }

  return null;
}

async function getEmailOptions(req, res) {
  return successResponse(
    res,
    {
      roles: ROLE_ENUM_MAP,
      templates: listEmailTemplates(),
    },
    "Email templates and role enums fetched successfully",
    200
  );
}

async function previewEmail(req, res) {
  try {
    const parsed = sendEmailSchema.parse(req.body);
    const preview = buildEmailContent(parsed);

    return successResponse(
      res,
      preview,
      "Email preview generated successfully",
      200
    );
  } catch (error) {
    if (error?.name === "ZodError") {
      return res.status(400).json({
        success: false,
        message: "Validation failed",
        issues: error.issues,
      });
    }

    return errorResponse(res, error.message || "Unable to preview email", 400);
  }
}

async function sendEmail(req, res) {
  try {
    const parsed = sendEmailSchema.parse(req.body);
    const attachment = extractPdfAttachment(req);

    const result = await sendEmailService({
      to: parsed.to,
      subject: parsed.subject,
      body: parsed.body,
      role: parsed.role,
      template: parsed.template,
      attachment,
    });

    logger.info("Email sent successfully", {
      to: result.to,
      subject: result.subject,
      role: result.role,
      template: result.template,
      messageId: result.messageId,
    });

    return successResponse(
      res,
      result,
      "Email sent successfully",
      200
    );
  } catch (error) {
    return handleEmailError(
      res,
      error,
      "Unable to send email",
      "Failed to send email"
    );
  }
}

async function scheduleEmail(req, res) {
  try {
    const parsed = scheduleEmailSchema.parse(req.body);
    const attachment = extractPdfAttachment(req);
    const scheduledTimeInput =
      parsed.scheduledAt ?? parsed.scheduleTime ?? parsed.sendAt;

    const result = await scheduleEmailService({
      to: parsed.to,
      subject: parsed.subject,
      body: parsed.body,
      role: parsed.role,
      template: parsed.template,
      attachment,
      scheduledAt: scheduledTimeInput,
      delaySeconds: parsed.delaySeconds,
      delayMinutes: parsed.delayMinutes,
    });

    logger.info("Email scheduled successfully", {
      id: result.id,
      to: result.to,
      scheduledAt: result.scheduledAt,
      role: result.role,
      template: result.template,
    });

    return successResponse(
      res,
      result,
      "Email scheduled successfully",
      201
    );
  } catch (error) {
    return handleEmailError(
      res,
      error,
      "Unable to schedule email",
      "Failed to schedule email"
    );
  }
}

async function listScheduledEmails(req, res) {
  try {
    const allowedStatuses = new Set([
      "pending",
      "processing",
      "sent",
      "failed",
      "cancelled",
    ]);
    const status = req.query.status ? String(req.query.status).trim() : undefined;

    if (status && !allowedStatuses.has(status)) {
      return errorResponse(
        res,
        "Invalid status filter. Allowed values: pending, processing, sent, failed, cancelled",
        400
      );
    }

    const emails = await listScheduledEmailsService({ status });
    return successResponse(
      res,
      emails,
      "Scheduled emails fetched successfully",
      200
    );
  } catch (error) {
    return handleEmailError(
      res,
      error,
      "Unable to fetch scheduled emails",
      "Failed to list scheduled emails"
    );
  }
}

async function getScheduledEmail(req, res) {
  try {
    const record = await getScheduledEmailById(req.params.id);
    if (!record) {
      return errorResponse(res, "Scheduled email not found", 404);
    }

    return successResponse(
      res,
      record,
      "Scheduled email fetched successfully",
      200
    );
  } catch (error) {
    return handleEmailError(
      res,
      error,
      "Unable to fetch scheduled email",
      "Failed to get scheduled email"
    );
  }
}

async function cancelScheduledEmail(req, res) {
  try {
    const outcome = await cancelScheduledEmailService(req.params.id);
    if (!outcome.found) {
      return errorResponse(res, "Scheduled email not found", 404);
    }

    if (!outcome.cancelled) {
      return errorResponse(
        res,
        `Cannot cancel scheduled email with status '${outcome.record.status}'`,
        400
      );
    }

    return successResponse(
      res,
      outcome.record,
      "Scheduled email cancelled successfully",
      200
    );
  } catch (error) {
    return handleEmailError(
      res,
      error,
      "Unable to cancel scheduled email",
      "Failed to cancel scheduled email"
    );
  }
}

module.exports = {
  getEmailOptions,
  previewEmail,
  sendEmail,
  scheduleEmail,
  listScheduledEmails,
  getScheduledEmail,
  cancelScheduledEmail,
};
