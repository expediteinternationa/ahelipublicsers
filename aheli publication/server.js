require("dotenv").config();

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createStoreDatabase } = require("./database");
const { getSampleEbookConfig } = require("./ebook-config");
const authorUtils = require("./author-utils");

const PORT = Number(process.env.PORT) || 3000;
const ROOT = __dirname;
const MAX_BODY_BYTES = 16 * 1024;
const MAX_AUTHOR_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_AUTHOR_PROFILE_BODY_BYTES = Math.ceil(MAX_AUTHOR_IMAGE_BYTES * 4 / 3) + 16 * 1024;
const AUTHOR_IMAGES_DIR = path.resolve(ROOT, "images", "authors");
const adminFailures = new Map();
const adminSessions = new Map();
const ADMIN_FAILURE_LIMIT = 5;
const ADMIN_LOCKOUT_MS = 15 * 60 * 1000;
const ADMIN_SESSION_MS = 8 * 60 * 60 * 1000;
const ADMIN_SESSION_COOKIE = "aaheli_admin_session";
const customerLoginFailures = new Map();
const demoCustomerSessions = new Map();
const demoEbookPurchases = new Set();
const demoPendingEbookPurchases = new Map();
const CUSTOMER_LOGIN_FAILURE_LIMIT = 5;
const CUSTOMER_LOGIN_LOCKOUT_MS = 15 * 60 * 1000;
const CUSTOMER_SESSION_MS = 30 * 24 * 60 * 60 * 1000;
const CUSTOMER_SESSION_COOKIE = "aaheli_customer_session";
const DEMO_PURCHASE_COOKIE = "aaheli_demo_purchase";
const DEMO_PURCHASE_SESSION_MS = 24 * 60 * 60 * 1000;
const DEMO_CUSTOMER_SESSION_PREFIX = "demo_";
const DEMO_CUSTOMER_EMAIL = "demo@aaheli.com";
const DEMO_CUSTOMER_PASSWORD = "AaheliDemo123!";
const DEMO_CUSTOMER = {
  id: "local-demo-customer",
  fullName: "Aaheli Demo Reader",
  email: DEMO_CUSTOMER_EMAIL
};
const CUSTOMER_PASSWORD_SALT_BYTES = 16;
const CUSTOMER_PASSWORD_HASH_BYTES = 64;
const CUSTOMER_DUMMY_SALT = Buffer.alloc(CUSTOMER_PASSWORD_SALT_BYTES, 0x5a);
const CUSTOMER_DUMMY_HASH = crypto.scryptSync("invalid customer password", CUSTOMER_DUMMY_SALT, CUSTOMER_PASSWORD_HASH_BYTES);
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";
const GOOGLE_CLIENT_SECRET = process.env.GOOGLE_CLIENT_SECRET || "";
const FACEBOOK_APP_ID = process.env.FACEBOOK_APP_ID || "";
const FACEBOOK_APP_SECRET = process.env.FACEBOOK_APP_SECRET || "";
const oauthStates = new Map();
const EBOOK_DIR = process.env.EBOOK_DIR
  ? path.resolve(process.env.EBOOK_DIR)
  : path.resolve(ROOT, "private-ebooks");
const EBOOK_TOKEN_MS = 10 * 60 * 1000;
const ebookTokens = new Map();
const sampleEbook = getSampleEbookConfig();
const orderLookupAttempts = new Map();
const ORDER_LOOKUP_LIMIT = 10;
const ORDER_LOOKUP_WINDOW_MS = 15 * 60 * 1000;
const FULFILLMENT_STATUSES = new Set(["confirmed", "processing", "shipped", "delivered"]);
const CONTACT_QUERY_TYPES = new Set([
  "Order / Delivery",
  "Payments / Refund",
  "Books Availability",
  "Account / Login",
  "Other"
]);
const coverStyles = [
  { accent: "#b94f39", coverImage: "/images/river-of-letters.svg", motif: "✳" },
  { accent: "#54705d", coverImage: "/images/monsoon-at-noon.svg", motif: "☼" },
  { accent: "#d49a3b", coverImage: "/images/small-planet.svg", motif: "◉" },
  { accent: "#7776a4", coverImage: "/images/city-of-banyans.svg", motif: "❋" },
  { accent: "#bb7358", coverImage: "/images/kitchen-notes.svg", motif: "✿" },
  { accent: "#577e8c", coverImage: "/images/quiet-questions.svg", motif: "✧" }
];

function createBook(id, title, author, mrp, price, category, sections, coverIndex, semester = null, publisher = "Aaheli Publishers") {
  const cover = coverStyles[coverIndex % coverStyles.length];
  const categoryBn = {
    "B.Ed": "বি.এড",
    "Competitive Exams": "প্রতিযোগিতামূলক পরীক্ষা",
    Education: "শিক্ষাবিজ্ঞান",
    "Bengali Studies": "বাংলা বিষয়"
  }[category] || category;
  return {
    id,
    title: { en: title, bn: title },
    author: { en: author, bn: author },
    category: { en: category, bn: categoryBn },
    mrp,
    price,
    sections,
    semester,
    language: /English/i.test(title) ? "English" : "Bengali",
    publisher,
    accent: cover.accent,
    coverImage: cover.coverImage,
    motif: cover.motif
  };
}

const importedBooks = require("./data/aaheli-books.json").map(({ sourceId, ...book }) => book);
const seedBooks = [
  {
    ...createBook("english-success-master", "English Success Master", "Dr. S. Mukherjee", 500, 450, "B.Ed", ["new-arrivals", "bestseller"], 0),
    coverImage: "/images/english-success-master.png"
  },
  ...importedBooks
];

