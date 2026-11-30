const express = require("express");
const cors = require("cors");
const morgan = require("morgan");
require("dotenv").config();

const connectDB = require("./config/database");
const logger = require("./config/logger");
const { requestLogger } = require("./src/middleware");
const { startEmailScheduler } = require("./src/services/emailSchedulerService");

const app = express();

const PORT = process.env.PORT || 5000;

// -----------------------------------------------------
// Middleware
// -----------------------------------------------------

app.use(
  cors({
    origin: process.env.CLIENT_URL || "http://localhost:3000",
    credentials: true,
  })
);

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Development HTTP logs
if (process.env.NODE_ENV !== "production") {
  app.use(morgan("dev"));
}

// Application request logger
app.use(requestLogger);

// -----------------------------------------------------
// Routes
// -----------------------------------------------------

app.get("/", (req, res) => {
  res.status(200).json({
    success: true,
    message: "Welcome to AMK Server",
    status: "running",
    version: "1.0.0",
  });
});

app.use("/api", require("./src/routes"));

// -----------------------------------------------------
// 404 Handler
// -----------------------------------------------------

app.use((req, res) => {
  res.status(404).json({
    success: false,
    message: "Route not found",
  });
});

// -----------------------------------------------------
// Global Error Handler
// -----------------------------------------------------

app.use((err, req, res, next) => {
  logger.error("Unhandled application error", {
    message: err.message,
    stack: err.stack,
    method: req.method,
    url: req.originalUrl,
  });

  res.status(err.statusCode || err.status || 500).json({
    success: false,
    message: err.message || "Internal Server Error",
    ...(process.env.NODE_ENV === "development" && {
      stack: err.stack,
    }),
  });
});

// -----------------------------------------------------
// Start Server
// -----------------------------------------------------

const startServer = async () => {
  try {
    await connectDB();
    startEmailScheduler();

    app.listen(PORT, () => {
      logger.info(`Server running on port ${PORT}`, {
        environment: process.env.NODE_ENV || "development",
      });
    });
  } catch (error) {
    logger.error("Server startup failed", {
      message: error.message,
      stack: error.stack,
    });

    process.exit(1);
  }
};

startServer();

module.exports = app;