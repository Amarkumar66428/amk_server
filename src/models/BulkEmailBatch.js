const mongoose = require("mongoose");

const bulkEmailBatchSchema = new mongoose.Schema(
  {
    mode: {
      type: String,
      enum: ["send", "schedule"],
      required: true,
    },
    role: {
      type: String,
      default: null,
    },
    template: {
      type: Number,
      default: null,
    },
    customGreet: {
      type: String,
      default: null,
    },
    attachment: {
      filename: { type: String },
      content: { type: Buffer },
      contentType: { type: String, default: "application/pdf" },
    },
    scheduledAt: {
      type: Date,
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: [
        "queued",
        "scheduled",
        "processing",
        "completed",
        "partial_failure",
        "failed",
        "cancelled",
      ],
      default: "queued",
      index: true,
    },
    totalRecipients: {
      type: Number,
      required: true,
    },
    sentCount: {
      type: Number,
      default: 0,
    },
    failedCount: {
      type: Number,
      default: 0,
    },
    cancelledCount: {
      type: Number,
      default: 0,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model("BulkEmailBatch", bulkEmailBatchSchema);