const store = createStoreDatabase({
  connectionString: process.env.DATABASE_URL
}, seedBooks, sampleEbook);
const books = seedBooks;
let databaseAvailable = Boolean(process.env.DATABASE_URL);
const fallbackBookRequests = [];

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webp": "image/webp"
};
const authorImageTypes = new Map([
  ["image/jpeg", { extension: "jpg", signature: (data) => data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff }],
  ["image/png", { extension: "png", signature: (data) => data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) }],
  ["image/webp", { extension: "webp", signature: (data) => data.length >= 12 && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WEBP" }]
]);

function sendJson(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  response.end(JSON.stringify(body));
}

function publicAuthorProfile(profile) {
  return {
    name: profile.name,
    description: typeof profile.description === "string" ? profile.description : "",
    imageUrl: profile.imageFile
      ? `/images/authors/${encodeURIComponent(profile.imageFile)}`
      : `/images/authors/${authorUtils.getAuthorImageSlug(profile.name)}.jpg`,
    updatedAt: profile.updatedAt
  };
}

function isUploadedAuthorImage(fileName) {
  return typeof fileName === "string" &&
    path.basename(fileName) === fileName &&
    fileName.startsWith("profile-");
}

async function removeUploadedAuthorImage(fileName) {
  if (!isUploadedAuthorImage(fileName)) return;
  const filePath = path.resolve(AUTHOR_IMAGES_DIR, fileName);
  if (!filePath.startsWith(`${AUTHOR_IMAGES_DIR}${path.sep}`)) return;
  try {
    await fs.promises.unlink(filePath);
  } catch (error) {
    if (error.code !== "ENOENT") console.error("Could not remove replaced author image:", error);
  }
}

function rejectAdminAccess(response, status, error, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  response.end(JSON.stringify({ error }));
}

function matchesSecret(supplied, expected) {
  const suppliedBytes = Buffer.from(supplied);
  const expectedBytes = Buffer.from(expected);
  return suppliedBytes.length === expectedBytes.length &&
    crypto.timingSafeEqual(suppliedBytes, expectedBytes);
}

function adminIsConfigured() {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;
  return Boolean(username && password && password.length >= 16 && !username.includes(":"));
}

function getClientIp(request) {
  return request.socket.remoteAddress || "unknown";
}

function isOrderLookupRateLimited(request, response) {
  const ip = getClientIp(request);
  const now = Date.now();
  let attempt = orderLookupAttempts.get(ip);
  if (!attempt || attempt.resetAt <= now) {
    attempt = { count: 0, resetAt: now + ORDER_LOOKUP_WINDOW_MS };
  }
  attempt.count += 1;
  orderLookupAttempts.set(ip, attempt);
  if (orderLookupAttempts.size > 5000) {
    const oldestIp = orderLookupAttempts.keys().next().value;
    orderLookupAttempts.delete(oldestIp);
  }
  if (attempt.count <= ORDER_LOOKUP_LIMIT) return false;
  sendJson(response, 429, { error: "Too many order lookup attempts. Please try again later." }, {
    "Retry-After": String(Math.ceil((attempt.resetAt - now) / 1000))
  });
  return true;
}

function isAdminLoginBlocked(request, response) {
  const ip = getClientIp(request);
  const now = Date.now();
  const attempts = adminFailures.get(ip);
  if (attempts && attempts.blockedUntil > now) {
    rejectAdminAccess(response, 429, "Too many failed admin login attempts.", {
      "Retry-After": String(Math.ceil((attempts.blockedUntil - now) / 1000))
    });
    return true;
  }
  return false;
}

function recordFailedAdminLogin(request) {
  const ip = getClientIp(request);
  const now = Date.now();
  const attempts = adminFailures.get(ip);
  const count = (attempts && attempts.count || 0) + 1;
  adminFailures.set(ip, {
    count,
    blockedUntil: count >= ADMIN_FAILURE_LIMIT ? now + ADMIN_LOCKOUT_MS : 0
  });
}

function getAdminSessionId(request) {
  const cookiePrefix = `${ADMIN_SESSION_COOKIE}=`;
  for (const cookie of (request.headers.cookie || "").split(";")) {
    const trimmed = cookie.trim();
    if (trimmed.startsWith(cookiePrefix)) return trimmed.slice(cookiePrefix.length);
  }
  return "";
}

function requireAdminSession(request, response) {
  const sessionId = getAdminSessionId(request);
  const expiresAt = adminSessions.get(sessionId);
  if (!sessionId || !expiresAt || expiresAt <= Date.now()) {
    if (sessionId) adminSessions.delete(sessionId);
    rejectAdminAccess(response, 401, "Please sign in to view the admin dashboard.");
    return false;
  }
  return true;
}

function getCustomerSessionToken(request) {
  const cookiePrefix = `${CUSTOMER_SESSION_COOKIE}=`;
  for (const cookie of (request.headers.cookie || "").split(";")) {
    const trimmed = cookie.trim();
    if (trimmed.startsWith(cookiePrefix)) {
      const token = trimmed.slice(cookiePrefix.length);
      return token.length <= 128 ? token : "";
    }
  }
  return "";
}

function isLoopbackAddress(address) {
  return address === "::1" || address.startsWith("127.") || address.startsWith("::ffff:127.");
}

function isLoopbackRequest(request) {
  return isLoopbackAddress(request.socket.remoteAddress || "");
}

function hashCustomerSessionToken(token) {
  return crypto.createHash("sha256").update(token).digest();
}

function getDemoPurchaseToken(request) {
  const cookiePrefix = `${DEMO_PURCHASE_COOKIE}=`;
  for (const cookie of (request.headers.cookie || "").split(";")) {
    const trimmed = cookie.trim();
    if (trimmed.startsWith(cookiePrefix)) {
      const token = trimmed.slice(cookiePrefix.length);
      return token.length <= 128 ? token : "";
    }
  }
  return "";
}

function getDemoPurchaseCookie(request, token, maxAge) {
  const parts = [
    `${DEMO_PURCHASE_COOKIE}=${token}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${maxAge}`
  ];
  if (request.socket.encrypted) parts.push("Secure");
  return parts.join("; ");
}

function getPendingDemoPurchase(request) {
  const token = getDemoPurchaseToken(request);
  if (!token || !isLoopbackRequest(request)) return null;
  const key = hashCustomerSessionToken(token).toString("hex");
  const purchase = demoPendingEbookPurchases.get(key);
  if (!purchase) return null;
  if (purchase.expiresAt <= Date.now()) {
    demoPendingEbookPurchases.delete(key);
    return null;
  }
  return { key, purchase };
}

function claimPendingDemoPurchase(request, customerId) {
  const pending = getPendingDemoPurchase(request);
  if (!pending) return;
  for (const ebookId of pending.purchase.ebookIds) {
    demoEbookPurchases.add(getDemoEbookPurchaseKey(customerId, ebookId));
  }
  demoPendingEbookPurchases.delete(pending.key);
}

function getDemoCustomerSession(request, token) {
  if (!token || !isLoopbackRequest(request)) return null;
  const sessionKey = hashCustomerSessionToken(token).toString("hex");
  const session = demoCustomerSessions.get(sessionKey);
  if (!session) return null;
  if (session.expiresAt <= Date.now()) {
    demoCustomerSessions.delete(sessionKey);
    return null;
  }
  return session.customer;
}

function isDemoCustomerToken(token) {
  return token.startsWith(DEMO_CUSTOMER_SESSION_PREFIX);
}

function getDemoEbookPurchaseKey(customerId, ebookId) {
  return `${customerId}:${ebookId}`;
}

async function customerHasEbookAccess(customer, ebookId) {
  if (customer.id === DEMO_CUSTOMER.id) {
    return demoEbookPurchases.has(getDemoEbookPurchaseKey(customer.id, ebookId));
  }
  if (!databaseAvailable) return false;
  return store.hasEbookAccess(customer.id, ebookId);
}

function customerSessionCookie(request, token, maxAge) {
  const parts = [
    `${CUSTOMER_SESSION_COOKIE}=${token}`,
    "HttpOnly",
    "SameSite=Strict",
    "Path=/",
    `Max-Age=${maxAge}`
  ];
  if (request.socket.encrypted) parts.push("Secure");
  return parts.join("; ");
}

function deriveCustomerPassword(password, salt) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, CUSTOMER_PASSWORD_HASH_BYTES, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
}

function isCustomerLoginBlocked(request, response) {
  const attempts = customerLoginFailures.get(getClientIp(request));
  if (attempts && attempts.blockedUntil > Date.now()) {
    sendJson(response, 429, { error: "Too many sign-in attempts. Please try again later." }, {
      "Retry-After": String(Math.ceil((attempts.blockedUntil - Date.now()) / 1000))
    });
    return true;
  }
  return false;
}

function recordCustomerLoginFailure(request) {
  const ip = getClientIp(request);
  const attempts = customerLoginFailures.get(ip);
  const count = (attempts && attempts.count || 0) + 1;
  customerLoginFailures.set(ip, {
    count,
    blockedUntil: count >= CUSTOMER_LOGIN_FAILURE_LIMIT ? Date.now() + CUSTOMER_LOGIN_LOCKOUT_MS : 0
  });
}

function normalizeCustomerEmail(email) {
  if (typeof email !== "string") {
    throw Object.assign(new Error("Enter a valid email address."), { status: 400 });
  }
  const normalized = email.trim().toLowerCase();
  if (normalized.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
    throw Object.assign(new Error("Enter a valid email address."), { status: 400 });
  }
  return normalized;
}

function sendCustomerSession(request, response, customer, token, status) {
  const maxAge = Math.floor(CUSTOMER_SESSION_MS / 1000);
  return sendJson(response, status, {
    authenticated: true,
    account: { fullName: customer.fullName, email: customer.email }
  }, { "Set-Cookie": customerSessionCookie(request, token, maxAge) });
}

async function createCustomerSession(request, response, customer) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_MS);
  await store.replaceCustomerSession(hashCustomerSessionToken(token), customer.id, expiresAt);
  return sendCustomerSession(request, response, customer, token, 200);
}

function createDemoCustomerSession(request, response) {
  const token = `${DEMO_CUSTOMER_SESSION_PREFIX}${crypto.randomBytes(32).toString("base64url")}`;
  const sessionKey = hashCustomerSessionToken(token).toString("hex");
  claimPendingDemoPurchase(request, DEMO_CUSTOMER.id);
  demoCustomerSessions.set(sessionKey, {
    customer: DEMO_CUSTOMER,
    expiresAt: Date.now() + CUSTOMER_SESSION_MS
  });
  const cookies = [
    customerSessionCookie(request, token, Math.floor(CUSTOMER_SESSION_MS / 1000))
  ];
  if (getDemoPurchaseToken(request)) cookies.push(getDemoPurchaseCookie(request, "", 0));
  return sendJson(response, 200, {
    authenticated: true,
    account: { fullName: DEMO_CUSTOMER.fullName, email: DEMO_CUSTOMER.email }
  }, { "Set-Cookie": cookies.length === 1 ? cookies[0] : cookies });
}

