const nodemailer = require("nodemailer");
const { z } = require("zod");

const MAX_BULK_RECIPIENTS = Number(process.env.BULK_EMAIL_MAX_RECIPIENTS || 500);
const emailStringSchema = z.string().email();

const ROLE_ENUM_MAP = {
  1: "Full Stack",
  2: "MERN Stack",
  3: "Backend",
};

const EMAIL_TEMPLATES = {
  1: {
    id: 1,
    name: "Amar Kumar",
    subject: "Application for {{role}} - Amar Kumar | Immediate Joining",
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
 * Builds the greeting:
 * - If customGreet is provided, uses customGreet directly
 * - If recipient local-part matches recruiting keywords -> "Dear Recruiting Team,"
 * - Otherwise extracts name from before '@' -> "Hi ${name},"
 */
function buildGreeting(toEmail, customGreet = "") {
  if (customGreet !== undefined && customGreet !== null && String(customGreet).trim() !== "") {
    return String(customGreet).trim();
  }

  const localPart = String(toEmail || "").split("@")[0].trim();

  if (/(^|[^a-z])hr([^a-z]|$)|career|careers|techrecruiter|talent|info|recruitment/i.test(localPart)) {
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
function buildEmailContent({ to, subject, body, role, template, customGreet }) {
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
  const greeting = buildGreeting(to, customGreet);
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

function parseBulkRecipients(input) {
  let rawItems = [];

  if (Array.isArray(input)) {
    rawItems = input;
  } else if (typeof input === "string") {
    const trimmed = input.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          rawItems = parsed;
        } else {
          rawItems = [trimmed];
        }
      } catch {
        rawItems = [trimmed];
      }
    } else {
      rawItems = [trimmed];
    }
  } else if (input !== undefined && input !== null) {
    throw Object.assign(
      new Error("Recipients must be a comma-separated string or an array of emails"),
      { statusCode: 400 }
    );
  }

  const tokens = rawItems
    .flatMap((item) => String(item ?? "").split(/[,;\n\r]+/))
    .map((email) => email.trim().toLowerCase())
    .filter(Boolean);

  const uniqueEmails = [];
  const seen = new Set();
  const invalidEmails = [];

  for (const email of tokens) {
    if (!emailStringSchema.safeParse(email).success) {
      invalidEmails.push(email);
      continue;
    }
    if (!seen.has(email)) {
      seen.add(email);
      uniqueEmails.push(email);
    }
  }

  if (invalidEmails.length > 0) {
    const error = new Error(
      `Invalid recipient email(s): ${invalidEmails.join(", ")}`
    );
    error.statusCode = 400;
    error.invalidEmails = invalidEmails;
    throw error;
  }

  if (uniqueEmails.length === 0) {
    const error = new Error("At least one valid recipient email is required");
    error.statusCode = 400;
    throw error;
  }

  if (uniqueEmails.length > MAX_BULK_RECIPIENTS) {
    const error = new Error(
      `Maximum ${MAX_BULK_RECIPIENTS} unique recipients allowed per bulk request`
    );
    error.statusCode = 400;
    throw error;
  }

  return uniqueEmails;
}

function createTransporter(options = {}) {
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

  const poolConfig = options.pool
    ? {
        pool: true,
        maxConnections: Number(options.maxConnections || process.env.SMTP_MAX_CONNECTIONS || 3),
        maxMessages: Number(options.maxMessages || process.env.SMTP_MAX_MESSAGES || 100),
        rateDelta: Number(options.rateDelta || process.env.SMTP_RATE_DELTA || 1000),
        rateLimit: Number(options.rateLimit || process.env.SMTP_RATE_LIMIT || 5),
      }
    : {};

  const transportConfig = service
    ? {
        service,
        auth: { user, pass },
        ...poolConfig,
      }
    : {
        host: host || "smtp.gmail.com",
        port,
        secure,
        auth: { user, pass },
        ...poolConfig,
      };

  return nodemailer.createTransport(transportConfig);
}

const EMAIL_SIGNATURE_HTML = `<table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial;"><tbody><tr><td><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial;"><tbody><tr><td style="vertical-align: top;"><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial;"><tbody><tr><td style="text-align: center;"><img role="presentation" width="130" src="https://res.cloudinary.com/kzmx8sgp/image/upload/v1797917767/profile_pic.jpg" style="max-width: 128px; display: block;"></td></tr><tr><td height="24" aria-label="Horizontal Spacer"></td></tr><tr><td style="text-align: center;"><div><a href="https://www.linkedin.com/in/amar-kumar-156370193/" style="display: inline-block; padding: 0px; background-color: rgb(191, 123, 74); border-radius: 50%;"><img alt="linkedin" width="24" loading="lazy" src="https://cdn2.hubspot.net/hubfs/53/tools/email-signature-generator/icons/linkedin-icon-dark-2x.png" style="background-color: rgb(191, 123, 74); max-width: 135px; display: block; border-radius: inherit;"></a><span style="display: inline-block; width: 5px;"></span><a href="https://x.com/am_k1920" style="display: inline-block; padding: 0px; background-color: rgb(191, 123, 74); border-radius: 50%;"><img alt="twitter" width="24" loading="lazy" src="https://cdn2.hubspot.net/hubfs/53/tools/email-signature-generator/icons/x-icon-dark-2x.png" style="background-color: rgb(191, 123, 74); max-width: 135px; display: block; border-radius: inherit;"></a><span style="display: inline-block; width: 5px;"></span><a href="https://www.facebook.com/am.k1920/" style="display: inline-block; padding: 0px; background-color: rgb(191, 123, 74); border-radius: 50%;"><img alt="facebook" width="24" loading="lazy" src="https://cdn2.hubspot.net/hubfs/53/tools/email-signature-generator/icons/facebook-icon-dark-2x.png" style="background-color: rgb(191, 123, 74); max-width: 135px; display: block; border-radius: inherit;"></a><span style="display: inline-block; width: 5px;"></span><a href="https://wa.me/919877851920" style="display: inline-block; padding: 0px; background-color: rgb(191, 123, 74); border-radius: 50%;"><img alt="whatsapp" width="24" loading="lazy" src="https://cdn2.hubspot.net/hubfs/53/tools/email-signature-generator/icons/whatsapp-icon-dark-2x.png" style="background-color: rgb(191, 123, 74); max-width: 135px; display: block; border-radius: inherit;"></a></div></td></tr></tbody></table></td><td width="46" aria-label="Vertical Spacer"><div style="width: 46px;"></div></td><td style="padding: 0px; vertical-align: middle;"><h2 style="margin: 0px; font-size: 18px; font-family: Arial; color: rgb(74, 82, 95); font-weight: 600; line-height: 28px;"><span>Amar</span><span>&nbsp;</span><span>Kumar</span></h2><p style="margin: 0px; color: rgb(74, 82, 95); font-size: 14px; line-height: 22px;"><span>Full Stack Developer</span></p><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial; width: 100%;"><tbody><tr><td height="24" aria-label="Horizontal Spacer"></td></tr><tr><td width="auto" aria-label="Divider" style="width: 100%; height: 1px; border-bottom: 1px solid rgb(191, 123, 74); border-left-width: medium; border-left-style: none; border-left-color: currentcolor; display: block;"></td></tr><tr><td height="24" aria-label="Horizontal Spacer"></td></tr></tbody></table><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial; line-height: 1;"><tbody><tr style="vertical-align: middle; height: 28px;"><td width="26" style="vertical-align: middle;"><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial; width: 26px;"><tbody><tr><td style="vertical-align: bottom;"><span style="display: inline-block; background-color: rgb(191, 123, 74);"><img alt="mobilePhone" width="18" src="https://cdn2.hubspot.net/hubfs/53/tools/email-signature-generator/icons/phone-icon-dark-2x.png" style="display: block; background-image: linear-gradient(rgb(191, 123, 74), rgb(191, 123, 74));"></span></td></tr></tbody></table></td><td style="padding: 0px; color: rgb(74, 82, 95);"><a href="tel:+919877851920" style="text-decoration: none; color: rgb(74, 82, 95); font-size: 14px;"><span>+919877851920</span></a></td></tr><tr style="vertical-align: middle; height: 28px;"><td width="26" style="vertical-align: middle;"><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial; width: 26px;"><tbody><tr><td style="vertical-align: bottom;"><span style="display: inline-block; background-color: rgb(191, 123, 74);"><img alt="emailAddress" width="18" src="https://cdn2.hubspot.net/hubfs/53/tools/email-signature-generator/icons/email-icon-dark-2x.png" style="display: block; background-image: linear-gradient(rgb(191, 123, 74), rgb(191, 123, 74));"></span></td></tr></tbody></table></td><td style="padding: 0px; color: rgb(74, 82, 95);"><a href="mailto:amar66428@gmail.com" style="text-decoration: none; color: rgb(74, 82, 95); font-size: 14px;"><span>amar66428@gmail.com</span></a></td></tr><tr style="vertical-align: middle; height: 28px;"><td width="26" style="vertical-align: middle;"><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial; width: 26px;"><tbody><tr><td style="vertical-align: bottom;"><span style="display: inline-block; background-color: rgb(191, 123, 74);"><img alt="website" width="18" src="https://cdn2.hubspot.net/hubfs/53/tools/email-signature-generator/icons/link-icon-dark-2x.png" style="display: block; background-image: linear-gradient(rgb(191, 123, 74), rgb(191, 123, 74));"></span></td></tr></tbody></table></td><td style="padding: 0px; color: rgb(74, 82, 95);"><a href="https://amar-kumar.vercel.app/" style="text-decoration: none; color: rgb(74, 82, 95); font-size: 14px;"><span>https://amar-kumar.vercel.app/</span></a></td></tr><tr style="vertical-align: middle; height: 28px;"><td width="26" style="vertical-align: middle;"><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial; width: 26px;"><tbody><tr><td style="vertical-align: bottom;"><span style="display: inline-block; background-color: rgb(191, 123, 74);"><img alt="address" width="18" src="https://cdn2.hubspot.net/hubfs/53/tools/email-signature-generator/icons/address-icon-dark-2x.png" style="display: block; background-image: linear-gradient(rgb(191, 123, 74), rgb(191, 123, 74));"></span></td></tr></tbody></table></td><td style="padding: 0px; color: rgb(74, 82, 95);"><span style="font-size: 14px; color: rgb(74, 82, 95);"><span>Ludhiana, Punjab</span></span></td></tr></tbody></table><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial;"><tbody><tr><td height="24" aria-label="Horizontal Spacer"></td></tr></tbody></table><table cellpadding="0" cellspacing="0" border="0" style="vertical-align: -webkit-baseline-middle; font-size: medium; font-family: Arial;"><tbody><tr><td colspan="3" style="max-width: 300px; font-size: 12px; padding-top: 1rem;"><div class="legal-content"><p style="font-size: inherit; margin: 0px;"></p><p style="font-size: inherit; margin: 0px;"></p><p style="font-size: inherit; margin: 0px;"></p></div></td></tr></tbody></table></td></tr></tbody></table></td></tr></tbody></table>`;

const EMAIL_SIGNATURE_TEXT = [
  "--",
  "Amar Kumar",
  "Full Stack Developer",
  "+919877851920",
  "amar66428@gmail.com",
  "https://amar-kumar.vercel.app/",
  "Ludhiana, Punjab",
  "LinkedIn: https://www.linkedin.com/in/amar-kumar-156370193/",
].join("\n");

function escapeHtml(text) {
  return String(text || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function buildEmailHtml(body) {
  const escapedBody = escapeHtml(body).replace(/\r?\n/g, "<br>");
  return `<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.5; color: #222222;">${escapedBody}</div><br><br>${EMAIL_SIGNATURE_HTML}`;
}

function buildEmailText(body) {
  const trimmedBody = String(body || "").trim();
  return trimmedBody ? `${trimmedBody}\n\n${EMAIL_SIGNATURE_TEXT}` : EMAIL_SIGNATURE_TEXT;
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
    text: buildEmailText(body),
    html: buildEmailHtml(body),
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

async function sendEmail({ to, subject, body, role, template, customGreet, attachment, transporter }) {
  const content = buildEmailContent({ to, subject, body, role, template, customGreet });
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
  EMAIL_SIGNATURE_HTML,
  EMAIL_SIGNATURE_TEXT,
  MAX_BULK_RECIPIENTS,
  resolveRole,
  buildGreeting,
  applyGreetingToBody,
  getEmailTemplate,
  listEmailTemplates,
  buildEmailContent,
  buildEmailHtml,
  buildEmailText,
  parseBulkRecipients,
  createTransporter,
  deliverEmail,
  sendEmail,
};
