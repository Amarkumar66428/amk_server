const nodemailer = require("nodemailer");

const ROLE_ENUM_MAP = {
  1: "Full Stack",
  2: "MERN Stack",
  3: "Backend",
};

const EMAIL_TEMPLATES = {
  1: {
    id: 1,
    name: "Amar Kumar",
    subject: "Application for {{role}} Role",
    body: [
      "I hope this email finds you well.",
      "",
      "I'm a Full Stack Developer with 3.7 years of experience building scalable web applications using React.js, Next.js, Node.js, TypeScript, MongoDB, and PostgreSQL. I've worked across healthcare, Learning, and e-commerce, handling end-to-end development and production deployments.",
      "",
      "I'm currently looking for {{role}} opportunities and your organisation has relevant openings. I've attached my resume for your consideration. Available for Immediate joining. I'd appreciate the opportunity to connect and discuss any suitable positions.",
      "",
      "Thank you for your time.",
      "",
      "Best regards,",
      "Amar Kumar",
      "+91-9877851920",
      "LinkedIn: https://www.linkedin.com/in/amar-kumar-156370193/",
    ].join("\n"),
  },
  2: {
    id: 2,
    name: "Concise Outreach",
    subject: "Applying for {{role}} Position",
    body: [
      "I am reaching out to apply for the {{role}} position. I have attached my resume (PDF) highlighting my relevant skills and project experience.",
      "",
      "I would appreciate the opportunity to connect and discuss how I can add value to your team.",
      "",
      "Thank you for your consideration.",
      "",
      "Regards,",
    ].join("\n"),
  },
};