async function loginAdmin(request, response) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
    return response.end();
  }
  if (!adminIsConfigured()) {
    return rejectAdminAccess(response, 503, "Admin access is disabled. Configure ADMIN_USERNAME and a 16-character ADMIN_PASSWORD.");
  }
  if (isAdminLoginBlocked(request, response)) return;

  try {
    const body = await readJson(request);
    const username = body && typeof body === "object" && !Array.isArray(body) ? body.username : "";
    const password = body && typeof body === "object" && !Array.isArray(body) ? body.password : "";
    const expectedUsername = process.env.ADMIN_USERNAME;
    const expectedPassword = process.env.ADMIN_PASSWORD;
    const usernameMatches = typeof username === "string" && username.length <= 128 &&
      matchesSecret(username, expectedUsername);
    const passwordMatches = typeof password === "string" && password.length <= 256 &&
      matchesSecret(password, expectedPassword);
    if (!usernameMatches || !passwordMatches) {
      recordFailedAdminLogin(request);
      return rejectAdminAccess(response, 401, "Username or password is incorrect.");
    }

    adminFailures.delete(getClientIp(request));
    const sessionId = crypto.randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + ADMIN_SESSION_MS;
    adminSessions.set(sessionId, expiresAt);
    const cookieParts = [
      `${ADMIN_SESSION_COOKIE}=${sessionId}`,
      "HttpOnly",
      "SameSite=Strict",
      "Path=/",
      `Max-Age=${Math.floor(ADMIN_SESSION_MS / 1000)}`
    ];
    if (request.socket.encrypted) cookieParts.push("Secure");
    return sendJson(response, 200, { authenticated: true }, { "Set-Cookie": cookieParts.join("; ") });
  } catch (error) {
    return rejectAdminAccess(response, error.status || 400, error.message || "Unable to sign in.");
  }
}

function logoutAdmin(request, response) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
    return response.end();
  }
  const sessionId = getAdminSessionId(request);
  if (sessionId) adminSessions.delete(sessionId);
  return sendJson(response, 200, { authenticated: false }, {
    "Set-Cookie": `${ADMIN_SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0`
  });
}

function csvCell(value) {
  let text = String(value == null ? "" : value);
  if (/^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

function sendCsv(response, filename, rows) {
  const csv = `\uFEFF${rows.map((row) => row.map(csvCell).join(",")).join("\r\n")}`;
  response.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  response.end(csv);
}

function sendSalesCsv(response, report) {
  const rows = [
    ["Book ID", "Book title", "Category", "Sale price (INR)", "MRP (INR)", "Units sold", "Gross sales (INR)"],
    ...report.products.map((product) => [
      product.id,
      product.title,
      product.category,
      product.price,
      product.mrp,
      product.unitsSold,
      product.revenuePaise / 100
    ])
  ];
  return sendCsv(response, "aaheli-sales-report.csv", rows);
}

function sendMonthlySalesCsv(response, report) {
  const rows = [
    ["Month", "Paid orders", "Books sold", "Gross sales (INR)"],
    ...report.months.map((month) => [
      month.month,
      month.paidOrderCount,
      month.unitsSold,
      month.revenuePaise / 100
    ])
  ];
  return sendCsv(response, "aaheli-monthly-sales.csv", rows);
}

async function handleAdmin(request, response, pathname) {
  if (pathname === "/admin" || pathname === "/admin.html" || pathname === "/admin/authors") {
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET", "Cache-Control": "no-store" });
      return response.end();
    }
    return serveStatic(response, "/admin.html");
  }
  if (pathname === "/api/admin/login") return loginAdmin(request, response);
  if (pathname === "/api/admin/logout") return logoutAdmin(request, response);
  if (!requireAdminSession(request, response)) return;
  if (pathname === "/api/admin/authors") {
    if (request.method === "GET") {
      try {
        const [profiles, catalogue] = await Promise.all([store.listAuthorProfiles(), store.listBooks()]);
        return sendJson(response, 200, {
          authors: profiles.map(publicAuthorProfile),
          catalogueAuthors: authorUtils.catalogueAuthors(catalogue).map((author) => author.name)
        });
      } catch (error) {
        console.error("Could not load admin author profiles:", error);
        return sendJson(response, 500, { error: "Unable to load author profiles." });
      }
    }
    if (request.method === "POST") {
      let uploadedImageFile = null;
      try {
        const body = await readJson(request, MAX_AUTHOR_PROFILE_BODY_BYTES);
        if (!body || typeof body !== "object" || Array.isArray(body) ||
            typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 191 ||
            /[\u0000-\u001f\u007f]/.test(body.name)) {
          return sendJson(response, 400, { error: "Enter an author name of 1 to 191 characters." });
        }
        const authorName = body.name.trim();
        const authorKey = authorUtils.normalizeAuthorName(authorName);
        if (!authorKey) return sendJson(response, 400, { error: "Enter a valid author name." });
        if (body.description !== undefined &&
            (typeof body.description !== "string" || body.description.length > 1000 ||
             /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(body.description))) {
          return sendJson(response, 400, { error: "Author description must be plain text of up to 1,000 characters." });
        }
        const description = body.description === undefined ? null : body.description.trim();

        const hasImageData = body.imageData !== undefined;
        const hasImageType = body.imageType !== undefined;
        if (hasImageData !== hasImageType) {
          return sendJson(response, 400, { error: "Choose a JPEG, PNG, or WebP portrait." });
        }
        let imageFile = null;
        if (hasImageData) {
          const imageType = authorImageTypes.get(body.imageType);
          if (!imageType || typeof body.imageData !== "string" ||
              body.imageData.length > Math.ceil(MAX_AUTHOR_IMAGE_BYTES * 4 / 3) + 4 ||
              !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.imageData)) {
            return sendJson(response, 400, { error: "Choose a valid JPEG, PNG, or WebP portrait no larger than 5 MB." });
          }
          const imageData = Buffer.from(body.imageData, "base64");
          if (!imageData.length || imageData.length > MAX_AUTHOR_IMAGE_BYTES ||
              imageData.toString("base64") !== body.imageData || !imageType.signature(imageData)) {
            return sendJson(response, 400, { error: "The selected portrait is invalid or exceeds 5 MB." });
          }
          uploadedImageFile = `profile-${authorUtils.getAuthorImageSlug(authorName)}-${crypto.randomBytes(8).toString("hex")}.${imageType.extension}`;
          await fs.promises.mkdir(AUTHOR_IMAGES_DIR, { recursive: true });
          const imagePath = path.resolve(AUTHOR_IMAGES_DIR, uploadedImageFile);
          if (!imagePath.startsWith(`${AUTHOR_IMAGES_DIR}${path.sep}`)) {
            return sendJson(response, 400, { error: "Invalid author image path." });
          }
          await fs.promises.writeFile(imagePath, imageData, { flag: "wx" });
          imageFile = uploadedImageFile;
        }

        const saved = await store.saveAuthorProfile(authorKey, authorName, description, imageFile);
        if (saved.previousImageFile !== saved.profile.imageFile) {
          await removeUploadedAuthorImage(saved.previousImageFile);
        }
        return sendJson(response, 200, { author: publicAuthorProfile(saved.profile) });
      } catch (error) {
        await removeUploadedAuthorImage(uploadedImageFile);
        if (error.status) return sendJson(response, error.status, { error: error.message });
        console.error("Could not save admin author profile:", error);
        return sendJson(response, 500, { error: "Unable to save the author profile." });
      }
    }
    if (request.method === "DELETE") {
      try {
        const deletedProfiles = await store.deleteAllAuthorProfiles();
        await Promise.all(deletedProfiles.map((profile) => removeUploadedAuthorImage(profile.imageFile)));
        return sendJson(response, 200, { deleted: deletedProfiles.length });
      } catch (error) {
        console.error("Could not clear admin author profiles:", error);
        return sendJson(response, 500, { error: "Unable to clear author profiles." });
      }
    }
    response.writeHead(405, { Allow: "GET, POST, DELETE", "Cache-Control": "no-store" });
    return response.end();
  }
  if (pathname === "/api/admin/ebooks") {
    if (request.method === "GET") {
      try {
        return sendJson(response, 200, { ebooks: await store.listEbooks() });
      } catch (error) {
        console.error("Could not load admin eBooks:", error);
        return sendJson(response, 500, { error: "Unable to load eBooks." });
      }
    }
    if (request.method === "POST") {
      try {
        const body = await readJson(request);
        if (!body || typeof body.id !== "string" || typeof body.fileName !== "string" ||
            !body.id.trim() || !body.fileName.trim() ||
            path.basename(body.fileName) !== body.fileName ||
            typeof body.title !== "object" || typeof body.author !== "object") {
          return sendJson(response, 400, { error: "Please provide a valid eBook ID, file name, title, and author." });
        }
        await fs.promises.mkdir(EBOOK_DIR, { recursive: true });
        const filePath = path.resolve(EBOOK_DIR, body.fileName);
        await fs.promises.stat(filePath);
        await store.saveEbook({
          id: body.id.trim(),
          bookId: typeof body.bookId === "string" ? body.bookId.trim() || null : null,
          title: body.title,
          author: body.author,
          coverImage: typeof body.coverImage === "string" ? body.coverImage : "",
          fileName: body.fileName
        });
        return sendJson(response, 201, { saved: true });
      } catch (error) {
        if (error.code === "ENOENT") {
          return sendJson(response, 400, { error: `PDF not found in the private folder: ${EBOOK_DIR}` });
        }
        console.error("Could not save eBook:", error);
        return sendJson(response, 500, { error: "Unable to save eBook." });
      }
    }
  }
  if (pathname === "/api/admin/orders") {
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET", "Cache-Control": "no-store" });
      return response.end();
    }
    try {
      return sendJson(response, 200, { orders: await store.getOrdersForAdmin() });
    } catch (error) {
      console.error("Could not load admin orders:", error);
      return sendJson(response, 500, { error: "Unable to load orders." });
    }
  }
  if (pathname === "/api/admin/contact-messages") {
    if (request.method !== "GET") {
      response.writeHead(405, { Allow: "GET", "Cache-Control": "no-store" });
      return response.end();
    }
    try {
      return sendJson(response, 200, { messages: await store.listContactMessages() });
    } catch (error) {
      console.error("Could not load admin contact messages:", error);
      return sendJson(response, 500, { error: "Unable to load contact messages." });
    }
  }
  if (pathname === "/api/admin/order-fulfillment") {
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
      return response.end();
    }
    try {
      const body = await readJson(request);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.orderId !== "string" || !body.orderId.trim() || body.orderId.length > 191 ||
          !FULFILLMENT_STATUSES.has(body.fulfillmentStatus)) {
        return sendJson(response, 400, { error: "Please choose a valid order and fulfilment status." });
      }
      const updated = await store.updateOrderFulfillmentStatus(body.orderId.trim(), body.fulfillmentStatus);
      if (!updated) return sendJson(response, 404, { error: "Only paid orders can be updated." });
      return sendJson(response, 200, { updated: true });
    } catch (error) {
      console.error("Could not update order fulfilment:", error);
      return sendJson(response, error.status || 500, {
        error: error.status ? error.message : "Unable to update order status."
      });
    }
  }
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET", "Cache-Control": "no-store" });
    return response.end();
  }
  if (pathname === "/api/admin/report") {
    try {
      return sendJson(response, 200, await store.getSalesReport());
    } catch (error) {
      console.error("Could not load admin sales report:", error);
      return sendJson(response, 500, { error: "Unable to load sales report." });
    }
  }
  if (pathname === "/api/admin/export.csv") {
    try {
      return sendSalesCsv(response, await store.getSalesReport());
    } catch (error) {
      console.error("Could not export admin sales report:", error);
      return sendJson(response, 500, { error: "Unable to export sales report." });
    }
  }
  if (pathname === "/api/admin/export-monthly.csv") {
    try {
      return sendMonthlySalesCsv(response, await store.getSalesReport());
    } catch (error) {
      console.error("Could not export monthly admin sales report:", error);
      return sendJson(response, 500, { error: "Unable to export monthly sales report." });
    }
  }
  if (pathname === "/api/admin/analytics") {
    try {
      return sendJson(response, 200, await store.getPageViewReport());
    } catch (error) {
      console.error("Could not load website analytics:", error);
      return sendJson(response, 500, { error: "Unable to load website analytics." });
    }
  }
  return sendJson(response, 404, { error: "Not found." });
}

