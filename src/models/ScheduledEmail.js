const mongoose = require("mongoose");

const scheduledEmailSchema = new mongoose.Schema(
  {
    batchId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "BulkEmailBatch",
      default: null,
      index: true,
    },
    to: {
      type: String,
      required: true,
      trim: true,
    },
    subject: {
      type: String,
      required: true,
    },
    body: {
      type: String,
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
    greeting: {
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
      enum: ["pending", "processing", "sent", "failed", "cancelled"],
      default: "pending",
      index: true,
    },
    messageId: {
      type: String,
      default: null,
    },
    sentAt: {
      type: Date,
      default: null,
    },
    attempts: {
      type: Number,
      default: 0,
    },
    error: {
      type: String,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

scheduledEmailSchema.index({ status: 1, scheduledAt: 1 });
scheduledEmailSchema.index({ batchId: 1, status: 1 });

module.exports = mongoose.model("ScheduledEmail", scheduledEmailSchema);
