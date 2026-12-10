const express = require("express");
const path = require("path");
const multer = require("multer");
const emailController = require("../../controllers/email.controller");

const router = express.Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 10 * 1024 * 1024, // 10 MB max PDF size
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    const isPdfMime = file.mimetype === "application/pdf";
    const isOctetPdf =
      file.mimetype === "application/octet-stream" && ext === ".pdf";

    if (!isPdfMime && !isOctetPdf) {
      const error = new Error("Only PDF attachments are allowed");
      error.statusCode = 400;
      return cb(error);
    }

    return cb(null, true);
  },
});

function handlePdfUpload(req, res, next) {
  upload.any()(req, res, (err) => {
    if (err) {
      const statusCode = err.statusCode || 400;
      return res.status(statusCode).json({
        success: false,
        message: err.message || "Invalid file upload",
        statusCode,
      });
    }
    return next();
  });
}

/**
 * @route   GET /api/v2/email/templates
 * @desc    Get available email templates and role enums
 * @access  Public
 */
router.get("/templates", emailController.getEmailOptions);

/**
 * @route   POST /api/v2/email/preview
 * @desc    Preview email subject, greeting, and body without sending
 * @access  Public
 */
router.post("/preview", emailController.previewEmail);

/**
 * @route   POST /api/v2/email/send
 * @desc    Send email with optional PDF attachment, role, template, and dynamic greeting
 * @access  Public
 */
router.post("/send", handlePdfUpload, emailController.sendEmail);

/**
 * @route   POST /api/v2/email/schedule
 * @desc    Schedule an email for a specified time with optional PDF attachment
 * @access  Public
 */
router.post("/schedule", handlePdfUpload, emailController.scheduleEmail);

/**
 * @route   GET /api/v2/email/scheduled
 * @desc    List scheduled emails
 * @access  Public
 */
router.get("/scheduled", emailController.listScheduledEmails);

/**
 * @route   GET /api/v2/email/scheduled/:id
 * @desc    Get a scheduled email by ID
 * @access  Public
 */
router.get("/scheduled/:id", emailController.getScheduledEmail);

/**
 * @route   DELETE /api/v2/email/scheduled/:id
 * @desc    Cancel a pending scheduled email
 * @access  Public
 */
router.delete("/scheduled/:id", emailController.cancelScheduledEmail);

/**
 * @route   PATCH /api/v2/email/scheduled/:id/cancel
 * @desc    Cancel a pending scheduled email
 * @access  Public
 */
router.patch("/scheduled/:id/cancel", emailController.cancelScheduledEmail);

/**
 * @route   POST /api/v2/email/bulk/send
 * @desc    Queue bulk emails (comma-separated or array) for asynchronous background sending
 * @access  Public
 */
router.post("/bulk/send", handlePdfUpload, emailController.bulkSendEmail);

/**
 * @route   POST /api/v2/email/bulk/schedule
 * @desc    Schedule bulk emails (comma-separated or array) for a future time
 * @access  Public
 */
router.post("/bulk/schedule", handlePdfUpload, emailController.bulkScheduleEmail);

/**
 * @route   GET /api/v2/email/bulk
 * @desc    List bulk email batches
 * @access  Public
 */
router.get("/bulk", emailController.listBulkEmailBatches);

/**
 * @route   GET /api/v2/email/bulk/:batchId
 * @desc    Get bulk email batch status and per-recipient results
 * @access  Public
 */
router.get("/bulk/:batchId", emailController.getBulkEmailBatch);

/**
 * @route   DELETE /api/v2/email/bulk/:batchId
 * @desc    Cancel pending recipients in a bulk email batch
 * @access  Public
 */
router.delete("/bulk/:batchId", emailController.cancelBulkEmailBatch);

/**
 * @route   PATCH /api/v2/email/bulk/:batchId/cancel
 * @desc    Cancel pending recipients in a bulk email batch
 * @access  Public
 */
router.patch("/bulk/:batchId/cancel", emailController.cancelBulkEmailBatch);

module.exports = router;