async function handleOrderTracking(request, response) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
    return response.end();
  }
  if (isOrderLookupRateLimited(request, response)) return;
  try {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        typeof body.orderId !== "string" || !body.orderId.trim() || body.orderId.trim().length > 191) {
      return sendJson(response, 400, { error: "Enter a valid order ID." });
    }
    if (!databaseAvailable) {
      return sendJson(response, 503, { error: "Order tracking is temporarily unavailable. Please try again later." });
    }
    const order = await store.getOrderForTracking(body.orderId.trim());
    if (!order) {
      return sendJson(response, 404, { error: "We couldn't find an order with that ID." });
    }
    return sendJson(response, 200, {
      order: {
        id: order.id,
        paymentStatus: order.paymentStatus,
        fulfillmentStatus: order.fulfillmentStatus,
        createdAt: order.createdAt,
        paidAt: order.paidAt,
        items: order.items
      }
    });
  } catch (error) {
    console.error("Could not look up order:", error);
    return sendJson(response, error.status || 500, {
      error: error.status ? error.message : "Unable to look up this order."
    });
  }
}

function readJson(request, maxBodyBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bodyBytes = 0;
    let settled = false;
    request.on("data", (chunk) => {
      if (settled) return;
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bodyBytes += data.length;
      if (bodyBytes > maxBodyBytes) {
        settled = true;
        reject(Object.assign(new Error("Request body is too large."), { status: 413 }));
        request.resume();
        return;
      }
      chunks.push(data);
    });
    request.on("end", () => {
      if (settled) return;
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch {
        reject(Object.assign(new Error("Request body must be valid JSON."), { status: 400 }));
      }
    });
    request.on("error", (error) => {
      if (!settled) reject(error);
    });
  });
}

function calculateOrder(items, catalog = books) {
  if (!Array.isArray(items) || items.length === 0 || items.length > catalog.length) {
    throw Object.assign(new Error("Your cart is empty or invalid."), { status: 400 });
  }

  const quantities = new Map();
  for (const item of items) {
    if (!item || typeof item.id !== "string" || !Number.isInteger(item.quantity) ||
        item.quantity < 1 || item.quantity > 10) {
      throw Object.assign(new Error("A book or quantity in your cart is invalid."), { status: 400 });
    }
    quantities.set(item.id, (quantities.get(item.id) || 0) + item.quantity);
  }

  let total = 0;
  for (const [id, quantity] of quantities) {
    const book = catalog.find((entry) => entry.id === id);
    if (!book || quantity > 10) {
      throw Object.assign(new Error("A book or quantity in your cart is invalid."), { status: 400 });
    }
    total += book.price * quantity;
  }
  return { amount: total * 100, currency: "INR" };
}

function getOrderItems(items, catalog = books) {
  const quantities = new Map();
  for (const item of items) {
    quantities.set(item.id, (quantities.get(item.id) || 0) + item.quantity);
  }
  return [...quantities].map(([id, quantity]) => {
    const book = catalog.find((entry) => entry.id === id);
    return {
      id,
      title: book.title.en,
      quantity,
      unitPrice: book.price
    };
  });
}

function validateCustomerDetails(customer) {
  if (!customer || typeof customer !== "object" || Array.isArray(customer)) {
    throw Object.assign(new Error("Please enter your delivery details."), { status: 400 });
  }
  const fields = ["name", "email", "phone", "address", "city", "state", "pincode"];
  const values = {};
  for (const field of fields) {
    if (typeof customer[field] !== "string" || customer[field].trim().length === 0) {
      throw Object.assign(new Error("Please complete all delivery details."), { status: 400 });
    }
    values[field] = customer[field].trim();
  }
  if (values.name.length > 100 || values.email.length > 254 || values.address.length > 240 ||
      values.city.length > 100 || values.state.length > 100 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email) ||
      !/^[0-9+() -]{10,18}$/.test(values.phone) || !/^\d{6}$/.test(values.pincode)) {
    throw Object.assign(new Error("Please check your email, phone number, address, and six-digit PIN code."), { status: 400 });
  }
  values.phone = values.phone.replace(/[^\d+]/g, "");
  return values;
}

function verifyPaymentSignature(orderId, paymentId, signature, secret) {
  if (![orderId, paymentId, signature, secret].every((value) => typeof value === "string" && value.length)) {
    return false;
  }
  const expected = crypto.createHmac("sha256", secret).update(`${orderId}|${paymentId}`).digest();
  let supplied;
  try {
    supplied = Buffer.from(signature, "hex");
  } catch {
    return false;
  }
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected);
}

