// src/config/logger.js

const winston = require("winston");
require("winston-daily-rotate-file");

const { combine, timestamp, json, errors, colorize, simple } =
  winston.format;

const combinedTransport = new winston.transports.DailyRotateFile({
  filename: "logs/application-%DATE%.log",
  datePattern: "YYYY-MM-DD",
  zippedArchive: true,
  maxSize: "20m",
  maxFiles: "14d",
});

const errorTransport = new winston.transports.DailyRotateFile({
  level: "error",
  filename: "logs/error-%DATE%.log",
  datePattern: "YYYY-MM-DD",
  zippedArchive: true,
  maxSize: "20m",
  maxFiles: "30d",
});

const logger = winston.createLogger({
  level: process.env.LOG_LEVEL || "info",

  format: combine(
    timestamp(),
    errors({ stack: true }),
    json()
  ),

  defaultMeta: {
    service: "amk-backend",
  },

  transports: [
    combinedTransport,
    errorTransport,
  ],

  exceptionHandlers: [
    new winston.transports.File({
      filename: "logs/exceptions.log",
    }),
  ],

  rejectionHandlers: [
    new winston.transports.File({
      filename: "logs/rejections.log",
    }),
  ],
});

if (process.env.NODE_ENV !== "production") {
  logger.add(
    new winston.transports.Console({
      format: combine(
        colorize(),
        timestamp(),
        simple()
      ),
    })
  );
}

module.exports = logger;