function formatRoleLabel(rawRole) {
  const normalized = String(rawRole)
    .trim()
    .replace(/\s+/g, " ");

  const upperTokens = new Set(["mern", "api", "ui", "ux", "qa", "devops", "ios", "sql"]);

  return normalized
    .split(" ")
    .map((word) => {
      const lower = word.toLowerCase();
      if (upperTokens.has(lower)) {
        return lower.toUpperCase();
      }
      return lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join(" ");
}

/**
 * Resolves role from enum (1, 2, 3) or string ("full stack", "backend", "frontend", etc.).
 */
function resolveRole(roleInput) {
  if (roleInput === undefined || roleInput === null || String(roleInput).trim() === "") {
    return null;
  }

  const trimmed = String(roleInput).trim();

  if (/^\d+$/.test(trimmed)) {
    const mapped = ROLE_ENUM_MAP[Number(trimmed)];
    if (!mapped) {
      throw new Error("Invalid role enum. Supported numeric values are 1 (Full Stack), 2 (MERN Stack), and 3 (Backend)");
    }
    return mapped;
  }

  return formatRoleLabel(trimmed);
}

/**
 * Builds the greeting from the recipient email local-part:
 * - Contains "hr" token or "career" before '@' -> "Dear Recruiting Team,"
 * - Otherwise extracts name from before '@' -> "Hi ${name},"
 */
function buildGreeting(toEmail) {
  const localPart = String(toEmail || "").split("@")[0].trim();

  if (/(^|[^a-z])hr([^a-z]|$)|career|techrecruiter/i.test(localPart)) {
    return "Dear Recruiting Team,";
  }

  const rawTokens = localPart
    .split(/[._\-+0-9]+/)
    .map((token) => token.replace(/[^a-zA-Z]/g, ""))
    .filter(Boolean);

  if (rawTokens.length === 0) {
    return "Hi there,";
  }

  const formattedName = rawTokens
    .map((token) => token.charAt(0).toUpperCase() + token.slice(1).toLowerCase())
    .join(" ");

  return `Hi ${formattedName},`;
}

function interpolateRole(text, role) {
  if (!role) {
    return text;
  }
  return String(text).replace(/\{\{\s*role\s*\}\}/gi, role);
}

function applyGreetingToBody(body, greeting) {
  const trimmedBody = String(body || "").trim();
  if (!trimmedBody) {
    return greeting;
  }

  const normalizedStart = trimmedBody.toLowerCase();
  const normalizedGreeting = greeting.toLowerCase().replace(/,$/, "");

  if (normalizedStart.startsWith(normalizedGreeting)) {
    return trimmedBody;
  }

  return `${greeting}\n\n${trimmedBody}`;
}

function getEmailTemplate(templateId) {
  if (templateId === undefined || templateId === null || String(templateId).trim() === "") {
    return null;
  }

  const numericId = Number(String(templateId).trim());
  const template = EMAIL_TEMPLATES[numericId];

  if (!template) {
    throw new Error("Invalid template. Supported template values are 1 and 2");
  }

  return template;
}

function listEmailTemplates() {
  return Object.values(EMAIL_TEMPLATES).map((template) => ({
    id: template.id,
    name: template.name,
    subject: template.subject,
    body: template.body,
  }));
}

/**
 * Builds final subject, body (with greeting and role interpolation), and metadata.
 */
function buildEmailContent({ to, subject, body, role, template }) {
  const resolvedRole = resolveRole(role);
  const selectedTemplate = getEmailTemplate(template);

  if (selectedTemplate && !resolvedRole) {
    throw new Error("Role is required when using an email template");
  }

  const rawSubject =
    subject && String(subject).trim() !== ""
      ? String(subject).trim()
      : selectedTemplate?.subject;

  const rawBody =
    body && String(body).trim() !== ""
      ? String(body).trim()
      : selectedTemplate?.body;

  if (!rawSubject) {
    throw new Error("Subject is required when template is not provided");
  }

  if (!rawBody) {
    throw new Error("Body is required when template is not provided");
  }

  const finalSubject = interpolateRole(rawSubject, resolvedRole);
  const interpolatedBody = interpolateRole(rawBody, resolvedRole);
  const greeting = buildGreeting(to);
  const finalBody = applyGreetingToBody(interpolatedBody, greeting);

  return {
    to: String(to).trim(),
    role: resolvedRole,
    template: selectedTemplate ? selectedTemplate.id : null,
    greeting,
    subject: finalSubject,
    body: finalBody,
  };
}

function createTransporter() {
  const host = process.env.SMTP_HOST || process.env.EMAIL_HOST;
  const port = Number(process.env.SMTP_PORT || process.env.EMAIL_PORT || 587);
  const user = process.env.SMTP_USER || process.env.EMAIL_USER;
  const pass = process.env.SMTP_PASS || process.env.EMAIL_PASS;
  const service = process.env.SMTP_SERVICE || process.env.EMAIL_SERVICE;
  const secureEnv = process.env.SMTP_SECURE || process.env.EMAIL_SECURE;
  const secure = secureEnv !== undefined ? secureEnv === "true" : port === 465;

  if (!user || !pass) {
    const error = new Error(
      "Email SMTP credentials are not configured. Set SMTP_USER and SMTP_PASS (and SMTP_HOST/SMTP_PORT or SMTP_SERVICE) in environment variables."
    );
    error.statusCode = 500;
    throw error;
  }

  const transportConfig = service
    ? {
      service,
      auth: { user, pass },
    }
    : {
      host: host || "smtp.gmail.com",
      port,
      secure,
      auth: { user, pass },
    };

  return nodemailer.createTransport(transportConfig);
}

async function deliverEmail({ to, subject, body, attachment, transporter }) {
  const activeTransporter = transporter || createTransporter();
  const fromName = process.env.SMTP_NAME || "Amar Kumar";
  const from = process.env.SMTP_FROM || process.env.SMTP_USER;

  const mailOptions = {
    from: {
      name: fromName,
      address: from,
    },
    to,
    subject,
    text: body,
    attachments: attachment
      ? [
        {
          filename: attachment.filename || "attachment.pdf",
          content: attachment.content,
          contentType: "application/pdf",
        },
      ]
      : [],
  };

  const info = await activeTransporter.sendMail(mailOptions);

  return {
    messageId: info.messageId,
    accepted: info.accepted,
    rejected: info.rejected,
  };
}

async function sendEmail({ to, subject, body, role, template, attachment, transporter }) {
  const content = buildEmailContent({ to, subject, body, role, template });
  const delivery = await deliverEmail({
    to: content.to,
    subject: content.subject,
    body: content.body,
    attachment,
    transporter,
  });

  return {
    ...delivery,
    ...content,
    attachmentFilename: attachment ? attachment.filename : null,
  };
}

module.exports = {
  ROLE_ENUM_MAP,
  EMAIL_TEMPLATES,
  resolveRole,
  buildGreeting,
  applyGreetingToBody,
  getEmailTemplate,
  listEmailTemplates,
  buildEmailContent,
  createTransporter,
  deliverEmail,
  sendEmail,
};