async function createRazorpayOrder(order, customer) {
  const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = process.env;
  if (!RAZORPAY_KEY_ID || !RAZORPAY_KEY_SECRET) {
    throw Object.assign(
      new Error("Online payment is not configured yet. Please contact the publisher."),
      { status: 503 }
    );
  }

  const credentials = Buffer.from(`${RAZORPAY_KEY_ID}:${RAZORPAY_KEY_SECRET}`).toString("base64");
  let result;
  try {
    const response = await fetch("https://api.razorpay.com/v1/orders", {
      method: "POST",
      headers: {
        Authorization: `Basic ${credentials}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        amount: order.amount,
        currency: order.currency,
        receipt: `aheli_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`,
        notes: {
          customer_name: customer.name,
          customer_email: customer.email,
          customer_phone: customer.phone,
          delivery_address: customer.address,
          delivery_city: customer.city,
          delivery_state: customer.state,
          delivery_pincode: customer.pincode
        }
      })
    });
    result = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error("Razorpay could not create the payment order."), { status: 502 });
    }
  } catch (error) {
    if (error.status) throw error;
    throw Object.assign(new Error("Could not reach Razorpay. Please try again."), { status: 502 });
  }

  return {
    id: result.id,
    amount: result.amount,
    currency: result.currency,
    key: RAZORPAY_KEY_ID
  };
}

async function registerCustomer(request, response) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
    return response.end();
  }
  if (!databaseAvailable) {
    return sendJson(response, 503, { error: "Registration is unavailable in local demo mode. Use the demo sign-in instead." });
  }

  try {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return sendJson(response, 400, { error: "Enter your name, email, and password." });
    }
    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
    if (!fullName || fullName.length > 100) {
      return sendJson(response, 400, { error: "Enter a name of 1 to 100 characters." });
    }
    const email = normalizeCustomerEmail(body.email);
    if (typeof body.password !== "string" || body.password.length < 8 || body.password.length > 128) {
      return sendJson(response, 400, { error: "Password must be between 8 and 128 characters." });
    }

    const salt = crypto.randomBytes(CUSTOMER_PASSWORD_SALT_BYTES);
    const passwordHash = await deriveCustomerPassword(body.password, salt);
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_MS);
    let customer;
    try {
      customer = await store.createCustomerAccount(
        fullName, email, salt, passwordHash, hashCustomerSessionToken(token), expiresAt
      );
    } catch (error) {
      if (error.code === "23505") {
        return sendJson(response, 409, { error: "An account with this email already exists. Please sign in instead." });
      }
      throw error;
    }
    return sendCustomerSession(request, response, customer, token, 201);
  } catch (error) {
    if (!error.status || error.status >= 500) console.error("Could not register customer:", error);
    return sendJson(response, error.status || 500, {
      error: error.status ? error.message : "Unable to create your account. Please try again."
    });
  }
}

async function loginCustomer(request, response) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
    return response.end();
  }
  if (isCustomerLoginBlocked(request, response)) return;
  if (!databaseAvailable && !isLoopbackRequest(request)) {
    return sendJson(response, 503, { error: "Customer accounts are unavailable until the database connection is restored." });
  }

  try {
    const body = await readJson(request);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return sendJson(response, 400, { error: "Enter your email and password." });
    }
    const email = normalizeCustomerEmail(body.email);
    if (typeof body.password !== "string" || !body.password || body.password.length > 128) {
      return sendJson(response, 400, { error: "Enter a valid password." });
    }

    if (!databaseAvailable) {
      if (!matchesSecret(email, DEMO_CUSTOMER_EMAIL) ||
          !matchesSecret(body.password, DEMO_CUSTOMER_PASSWORD)) {
        recordCustomerLoginFailure(request);
        return sendJson(response, 401, { error: "Email or password is incorrect." });
      }
      customerLoginFailures.delete(getClientIp(request));
      return createDemoCustomerSession(request, response);
    }

    const customer = await store.getCustomerByEmail(email);
    const salt = customer ? customer.passwordSalt : CUSTOMER_DUMMY_SALT;
    const passwordHash = await deriveCustomerPassword(body.password, salt);
    const passwordMatches = crypto.timingSafeEqual(
      passwordHash,
      customer ? customer.passwordHash : CUSTOMER_DUMMY_HASH
    );
    if (!customer || !passwordMatches) {
      recordCustomerLoginFailure(request);
      return sendJson(response, 401, { error: "Email or password is incorrect." });
    }

    customerLoginFailures.delete(getClientIp(request));
    return await createCustomerSession(request, response, customer);
  } catch (error) {
    if (!error.status || error.status >= 500) console.error("Could not sign in customer:", error);
    return sendJson(response, error.status || 500, {
      error: error.status ? error.message : "Unable to sign in. Please try again."
    });
  }
}

async function getCustomerAccount(request, response) {
  if (request.method !== "GET") {
    response.writeHead(405, { Allow: "GET", "Cache-Control": "no-store" });
    return response.end();
  }
  const token = getCustomerSessionToken(request);
  if (!token) return sendJson(response, 200, { authenticated: false, account: null });
  const demoCustomer = getDemoCustomerSession(request, token);
  if (demoCustomer) {
    return sendJson(response, 200, {
      authenticated: true,
      account: { fullName: demoCustomer.fullName, email: demoCustomer.email }
    });
  }
  if (!databaseAvailable) {
    if (isLoopbackRequest(request) && isDemoCustomerToken(token)) {
      return sendJson(response, 200, { authenticated: false, account: null }, {
        "Set-Cookie": customerSessionCookie(request, "", 0)
      });
    }
    return sendJson(response, 503, { error: "Customer accounts are unavailable until the database connection is restored." });
  }

  try {
    const account = await store.getCustomerSession(hashCustomerSessionToken(token));
    if (!account) {
      return sendJson(response, 200, { authenticated: false, account: null }, {
        "Set-Cookie": customerSessionCookie(request, "", 0)
      });
    }
    return sendJson(response, 200, { authenticated: true, account });
  } catch (error) {
    console.error("Could not load customer account:", error);
    return sendJson(response, 500, { error: "Unable to load your account." });
  }
}

async function logoutCustomer(request, response) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
    return response.end();
  }
  const token = getCustomerSessionToken(request);
  const demoSessionKey = token && isLoopbackRequest(request)
    ? hashCustomerSessionToken(token).toString("hex")
    : "";
  if (demoSessionKey && demoCustomerSessions.has(demoSessionKey)) {
    demoCustomerSessions.delete(demoSessionKey);
    return sendJson(response, 200, { authenticated: false }, {
      "Set-Cookie": customerSessionCookie(request, "", 0)
    });
  }
  if (token && !databaseAvailable) {
    if (isLoopbackRequest(request) && isDemoCustomerToken(token)) {
      return sendJson(response, 200, { authenticated: false }, {
        "Set-Cookie": customerSessionCookie(request, "", 0)
      });
    }
    return sendJson(response, 503, { error: "Could not end the session because the database is unavailable." });
  }
  try {
    if (token) await store.deleteCustomerSession(hashCustomerSessionToken(token));
    return sendJson(response, 200, { authenticated: false }, {
      "Set-Cookie": customerSessionCookie(request, "", 0)
    });
  } catch (error) {
    console.error("Could not sign out customer:", error);
    return sendJson(response, 500, { error: "Unable to sign out. Please try again." });
  }
}

function getPublicBaseUrl(request) {
  if (PUBLIC_BASE_URL) return PUBLIC_BASE_URL;
  const forwardedProto = request.headers["x-forwarded-proto"];
  const protocol = typeof forwardedProto === "string" ? forwardedProto.split(",")[0].trim() : "http";
  const host = request.headers["x-forwarded-host"] || request.headers.host;
  return host ? `${protocol}://${host}` : "";
}

function safeOAuthReturnPath(value) {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\")
    ? value
    : "/";
}

function createOAuthState(request, returnTo) {
  const state = crypto.randomBytes(32).toString("base64url");
  oauthStates.set(state, {
    expiresAt: Date.now() + 10 * 60 * 1000,
    returnTo: safeOAuthReturnPath(returnTo)
  });
  return state;
}

function consumeOAuthState(state) {
  if (typeof state !== "string") return null;
  const entry = oauthStates.get(state);
  oauthStates.delete(state);
  if (!entry || entry.expiresAt < Date.now()) return null;
  return entry;
}

async function startSocialLogin(request, response, provider) {
  if (provider === "google" && (!GOOGLE_CLIENT_ID || !GOOGLE_CLIENT_SECRET)) {
    return sendJson(response, 503, { error: "Google sign-in is not configured yet." });
  }
  if (provider === "facebook" && (!FACEBOOK_APP_ID || !FACEBOOK_APP_SECRET)) {
    return sendJson(response, 503, { error: "Facebook sign-in is not configured yet." });
  }
  const baseUrl = getPublicBaseUrl(request);
  if (!baseUrl) return sendJson(response, 500, { error: "Unable to determine the sign-in callback URL." });
  const requestUrl = new URL(request.url, baseUrl);
  const state = createOAuthState(request, requestUrl.searchParams.get("returnTo"));
  let authorizationUrl;
  if (provider === "google") {
    const callbackUrl = `${baseUrl}/api/account/oauth/google/callback`;
    authorizationUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    authorizationUrl.searchParams.set("client_id", GOOGLE_CLIENT_ID);
    authorizationUrl.searchParams.set("redirect_uri", callbackUrl);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("scope", "openid email profile");
    authorizationUrl.searchParams.set("state", state);
  } else {
    const callbackUrl = `${baseUrl}/api/account/oauth/facebook/callback`;
    authorizationUrl = new URL("https://www.facebook.com/v20.0/dialog/oauth");
    authorizationUrl.searchParams.set("client_id", FACEBOOK_APP_ID);
    authorizationUrl.searchParams.set("redirect_uri", callbackUrl);
    authorizationUrl.searchParams.set("response_type", "code");
    authorizationUrl.searchParams.set("scope", "email public_profile");
    authorizationUrl.searchParams.set("state", state);
  }
  response.writeHead(302, { Location: authorizationUrl.toString(), "Cache-Control": "no-store" });
  return response.end();
}

async function completeGoogleLogin(request, response) {
  const callbackUrl = new URL(request.url, getPublicBaseUrl(request));
  const stateEntry = consumeOAuthState(callbackUrl.searchParams.get("state"));
  if (!stateEntry) return sendJson(response, 400, { error: "The sign-in request has expired. Please try again." });
  const code = callbackUrl.searchParams.get("code");
  if (!code) return sendJson(response, 400, { error: "Google did not return an authorization code." });
  try {
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: GOOGLE_CLIENT_ID,
        client_secret: GOOGLE_CLIENT_SECRET,
        redirect_uri: `${getPublicBaseUrl(request)}/api/account/oauth/google/callback`,
        grant_type: "authorization_code"
      })
    });
    const tokenResult = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenResult.access_token) throw new Error("Google could not authorize this sign-in.");
    const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokenResult.access_token}` }
    });
    const profile = await profileResponse.json();
    if (!profileResponse.ok || !profile.sub || !profile.email) throw new Error("Google account details could not be read.");
    await finishSocialLogin(request, response, "google", profile.sub, profile.name || "Google Reader", normalizeCustomerEmail(profile.email), stateEntry.returnTo);
  } catch (error) {
    console.error("Could not complete Google sign-in:", error);
    return sendJson(response, 502, { error: "Unable to sign in with Google. Please try again." });
  }
}

async function completeFacebookLogin(request, response) {
  const callbackUrl = new URL(request.url, getPublicBaseUrl(request));
  const stateEntry = consumeOAuthState(callbackUrl.searchParams.get("state"));
  if (!stateEntry) return sendJson(response, 400, { error: "The sign-in request has expired. Please try again." });
  const code = callbackUrl.searchParams.get("code");
  if (!code) return sendJson(response, 400, { error: "Facebook did not return an authorization code." });
  try {
    const callbackUri = `${getPublicBaseUrl(request)}/api/account/oauth/facebook/callback`;
    const tokenUrl = new URL("https://graph.facebook.com/v20.0/oauth/access_token");
    tokenUrl.searchParams.set("client_id", FACEBOOK_APP_ID);
    tokenUrl.searchParams.set("client_secret", FACEBOOK_APP_SECRET);
    tokenUrl.searchParams.set("redirect_uri", callbackUri);
    tokenUrl.searchParams.set("code", code);
    const tokenResponse = await fetch(tokenUrl);
    const tokenResult = await tokenResponse.json();
    if (!tokenResponse.ok || !tokenResult.access_token) throw new Error("Facebook could not authorize this sign-in.");
    const profileUrl = new URL("https://graph.facebook.com/v20.0/me");
    profileUrl.searchParams.set("fields", "id,name,email");
    profileUrl.searchParams.set("access_token", tokenResult.access_token);
    const profileResponse = await fetch(profileUrl);
    const profile = await profileResponse.json();
    if (!profileResponse.ok || !profile.id || !profile.email) throw new Error("Facebook account email could not be read.");
    await finishSocialLogin(request, response, "facebook", profile.id, profile.name || "Facebook Reader", normalizeCustomerEmail(profile.email), stateEntry.returnTo);
  } catch (error) {
    console.error("Could not complete Facebook sign-in:", error);
    return sendJson(response, 502, { error: "Unable to sign in with Facebook. Please try again." });
  }
}

async function finishSocialLogin(request, response, provider, providerSubject, fullName, email, returnTo) {
  if (!databaseAvailable) {
    return sendJson(response, 503, { error: "Social sign-in is unavailable until the database connection is restored." });
  }
  try {
    const token = crypto.randomBytes(32).toString("base64url");
    const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_MS);
    const customer = await store.upsertSocialCustomer(
      provider,
      providerSubject,
      fullName,
      email,
      hashCustomerSessionToken(token),
      expiresAt
    );
    const maxAge = Math.floor(CUSTOMER_SESSION_MS / 1000);
    response.writeHead(302, {
      Location: safeOAuthReturnPath(returnTo),
      "Set-Cookie": customerSessionCookie(request, token, maxAge),
      "Cache-Control": "no-store"
    });
    return response.end();
  } catch (error) {
    console.error(`Could not create ${provider} customer session:`, error);
    return sendJson(response, 500, { error: "Unable to finish social sign-in. Please try again." });
  }
}

async function handleCustomerApi(request, response, pathname) {
  if (pathname === "/api/account/register") return registerCustomer(request, response);
  if (pathname === "/api/account/login") return loginCustomer(request, response);
  if (pathname === "/api/account/oauth/google/start") return startSocialLogin(request, response, "google");
  if (pathname === "/api/account/oauth/google/callback") return completeGoogleLogin(request, response);
  if (pathname === "/api/account/oauth/facebook/start") return startSocialLogin(request, response, "facebook");
  if (pathname === "/api/account/oauth/facebook/callback") return completeFacebookLogin(request, response);
  if (pathname === "/api/account") return getCustomerAccount(request, response);
  if (pathname === "/api/account/logout") return logoutCustomer(request, response);
  return sendJson(response, 404, { error: "Not found." });
}

async function getAuthenticatedCustomer(request) {
  const token = getCustomerSessionToken(request);
  if (!token) return null;
  const demoCustomer = getDemoCustomerSession(request, token);
  if (demoCustomer) return demoCustomer;
  if (!databaseAvailable) return null;
  return store.getCustomerSession(hashCustomerSessionToken(token));
}

async function handleEbookToken(request, response, ebookId) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
    return response.end();
  }
  const customer = await getAuthenticatedCustomer(request);
  if (!customer) return sendJson(response, 401, { error: "Please sign in to open this eBook." });
  if (!await customerHasEbookAccess(customer, ebookId)) {
    return sendJson(response, 403, { error: "This eBook is not available in your account." });
  }
  const ebook = databaseAvailable
    ? await store.getEbook(ebookId)
    : ebookId === sampleEbook.id ? sampleEbook : null;
  if (!ebook) return sendJson(response, 404, { error: "eBook not found." });
  const token = crypto.randomBytes(32).toString("base64url");
  ebookTokens.set(token, {
    customerId: customer.id,
    ebookId,
    expiresAt: Date.now() + EBOOK_TOKEN_MS
  });
  return sendJson(response, 200, {
    token,
    readerUrl: `/ebooks.html#ebook=${encodeURIComponent(ebookId)}&token=${encodeURIComponent(token)}`
  });
}

