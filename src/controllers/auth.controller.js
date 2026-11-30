const { successResponse, errorResponse } = require("../utils/response");
const logger = require("../utils/logger");

const User = require("../models/User");

const {
  generateToken,
  hashPassword,
  validatePassword,
} = require("../helper/index");

const registerUser = async (req, res) => {
  try {
    const { firstName, lastName, email, password } = req.body;

    if (!firstName || !lastName || !email || !password) {
      return res.status(400).json({
        success: false,
        message: "All fields are required",
      });
    }
    const normalizedEmail = email.toLowerCase().trim();
    const existingUser = await User.findOne({ email: normalizedEmail });

    if (existingUser) {
      return res.status(409).json({
        // 409 Conflict is more standard for duplicate records
        success: false,
        message: "User already exists",
      });
    }

    const hashedPassword = await hashPassword(password);

    const user = await User.create({
      firstName: firstName.trim(),
      lastName: lastName.trim(),
      email: normalizedEmail,
      password: hashedPassword,
    });

    return res.status(201).json({
      success: true,
      message: "User registered successfully",
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
      },
    });
  } catch (error) {
    return res.status(500).json({
      success: false,
      message: error.message,
    });
  }
};

const loginUser = async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return errorResponse(res, "Email and password are required", 400);
    }

    const user = await User.findOne({ email });
    if (!user) {
      return errorResponse(res, "Invalid credentials", 404);
    }
    if (!validatePassword(password, user.password)) {
      return errorResponse(res, "Invalid credentials", 401);
    }
    const token = generateToken(user._id);
    return successResponse(
      res,
      { user: { email: user.email, _id: user._id }, token },
      "User logged in successfully",
      200,
    );
  } catch (error) {
    logger.error(error);
    return errorResponse(res, error.message, 400);
  }
};

module.exports = {
  registerUser,
  loginUser,
};