async function handleDemoEbookPurchase(request, response, ebookId) {
  if (request.method !== "POST") {
    response.writeHead(405, { Allow: "POST", "Cache-Control": "no-store" });
    return response.end();
  }
  if (!isLoopbackRequest(request) || databaseAvailable) {
    return sendJson(response, 403, { error: "Demo purchases are only available on this computer when the database is offline." });
  }
  if (ebookId !== sampleEbook.id) return sendJson(response, 404, { error: "eBook not found." });
  const customer = await getAuthenticatedCustomer(request);
  if (customer && customer.id === DEMO_CUSTOMER.id) {
    demoEbookPurchases.add(getDemoEbookPurchaseKey(customer.id, ebookId));
    return sendJson(response, 200, { purchased: true, demo: true, requiresSignIn: false });
  }

  let pending = getPendingDemoPurchase(request);
  let purchaseToken = getDemoPurchaseToken(request);
  if (!pending) {
    purchaseToken = crypto.randomBytes(32).toString("base64url");
    const key = hashCustomerSessionToken(purchaseToken).toString("hex");
    const purchase = { ebookIds: new Set(), expiresAt: Date.now() + DEMO_PURCHASE_SESSION_MS };
    demoPendingEbookPurchases.set(key, purchase);
    pending = { key, purchase };
  }
  pending.purchase.ebookIds.add(ebookId);
  const cookie = getDemoPurchaseCookie(
    request, purchaseToken, Math.floor(DEMO_PURCHASE_SESSION_MS / 1000)
  );
  return sendJson(response, 200, { purchased: true, demo: true, requiresSignIn: true }, {
    "Set-Cookie": cookie
  });
}

async function serveProtectedEbook(request, response, ebookId, token) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405, { Allow: "GET, HEAD", "Cache-Control": "no-store" });
    return response.end();
  }
  const entry = ebookTokens.get(token);
  if (!entry || entry.ebookId !== ebookId || entry.expiresAt <= Date.now()) {
    if (entry) ebookTokens.delete(token);
    return sendJson(response, 403, { error: "This eBook session has expired." });
  }
  const customer = await getAuthenticatedCustomer(request);
  if (!customer || customer.id !== entry.customerId) {
    return sendJson(response, 403, { error: "This eBook session is not valid." });
  }
  if (!await customerHasEbookAccess(customer, ebookId)) {
    return sendJson(response, 403, { error: "eBook access was revoked." });
  }
  const ebook = databaseAvailable
    ? await store.getEbook(ebookId)
    : ebookId === sampleEbook.id ? sampleEbook : null;
  if (!ebook) return sendJson(response, 404, { error: "eBook not found." });
  if (path.basename(ebook.fileName) !== ebook.fileName) {
    return sendJson(response, 400, { error: "Invalid eBook file name." });
  }
  const filePath = path.resolve(EBOOK_DIR, ebook.fileName);
  if (!filePath.startsWith(`${EBOOK_DIR}${path.sep}`)) {
    return sendJson(response, 403, { error: "eBook file is outside the private folder." });
  }
  let stat;
  try {
    stat = await fs.promises.stat(filePath);
  } catch {
    return sendJson(response, 404, { error: "eBook file is not installed." });
  }
  if (!stat.isFile()) return sendJson(response, 404, { error: "eBook file is not available." });

  const range = request.headers.range;
  let start = 0;
  let end = stat.size - 1;
  let statusCode = 200;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      start = match[1] ? Number(match[1]) : 0;
      end = match[2] ? Number(match[2]) : stat.size - 1;
      if (start > end || end >= stat.size) {
        response.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
        return response.end();
      }
      statusCode = 206;
    }
  }
  const responseHeaders = {
    "Content-Type": "application/pdf",
    "Content-Length": end - start + 1,
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, no-store, no-cache, max-age=0",
    "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer"
  };
  if (statusCode === 206) responseHeaders["Content-Range"] = `bytes ${start}-${end}/${stat.size}`;
  response.writeHead(statusCode, responseHeaders);
  if (request.method === "HEAD") return response.end();
  const stream = fs.createReadStream(filePath, { start, end });
  stream.on("error", (error) => {
    console.error("Could not stream eBook:", error);
    if (!response.headersSent) sendJson(response, 500, { error: "Unable to open eBook." });
    else response.destroy(error);
  });
  return stream.pipe(response);
}

async function handleApi(request, response, pathname) {
  if (pathname === "/api/account" || pathname.startsWith("/api/account/")) {
    return handleCustomerApi(request, response, pathname);
  }
  if (pathname === "/api/order-tracking") return handleOrderTracking(request, response);

  const bookLikeMatch = pathname.match(/^\/api\/books\/([^/]+)\/like$/);
  if (bookLikeMatch) {
    if (request.method !== "POST" && request.method !== "DELETE") {
      response.writeHead(405, { Allow: "POST, DELETE", "Cache-Control": "no-store" });
      return response.end();
    }
    const customer = await getAuthenticatedCustomer(request);
    if (!customer) return sendJson(response, 401, { error: "Please sign in to like books." });
    if (!databaseAvailable) {
      return sendJson(response, 503, { error: "Book likes are temporarily unavailable. Please try again later." });
    }
    let bookId;
    try {
      bookId = decodeURIComponent(bookLikeMatch[1]);
    } catch {
      return sendJson(response, 400, { error: "Invalid book ID." });
    }
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,190}$/.test(bookId)) {
      return sendJson(response, 400, { error: "Invalid book ID." });
    }
    try {
      if (!await store.getBook(bookId)) return sendJson(response, 404, { error: "Book not found." });
      if (request.method === "POST") await store.addBookLike(bookId, customer.id);
      else await store.removeBookLike(bookId, customer.id);
      const summary = await store.getBookLikeSummary(bookId, customer.id);
      return sendJson(response, 200, {
        likeCount: summary.likeCount,
        likedByCurrentUser: summary.likedByCurrentUser
      });
    } catch (error) {
      console.error("Could not update book like:", error);
      return sendJson(response, 500, { error: "Unable to update this book like." });
    }
  }

  if (request.method === "GET" && pathname === "/api/books") {
    try {
      const customer = await getAuthenticatedCustomer(request);
      const catalogue = await store.listBooks();
      const summaries = await store.getBookLikeSummaries(customer ? customer.id : null);
      const likesByBook = new Map(summaries.map((summary) => [summary.bookId, summary]));
      const authorProfiles = await store.listAuthorProfiles();
      return sendJson(response, 200, {
        books: catalogue.map((book) => ({
          ...book,
          likeCount: likesByBook.get(book.id).likeCount,
          likedByCurrentUser: likesByBook.get(book.id).likedByCurrentUser
        })),
        authorProfiles: authorProfiles.map(publicAuthorProfile),
        likesAvailable: true
      });
    } catch (error) {
      console.error("Could not load catalogue:", error);
      return sendJson(response, 200, {
        books: seedBooks.map((book) => ({ ...book, likeCount: 0, likedByCurrentUser: false })),
        authorProfiles: [],
        likesAvailable: false
      });
    }
  }

  if (request.method === "GET" && pathname === "/api/ebooks") {
    if (!databaseAvailable) {
      const customer = await getAuthenticatedCustomer(request);
      const pendingPurchase = customer ? null : getPendingDemoPurchase(request);
      return sendJson(response, 200, {
        demoMode: true,
        ebooks: [{
          ...sampleEbook,
          purchased: Boolean(customer && demoEbookPurchases.has(
            getDemoEbookPurchaseKey(customer.id, sampleEbook.id)
          )),
          pendingPurchase: Boolean(
            pendingPurchase && pendingPurchase.purchase.ebookIds.has(sampleEbook.id)
          )
        }]
      });
    }
    try {
      const customer = await getAuthenticatedCustomer(request);
      if (customer && customer.id === DEMO_CUSTOMER.id) {
        return sendJson(response, 200, {
          demoMode: true,
          ebooks: [{
            ...sampleEbook,
            purchased: demoEbookPurchases.has(getDemoEbookPurchaseKey(customer.id, sampleEbook.id)),
            pendingPurchase: false
          }]
        });
      }
      const ebooks = await store.listEbooks(customer ? customer.id : null);
      return sendJson(response, 200, { demoMode: false, ebooks });
    } catch (error) {
      console.error("Could not load eBooks:", error);
      return sendJson(response, 503, { error: "eBooks are temporarily unavailable." });
    }
  }
  const demoPurchaseMatch = pathname.match(/^\/api\/ebooks\/([^/]+)\/demo-purchase$/);
  if (demoPurchaseMatch) {
    return handleDemoEbookPurchase(request, response, decodeURIComponent(demoPurchaseMatch[1]));
  }
  const ebookTokenMatch = pathname.match(/^\/api\/ebooks\/([^/]+)\/read-token$/);
  if (ebookTokenMatch) {
    return handleEbookToken(request, response, decodeURIComponent(ebookTokenMatch[1]));
  }
  const ebookFileMatch = pathname.match(/^\/api\/ebooks\/([^/]+)\/file$/);
  if (ebookFileMatch) {
    return serveProtectedEbook(
      request,
      response,
      decodeURIComponent(ebookFileMatch[1]),
      new URL(request.url, `http://${request.headers.host || "localhost"}`).searchParams.get("token") || ""
    );
  }

  if (request.method === "POST" && pathname === "/api/create-order") {
    try {
      const body = await readJson(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(response, 400, { error: "Please provide a valid cart and delivery details." });
      }
      const catalog = await store.listBooks().catch((error) => {
        console.error("Could not load catalogue from PostgreSQL; using the seed catalogue:", error);
        return seedBooks;
      });
      const order = calculateOrder(body.items, catalog);
      const customer = validateCustomerDetails(body.customer);
      const razorpayOrder = await createRazorpayOrder(order, customer);
      await store.saveOrder(razorpayOrder, customer, getOrderItems(body.items, catalog)).catch((error) => {
        console.error("Could not save order to PostgreSQL:", error);
      });
      return sendJson(response, 200, razorpayOrder);
    } catch (error) {
      if (!error.status || error.status >= 500) console.error("Could not create or save payment order:", error);
      return sendJson(response, error.status || 500, {
        error: error.status ? error.message : "Unable to create payment order."
      });
    }
  }

  if (request.method === "POST" && pathname === "/api/book-requests") {
    try {
      const body = await readJson(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(response, 400, { error: "Please enter a book title and a valid contact." });
      }
      if (typeof body.title !== "string" || typeof body.contact !== "string" ||
          !body.title.trim() || body.title.trim().length > 160 ||
          !body.contact.trim() || body.contact.trim().length > 120) {
        return sendJson(response, 400, { error: "Please enter a book title and a valid contact." });
      }
      let savedRequest;
      try {
        savedRequest = await store.saveBookRequest(body.title.trim(), body.contact.trim());
      } catch (error) {
        console.error("Could not save book request to PostgreSQL; keeping it in memory:", error);
        savedRequest = {
          id: fallbackBookRequests.length + 1,
          title: body.title.trim(),
          contact: body.contact.trim()
        };
        fallbackBookRequests.push(savedRequest);
      }
      return sendJson(response, 201, { requestId: savedRequest.id, saved: true });
    } catch (error) {
      if (!error.status || error.status >= 500) console.error("Could not save book request:", error);
      return sendJson(response, error.status || 500, {
        error: error.status ? error.message : "Unable to save your book request."
      });
    }
  }

  if (request.method === "POST" && pathname === "/api/contact-messages") {
    try {
      const body = await readJson(request);
      if (!body || typeof body !== "object" || Array.isArray(body) ||
          typeof body.firstName !== "string" || !body.firstName.trim() || body.firstName.trim().length > 100 ||
          typeof body.lastName !== "string" || !body.lastName.trim() || body.lastName.trim().length > 100 ||
          typeof body.email !== "string" || typeof body.phone !== "string" ||
          typeof body.queryRelated !== "string" || !CONTACT_QUERY_TYPES.has(body.queryRelated) ||
          typeof body.description !== "string" || !body.description.trim() || body.description.trim().length > 5000) {
        return sendJson(response, 400, { error: "Please complete all contact fields with valid details." });
      }
      const email = normalizeCustomerEmail(body.email);
      const phone = body.phone.trim();
      const phoneDigits = phone.replace(/\D/g, "");
      if (phone.length > 32 || !/^[0-9+().\s-]+$/.test(phone) ||
          phoneDigits.length < 7 || phoneDigits.length > 15) {
        return sendJson(response, 400, { error: "Enter a valid phone number." });
      }
      if (!databaseAvailable) {
        return sendJson(response, 503, { error: "The contact form is temporarily unavailable. Please try again later." });
      }
      const savedMessage = await store.saveContactMessage({
        firstName: body.firstName.trim(),
        lastName: body.lastName.trim(),
        email,
        phone,
        queryRelated: body.queryRelated,
        description: body.description.trim()
      });
      return sendJson(response, 201, { saved: true, messageId: savedMessage.id });
    } catch (error) {
      if (!error.status || error.status >= 500) console.error("Could not save contact message:", error);
      return sendJson(response, error.status || 500, {
        error: error.status ? error.message : "Unable to save your message."
      });
    }
  }

  if (request.method === "POST" && pathname === "/api/verify-payment") {
    try {
      const body = await readJson(request);
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        return sendJson(response, 400, { error: "Payment verification details are invalid." });
      }
      if (!await store.getOrder(body.order_id)) {
        return sendJson(response, 400, { error: "Payment order was not found." });
      }
      const verified = verifyPaymentSignature(
        body.order_id,
        body.razorpay_payment_id,
        body.razorpay_signature,
        process.env.RAZORPAY_KEY_SECRET
      );
      if (!verified) return sendJson(response, 400, { error: "Payment verification failed." });
      if (!await store.markOrderPaid(body.order_id, body.razorpay_payment_id)) {
        return sendJson(response, 400, { error: "Payment could not be associated with this order." });
      }
      const customer = await getAuthenticatedCustomer(request);
      if (customer) {
        await store.grantEbookAccessForOrder(customer.id, body.order_id);
      }
      return sendJson(response, 200, { verified: true });
    } catch (error) {
      console.error("Could not verify or save payment status:", error);
      return sendJson(response, error.status || 500, {
        error: error.status ? error.message : "Unable to verify payment."
      });
    }
  }

  return sendJson(response, 404, { error: "Not found." });
}

function serveStatic(response, pathname, trackPageView = false) {
  const requestedPath = pathname === "/" ? "/index.html" :
    pathname === "/contact" ? "/contact.html" : pathname;
  if (requestedPath === "/private-ebooks" || requestedPath.startsWith("/private-ebooks/")) {
    response.writeHead(403, { "Cache-Control": "no-store" });
    return response.end("Forbidden");
  }
  const filePath = path.resolve(ROOT, `.${requestedPath}`);
  if (!filePath.startsWith(`${ROOT}${path.sep}`)) {
    response.writeHead(403);
    return response.end("Forbidden");
  }

  fs.readFile(filePath, (error, contents) => {
    if (error) {
      response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      return response.end("Not found");
    }
    response.writeHead(200, {
      "Content-Type": mimeTypes[path.extname(filePath)] || "application/octet-stream",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin"
    });
    if (trackPageView && databaseAvailable && requestedPath.length <= 128 &&
        path.extname(filePath).toLowerCase() === ".html") {
      const pagePath = pathname === "/" || pathname === "/index.html" ? "/" : pathname;
      store.recordPageView(pagePath).catch((trackError) => {
        console.error("Could not record website page view:", trackError);
      });
    }
    response.end(contents);
  });
}

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, `http://${request.headers.host || "localhost"}`).pathname;
  try {
    let handling;
    if (pathname === "/admin" || pathname === "/admin.html" ||
        pathname === "/admin/authors" || pathname.startsWith("/api/admin/")) {
      handling = handleAdmin(request, response, pathname);
    } else if (pathname.startsWith("/api/")) {
      handling = handleApi(request, response, pathname);
    } else if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405, { Allow: "GET, HEAD" });
      return response.end();
    } else {
      const acceptsHtml = (request.headers.accept || "").includes("text/html");
      const isPublicPage = pathname !== "/admin" && pathname !== "/admin.html" && !pathname.startsWith("/api/");
      handling = serveStatic(response, pathname, request.method === "GET" && acceptsHtml && isPublicPage);
    }
    Promise.resolve(handling).catch((error) => {
      console.error("Unhandled request error:", error);
      if (!response.headersSent) sendJson(response, 500, { error: "Unable to complete the request." });
      else response.destroy(error);
    });
  } catch (error) {
    console.error("Unhandled request error:", error);
    if (!response.headersSent) sendJson(response, 500, { error: "Unable to complete the request." });
    else response.destroy(error);
  }
});

if (require.main === module) {
  store.initialize().then(() => {
    databaseAvailable = true;
    server.listen(PORT, () => {
      console.log(`Aaheli Publishers storefront is running at http://localhost:${PORT}`);
    });
  }).catch((error) => {
    databaseAvailable = false;
    console.error("Could not initialize the PostgreSQL database; serving the built-in catalogue:", error);
    server.listen(PORT, () => {
      console.log(`Aaheli Publishers storefront is running at http://localhost:${PORT} (seed catalogue mode)`);
    });
  });
}

module.exports = {
  books, calculateOrder, validateCustomerDetails, verifyPaymentSignature, isLoopbackAddress, server, store
};
