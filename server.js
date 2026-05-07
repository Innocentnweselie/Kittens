require("dotenv").config({ quiet: true });

const express = require("express");
const mongoose = require("mongoose");
const multer = require("multer");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { name: APP_NAME, version: APP_VERSION } = require("./package.json");
const mongoModels = require("./models");
let {
  User,
  Kitten,
  Application,
  Message,
  Session,
  StaffMember,
  AccessRequest,
  AuditEntry,
  SiteSetting,
} = mongoModels;

const app = express();
const NODE_ENV = process.env.NODE_ENV || "development";
const PORT = process.env.PORT || 3000;
const MONGODB_URI = process.env.MONGODB_URI;
const MONGODB_DB_NAME = process.env.MONGODB_DB_NAME || "whiskerhaven";

const ROOT_DIR = __dirname;
const DATA_DIR = path.join(ROOT_DIR, "data");
const STORE_FILE = path.join(DATA_DIR, "store.json");
const UPLOAD_DIR = path.join(ROOT_DIR, "assets", "images", "uploads");
const LEGACY_APPSTATE_COLLECTION = "appstates";
const LEGACY_APPSTATE_KEY = "main";
const SITE_SETTINGS_KEY = "dashboard";
const SESSION_COOKIE_NAME = "wh_session";
const SESSION_MAX_AGE_SECONDS = parsePositiveInt(process.env.SESSION_MAX_AGE_SECONDS, 60 * 60 * 24 * 7);
const SESSION_COOKIE_SECURE = process.env.SESSION_COOKIE_SECURE === "true" || NODE_ENV === "production";
const SESSION_COOKIE_SAME_SITE = normalizeSameSiteValue(process.env.SESSION_COOKIE_SAME_SITE);
const AUTH_RATE_LIMIT_WINDOW_MS = parsePositiveInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS, 15 * 60 * 1000);
const AUTH_RATE_LIMIT_MAX_ATTEMPTS = parsePositiveInt(process.env.AUTH_RATE_LIMIT_MAX_ATTEMPTS, 10);
const MAX_UPLOAD_FILE_SIZE_BYTES = parsePositiveInt(process.env.MAX_UPLOAD_FILE_SIZE_BYTES, 5 * 1024 * 1024);
const MAX_UPLOAD_FILES = parsePositiveInt(process.env.MAX_UPLOAD_FILES, 7);
const TRUST_PROXY = parsePositiveInt(process.env.TRUST_PROXY, 0);
const parsedMongoTimeout = Number.parseInt(process.env.MONGODB_SERVER_SELECTION_TIMEOUT_MS || "5000", 10);
const MONGODB_SERVER_SELECTION_TIMEOUT_MS = Number.isFinite(parsedMongoTimeout) && parsedMongoTimeout > 0
  ? parsedMongoTimeout
  : 5000;
const FORCE_LOCAL_DATA_STORE = process.env.FORCE_LOCAL_DATA_STORE === "true";
let databaseConnectionPromise = null;
let databaseMode = "starting";
let localStoreState = null;
const authRateLimitStore = new Map();

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

app.disable("x-powered-by");
if (TRUST_PROXY > 0) {
  app.set("trust proxy", TRUST_PROXY);
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname) || ".jpg";
    const safeBase = slugify(path.basename(file.originalname, ext)) || "kitten-upload";
    cb(null, `${Date.now()}-${safeBase}${ext}`);
  },
});

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_UPLOAD_FILE_SIZE_BYTES,
    files: MAX_UPLOAD_FILES,
  },
  fileFilter: (_req, file, cb) => {
    if (!String(file.mimetype || "").startsWith("image/")) {
      const error = new Error("Only image uploads are allowed.");
      error.code = "UNSUPPORTED_FILE_TYPE";
      return cb(error);
    }

    cb(null, true);
  },
});

app.use((req, res, next) => {
  req.requestId = crypto.randomUUID();
  res.setHeader("X-Request-Id", req.requestId);
  next();
});

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self'; script-src 'self'; connect-src 'self' http://localhost:3000 http://127.0.0.1:3000; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
  );
  next();
});

app.use((req, res, next) => {
  const origin = req.headers.origin;

  if (isAllowedBrowserOrigin(origin)) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  }

  if (req.method === "OPTIONS") {
    // If origin is not allowed, still respond with 204 for OPTIONS (preflight)
    // but without CORS headers — browser will block the actual request.
    return res.sendStatus(204);
  }

  next();
});

app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
app.use("/assets", express.static(path.join(ROOT_DIR, "assets")));
app.use("/pages", express.static(path.join(ROOT_DIR, "pages")));
app.use(express.static(ROOT_DIR, { index: false }));

app.get("/", (_req, res) => {
  res.sendFile(path.join(ROOT_DIR, "Index.html"));
});

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    appName: APP_NAME,
    version: APP_VERSION,
    environment: NODE_ENV,
    databaseMode,
    dbReadyState: mongoose.connection.readyState,
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(process.uptime()),
  });
});

app.get("/api/session", async (req, res) => {
  const user = await getCurrentUser(req);
  if (!user) {
    return res.json({ authenticated: false });
  }

  res.json({
    authenticated: true,
    redirectPath: getDashboardPathForRole(user.role),
    user: sanitizeUser(user),
  });
});

app.post("/api/auth/signup", withAuthRateLimit("signup"), async (req, res) => {
  const firstName = clean(req.body.firstName);
  const lastName = clean(req.body.lastName);
  const email = clean(req.body.email).toLowerCase();
  const password = String(req.body.password || "");

  if (!firstName || !lastName || !email || !password) {
    return res.status(400).json({ error: "All signup fields are required." });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }

  if (!meetsPasswordPolicy(password)) {
    return res.status(400).json({ error: "Password must be at least 8 characters and include both a letter and a number." });
  }

  const existingUser = await User.findOne({ email }).lean();
  if (existingUser) {
    return res.status(409).json({ error: "That email is already registered." });
  }

  const hasSuperAdmin = await User.exists({ role: "super-admin" });
  const role = hasSuperAdmin ? "user" : "super-admin";
  const user = buildAccountRecord({ firstName, lastName, email, password, role });

  await User.create(user);
  await createSession(req, res, user.id);
  resetAuthRateLimit("signup", req);
  if (role === "super-admin") {
    await logAudit(`${user.firstName} initialized the platform as super admin`);
  }

  res.status(201).json({
    message: role === "super-admin"
      ? "Platform owner account created successfully."
      : "Account created successfully.",
    redirectPath: getDashboardPathForRole(role),
    user: sanitizeUser(user),
  });
});

app.post("/api/auth/login", withAuthRateLimit("login"), async (req, res) => {
  const email = clean(req.body.email).toLowerCase();
  const password = String(req.body.password || "");

  if (!email || !password) {
    return res.status(400).json({ error: "Email and password are required." });
  }

  const user = await User.findOne({ email }).lean();

  if (!user || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: "Invalid email or password." });
  }

  await createSession(req, res, user.id);
  resetAuthRateLimit("login", req);

  const redirectPath = getDashboardPathForRole(user.role);

  res.json({
    message: "Login successful.",
    redirectPath,
    user: sanitizeUser(user),
  });
});

app.get("/api/auth/logout", async (req, res) => {
  const token = readCookies(req)[SESSION_COOKIE_NAME];
  if (token) {
    await Session.deleteOne({ token });
  }

  clearSessionCookie(req, res);
  const redirect = req.query.redirect || "/pages/login.html";
  res.redirect(String(redirect));
});

app.get("/api/kittens", async (_req, res) => {
  const kittens = await Kitten.find({ published: true })
    .sort({ featuredOnHome: -1, createdAt: -1 })
    .lean();
  res.json({ kittens: kittens.map(toPublicKitten) });
});

app.get("/api/kittens/:slug", async (req, res) => {
  const kitten = await Kitten.findOne({ slug: req.params.slug }).lean();
  if (!kitten) {
    return res.status(404).json({ error: "Kitten not found." });
  }

  res.json({ kitten: toPublicKitten(kitten) });
});

app.post("/api/applications", requireRole(["user"]), async (req, res) => {
  const firstName = clean(req.body.firstName);
  const lastName = clean(req.body.lastName);
  const email = clean(req.body.email).toLowerCase();
  const phone = clean(req.body.phone);
  const preferredKitten = clean(req.body.preferredKitten);
  const housingType = clean(req.body.housingType);
  const homeRoutine = clean(req.body.homeRoutine);
  const petExperience = clean(req.body.petExperience);

  if (!firstName || !lastName || !email || !preferredKitten || !housingType || !homeRoutine || !petExperience) {
    return res.status(400).json({ error: "Please complete the full adoption form." });
  }

  const requestedSlug = slugify(preferredKitten);
  const matchedKitten = await Kitten.findOne({
    $or: [{ slug: requestedSlug }, { name: preferredKitten }],
  }).lean();
  const matchingUser = req.currentUser;
  const application = {
    id: crypto.randomUUID(),
    userId: matchingUser ? matchingUser.id : null,
    applicantName: `${firstName} ${lastName}`.trim(),
    firstName,
    lastName,
    email,
    phone,
    kittenSlug: matchedKitten?.slug || requestedSlug,
    kittenName: matchedKitten?.name || preferredKitten,
    housingType,
    homeRoutine,
    petExperience,
    status: "Submitted",
    reviewStatus: "Waiting for staff review",
    nextStep: "Expect a follow-up call within one business day.",
    progress: 25,
    submittedAt: new Date(),
    meetupDate: null,
    meetupTime: null,
    advisor: null,
  };

  await Application.create(application);

  if (matchingUser && matchingUser.role === "user") {
    const existingSavedKittenSlugs = Array.isArray(matchingUser.savedKittenSlugs) ? matchingUser.savedKittenSlugs : [];
    const updatedSavedKittenSlugs = existingSavedKittenSlugs.includes(application.kittenSlug)
      ? existingSavedKittenSlugs
      : [application.kittenSlug, ...existingSavedKittenSlugs];
    await User.updateOne(
      { id: matchingUser.id },
      {
        $set: {
          profileCompletion: Math.max(75, matchingUser.profileCompletion || 0),
          savedKittenSlugs: updatedSavedKittenSlugs,
        },
      },
    );
  }

  res.status(201).json({
    message: "Application submitted successfully.",
    applicationId: application.id,
  });
});

app.post("/api/messages", async (req, res) => {
  const name = clean(req.body.name);
  const email = clean(req.body.email).toLowerCase();
  const category = clean(req.body.category);
  const messageText = clean(req.body.message);

  if (!name || !email || !category || !messageText) {
    return res.status(400).json({ error: "Please complete the contact form." });
  }

  await Message.create({
    id: crypto.randomUUID(),
    name,
    email,
    category,
    message: messageText,
    status: "New",
    createdAt: new Date(),
  });

  res.status(201).json({ message: "Your message has been sent." });
});

app.post("/api/super-admin/admin-accounts", requireRole(["super-admin"]), async (req, res) => {
  const firstName = clean(req.body.firstName);
  const lastName = clean(req.body.lastName);
  const email = clean(req.body.email).toLowerCase();
  const password = String(req.body.password || "");
  const primaryScope = clean(req.body.primaryScope) || "Applications and visits";
  const publishingRights = clean(req.body.publishingRights) || "Needs super admin approval";
  const applicationVisibility = clean(req.body.applicationVisibility) || "Assigned cases only";

  if (!firstName || !lastName || !email || !password) {
    return res.status(400).json({ error: "First name, last name, email, and password are required." });
  }

  if (!isValidEmail(email)) {
    return res.status(400).json({ error: "Enter a valid email address." });
  }

  if (!meetsPasswordPolicy(password)) {
    return res.status(400).json({ error: "Password must be at least 8 characters and include both a letter and a number." });
  }

  const existingUser = await User.findOne({ email }).lean();
  if (existingUser) {
    return res.status(409).json({ error: "That email is already registered." });
  }

  const adminUser = buildAccountRecord({ firstName, lastName, email, password, role: "admin" });
  await User.create(adminUser);

  const existingStaffMember = await StaffMember.findOne({ email }).lean();
  const staffMemberRecord = {
    id: existingStaffMember?.id || crypto.randomUUID(),
    name: `${firstName} ${lastName}`.trim(),
    email,
    roleType: "Admin",
    primaryScope,
    accessStatus: "Active",
    publishingRights,
    applicationVisibility,
  };

  if (existingStaffMember) {
    await StaffMember.updateOne({ id: existingStaffMember.id }, { $set: staffMemberRecord });
  } else {
    await StaffMember.create(staffMemberRecord);
  }

  await logAudit(`${req.currentUser.firstName} created admin account for ${staffMemberRecord.name}`);

  res.status(201).json({
    message: "Admin account created successfully.",
    admin: {
      id: adminUser.id,
      firstName: adminUser.firstName,
      lastName: adminUser.lastName,
      email: adminUser.email,
      role: adminUser.role,
    },
  });
});

app.post(
  "/api/admin/kittens",
  requireRole(["admin", "super-admin"]),
  upload.fields([
    { name: "coverImage", maxCount: 1 },
    { name: "galleryImages", maxCount: 6 },
  ]),
  async (req, res) => {
    const name = clean(req.body.name);
    const status = clean(req.body.status) || "Available";
    const age = clean(req.body.age);
    const coat = clean(req.body.coat);
    const energyLevel = clean(req.body.energyLevel);
    const homeFit = clean(req.body.homeFit);
    const shortDescription = clean(req.body.shortDescription);
    const temperament = clean(req.body.temperament);
    const feedingRoutine = clean(req.body.feedingRoutine);
    const healthNotes = clean(req.body.healthNotes);
    const homepageFeature = clean(req.body.homepageFeature);
    const profileReady = clean(req.body.profileReady) || "Draft";
    const applicationPriority = clean(req.body.applicationPriority) || "Normal";

    if (!name || !age || !coat || !energyLevel || !homeFit || !shortDescription || !temperament) {
      return res.status(400).json({ error: "Please complete the required kitten fields." });
    }

    const slugBase = slugify(name);
    const slug = await createUniqueKittenSlug(slugBase);
    const uploadedCover = req.files?.coverImage?.[0];
    const uploadedGallery = req.files?.galleryImages || [];
    const imagePaths = [];

    if (uploadedCover) {
      imagePaths.push(`/assets/images/uploads/${uploadedCover.filename}`);
    }
    uploadedGallery.forEach((file) => {
      imagePaths.push(`/assets/images/uploads/${file.filename}`);
    });

    if (imagePaths.length === 0) {
      imagePaths.push("/assets/images/studio-kitten.jpg");
    }

    const kitten = {
      id: crypto.randomUUID(),
      slug,
      name,
      status,
      age,
      coat,
      energyLevel,
      homeFit,
      shortDescription,
      temperament,
      feedingRoutine,
      healthNotes,
      images: imagePaths,
      featuredImage: imagePaths[0],
      featuredOnHome: homepageFeature === "Yes",
      profileReady,
      applicationPriority,
      published: true,
      profilePage: "/pages/kittens.html",
      dailyRhythm: [],
      idealHome: [],
      createdAt: new Date().toISOString(),
    };

    await Kitten.create(kitten);
    await logAudit(`${req.currentUser.firstName} created kitten record ${name}`);

    res.status(201).json({
      message: `${name} has been added to the backend store.`,
      kitten,
    });
  },
);

app.get("/api/dashboard/user", requireRole(["user"]), async (req, res) => {
  const [applications, kittens] = await Promise.all([
    Application.find({
      $or: [{ userId: req.currentUser.id }, { email: req.currentUser.email }],
    })
      .sort({ submittedAt: -1, createdAt: -1 })
      .lean(),
    Kitten.find({ slug: { $in: req.currentUser.savedKittenSlugs || [] } }).lean(),
  ]);
  const kittenLookup = new Map(kittens.map((kitten) => [kitten.slug, kitten]));
  const orderedKittens = (req.currentUser.savedKittenSlugs || [])
    .map((slug) => kittenLookup.get(slug))
    .filter(Boolean);
  const store = { applications, kittens: orderedKittens };
  const payload = buildUserDashboard(store, req.currentUser);
  res.json(payload);
});

app.get("/api/dashboard/admin", requireRole(["admin", "super-admin"]), async (req, res) => {
  const [applications, kittens, settings] = await Promise.all([
    Application.find({})
      .sort({ submittedAt: -1, createdAt: -1 })
      .lean(),
    Kitten.find({})
      .sort({ createdAt: -1 })
      .lean(),
    loadSiteSettings(),
  ]);
  const store = { applications, kittens, settings };
  const payload = buildAdminDashboard(store, req.currentUser);
  res.json(payload);
});

app.get("/api/dashboard/super-admin", requireRole(["super-admin"]), async (req, res) => {
  const [applications, messages, accessRequests, auditEntries, staffMembers, settings] = await Promise.all([
    Application.find({})
      .sort({ submittedAt: -1, createdAt: -1 })
      .lean(),
    Message.find({})
      .sort({ createdAt: -1 })
      .lean(),
    AccessRequest.find({})
      .sort({ createdAt: -1 })
      .lean(),
    AuditEntry.find({})
      .sort({ createdAt: -1 })
      .lean(),
    StaffMember.find({})
      .sort({ createdAt: -1 })
      .lean(),
    loadSiteSettings(),
  ]);
  const store = {
    applications,
    messages,
    accessRequests,
    auditLog: auditEntries.map(formatAuditEntry),
    staffMembers,
    settings,
  };
  const payload = buildSuperAdminDashboard(store, req.currentUser);
  res.json(payload);
});

app.post("/api/super-admin/access-requests", requireRole(["super-admin"]), async (req, res) => {
  const staffName = clean(req.body.staffName);
  const staffEmail = clean(req.body.staffEmail).toLowerCase();
  const roleType = clean(req.body.roleType);
  const primaryScope = clean(req.body.primaryScope);
  const accessStatus = clean(req.body.accessStatus);
  const publishingRights = clean(req.body.publishingRights);
  const applicationVisibility = clean(req.body.applicationVisibility);
  const approvalNotes = clean(req.body.approvalNotes);

  if (!staffName || !staffEmail || !roleType || !primaryScope || !accessStatus) {
    return res.status(400).json({ error: "Please complete the role access form." });
  }

  await AccessRequest.create({
    id: crypto.randomUUID(),
    request: roleType === "Super admin" ? "Grant super admin rights" : "Grant publish rights",
    owner: staffName,
    email: staffEmail,
    requestedRole: roleType,
    primaryScope,
    accessStatus,
    publishingRights,
    applicationVisibility,
    approvalNotes,
    status: accessStatus === "Active" ? "Ready to approve" : "Needs review",
    createdAt: new Date(),
  });

  await logAudit(`${req.currentUser.firstName} submitted access request for ${staffName}`);

  res.status(201).json({ message: "Access request recorded successfully." });
});

app.use((err, req, res, _next) => {
  console.error(`[${req.requestId}]`, err);
  if (err?.code === "LIMIT_FILE_SIZE") {
    return res.status(400).json({ error: "Each image must be 5MB or smaller.", requestId: req.requestId });
  }
  if (err?.code === "LIMIT_FILE_COUNT") {
    return res.status(400).json({ error: "Too many files were uploaded for this listing.", requestId: req.requestId });
  }
  if (err?.code === "LIMIT_UNEXPECTED_FILE") {
    return res.status(400).json({ error: "Unexpected upload field or too many images were submitted.", requestId: req.requestId });
  }
  if (err?.code === "UNSUPPORTED_FILE_TYPE") {
    return res.status(400).json({ error: "Only image uploads are allowed.", requestId: req.requestId });
  }
  if (err?.code === 11000) {
    if (err.keyPattern?.email) {
      return res.status(409).json({ error: "That email is already registered.", requestId: req.requestId });
    }
    if (err.keyPattern?.slug) {
      return res.status(409).json({ error: "That kitten slug already exists.", requestId: req.requestId });
    }
    return res.status(409).json({ error: "That record already exists.", requestId: req.requestId });
  }
  res.status(500).json({ error: "Unexpected server error.", requestId: req.requestId });
});

function requireRole(allowedRoles) {
  return async (req, res, next) => {
    try {
      const user = await getCurrentUser(req);
      if (!user) {
        return res.status(401).json({ error: "You need to sign in first.", requestId: req.requestId });
      }
      if (!allowedRoles.includes(user.role)) {
        return res.status(403).json({ error: "You do not have permission for this action.", requestId: req.requestId });
      }
      req.currentUser = user;
      next();
    } catch (error) {
      next(error);
    }
  };
}

function withAuthRateLimit(action) {
  return (req, res, next) => {
    const now = Date.now();
    const key = `${action}:${getClientIp(req)}`;
    const existingEntry = authRateLimitStore.get(key);

    if (existingEntry && existingEntry.resetAt <= now) {
      authRateLimitStore.delete(key);
    }

    const entry = authRateLimitStore.get(key) || {
      count: 0,
      resetAt: now + AUTH_RATE_LIMIT_WINDOW_MS,
    };

    entry.count += 1;
    authRateLimitStore.set(key, entry);

    if (entry.count > AUTH_RATE_LIMIT_MAX_ATTEMPTS) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSeconds));
      return res.status(429).json({
        error: `Too many ${action} attempts. Try again in ${retryAfterSeconds} seconds.`,
        requestId: req.requestId,
      });
    }

    next();
  };
}

function getClientIp(req) {
  const forwardedFor = String(req.headers["x-forwarded-for"] || "")
    .split(",")
    .map((value) => value.trim())
    .find(Boolean);
  return forwardedFor || req.ip || req.socket?.remoteAddress || "unknown";
}

function resetAuthRateLimit(action, req) {
  authRateLimitStore.delete(`${action}:${getClientIp(req)}`);
}

function isAllowedBrowserOrigin(origin) {
  if (!origin) {
    return false;
  }

  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.hostname === "localhost" || parsedOrigin.hostname === "127.0.0.1";
  } catch (_error) {
    return false;
  }
}

async function connectToDatabase() {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (!MONGODB_URI) {
    throw new Error("Missing MONGODB_URI. Add it to your .env file before starting the server.");
  }

  if (!databaseConnectionPromise) {
    databaseConnectionPromise = mongoose.connect(MONGODB_URI, {
      dbName: MONGODB_DB_NAME,
      serverSelectionTimeoutMS: MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    });
  }

  try {
    await databaseConnectionPromise;
    return mongoose.connection;
  } catch (error) {
    databaseConnectionPromise = null;
    throw error;
  }
}

async function bootstrapDatabase() {
  const seedStore = await loadBootstrapStore();
  await Promise.all([
    seedCollectionIfEmpty(User, mapSeedUsers(seedStore.users)),
    seedCollectionIfEmpty(Kitten, mapSeedKittens(seedStore.kittens)),
    seedCollectionIfEmpty(Application, mapSeedApplications(seedStore.applications)),
    seedCollectionIfEmpty(Message, mapSeedMessages(seedStore.messages)),
    seedCollectionIfEmpty(StaffMember, mapSeedStaffMembers(seedStore.staffMembers)),
    seedCollectionIfEmpty(AccessRequest, mapSeedAccessRequests(seedStore.accessRequests)),
    seedCollectionIfEmpty(AuditEntry, mapSeedAuditEntries(seedStore.auditLog)),
    seedSiteSettings(seedStore.settings),
  ]);
}

async function seedCollectionIfEmpty(Model, documents) {
  if (!documents.length) {
    return;
  }

  const count = await Model.countDocuments();
  if (count > 0) {
    return;
  }

  await Model.insertMany(documents, { ordered: false });
}

async function seedSiteSettings(settings) {
  const existingSettings = await SiteSetting.findOne({ key: SITE_SETTINGS_KEY }).lean();
  if (existingSettings) {
    return;
  }

  await SiteSetting.create({
    key: SITE_SETTINGS_KEY,
    ...normalizeSettings(settings),
  });
}

async function loadBootstrapStore() {
  if (databaseMode !== "mongo") {
    return loadSeedStore();
  }

  const legacyStore = await loadLegacyStore();
  if (legacyStore) {
    return legacyStore;
  }

  return loadSeedStore();
}

async function loadLegacyStore() {
  await connectToDatabase();
  const collections = await mongoose.connection.db
    .listCollections({ name: LEGACY_APPSTATE_COLLECTION }, { nameOnly: true })
    .toArray();
  if (collections.length === 0) {
    return null;
  }

  const legacyDocument = await mongoose.connection.db
    .collection(LEGACY_APPSTATE_COLLECTION)
    .findOne({ key: LEGACY_APPSTATE_KEY });
  if (!legacyDocument?.data) {
    return null;
  }

  return normalizeStore(legacyDocument.data);
}

function loadSeedStore() {
  if (!fs.existsSync(STORE_FILE)) {
    return buildSeedData();
  }

  try {
    const fileContents = fs.readFileSync(STORE_FILE, "utf8");
    const parsedStore = JSON.parse(fileContents);
    return normalizeStore(parsedStore);
  } catch (error) {
    console.warn("Could not read local seed store. Falling back to built-in seed data.", error);
    return buildSeedData();
  }
}

function activateLocalDataStore(store) {
  localStoreState = normalizeStore(store);
  ({
    User,
    Kitten,
    Application,
    Message,
    Session,
    StaffMember,
    AccessRequest,
    AuditEntry,
    SiteSetting,
  } = createLocalModels());
  databaseMode = "local";
  persistLocalStore();
}

function createLocalModels() {
  return {
    User: createLocalCollectionModel("users", ["id", "email"]),
    Kitten: createLocalCollectionModel("kittens", ["id", "slug"]),
    Application: createLocalCollectionModel("applications", ["id"]),
    Message: createLocalCollectionModel("messages", ["id"]),
    Session: createLocalCollectionModel("sessions", ["token"]),
    StaffMember: createLocalCollectionModel("staffMembers", ["id", "email"]),
    AccessRequest: createLocalCollectionModel("accessRequests", ["id"]),
    AuditEntry: createLocalCollectionModel("auditLog", ["id"]),
    SiteSetting: createLocalSiteSettingModel(),
  };
}

function createLocalCollectionModel(storeKey, uniqueFields = []) {
  return {
    find(filter = {}) {
      return createLocalQuery(() =>
        getLocalCollection(storeKey).filter((document) => matchesQuery(document, filter)));
    },
    findOne(filter = {}) {
      return createLocalQuery(() =>
        getLocalCollection(storeKey).find((document) => matchesQuery(document, filter)) || null);
    },
    async create(document) {
      const nextDocument = withLocalTimestamps(document);
      assertUniqueFields(storeKey, uniqueFields, nextDocument);
      getLocalCollection(storeKey).push(nextDocument);
      persistLocalStore();
      return cloneValue(nextDocument);
    },
    async updateOne(filter = {}, update = {}) {
      const document = getLocalCollection(storeKey).find((entry) => matchesQuery(entry, filter));
      if (!document) {
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
      }

      const updates = update && typeof update === "object" && update.$set && typeof update.$set === "object"
        ? cloneValue(update.$set)
        : {};
      Object.assign(document, updates, { updatedAt: new Date().toISOString() });
      persistLocalStore();
      return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
    },
    async deleteOne(filter = {}) {
      const collection = getLocalCollection(storeKey);
      const index = collection.findIndex((document) => matchesQuery(document, filter));
      if (index === -1) {
        return { acknowledged: true, deletedCount: 0 };
      }

      collection.splice(index, 1);
      persistLocalStore();
      return { acknowledged: true, deletedCount: 1 };
    },
    async deleteMany(filter = {}) {
      const collection = getLocalCollection(storeKey);
      const nextCollection = collection.filter((document) => !matchesQuery(document, filter));
      const deletedCount = collection.length - nextCollection.length;
      if (deletedCount === 0) {
        return { acknowledged: true, deletedCount: 0 };
      }

      localStoreState[storeKey] = nextCollection;
      persistLocalStore();
      return { acknowledged: true, deletedCount };
    },
    async countDocuments(filter = {}) {
      return getLocalCollection(storeKey).filter((document) => matchesQuery(document, filter)).length;
    },
    async insertMany(documents = []) {
      const createdDocuments = [];
      documents.forEach((document) => {
        const nextDocument = withLocalTimestamps(document);
        assertUniqueFields(storeKey, uniqueFields, nextDocument);
        getLocalCollection(storeKey).push(nextDocument);
        createdDocuments.push(cloneValue(nextDocument));
      });
      persistLocalStore();
      return createdDocuments;
    },
    async exists(filter = {}) {
      return getLocalCollection(storeKey).some((document) => matchesQuery(document, filter));
    },
  };
}

function createLocalSiteSettingModel() {
  return {
    findOne(filter = {}) {
      return createLocalQuery(() => {
        if (filter.key && filter.key !== SITE_SETTINGS_KEY) {
          return null;
        }

        return {
          key: SITE_SETTINGS_KEY,
          ...normalizeSettings(localStoreState.settings),
        };
      });
    },
    async create(document) {
      localStoreState.settings = normalizeSettings(document);
      persistLocalStore();
      return {
        key: SITE_SETTINGS_KEY,
        ...normalizeSettings(localStoreState.settings),
      };
    },
  };
}

function createLocalQuery(executor) {
  let sortSpec = null;

  const run = () => {
    const result = executor();
    if (Array.isArray(result) && sortSpec) {
      return cloneValue(sortDocuments(result, sortSpec));
    }
    return cloneValue(result);
  };

  return {
    sort(spec) {
      sortSpec = spec;
      return this;
    },
    lean() {
      return Promise.resolve(run());
    },
    exec() {
      return Promise.resolve(run());
    },
    then(onFulfilled, onRejected) {
      return Promise.resolve(run()).then(onFulfilled, onRejected);
    },
    catch(onRejected) {
      return Promise.resolve(run()).catch(onRejected);
    },
    finally(onFinally) {
      return Promise.resolve(run()).finally(onFinally);
    },
  };
}

function getLocalCollection(storeKey) {
  return localStoreState[storeKey];
}

function persistLocalStore() {
  fs.writeFileSync(STORE_FILE, JSON.stringify(localStoreState, null, 2));
}

function withLocalTimestamps(document) {
  const nextDocument = cloneValue(document);
  const now = new Date().toISOString();
  if (!nextDocument.createdAt) {
    nextDocument.createdAt = now;
  }
  nextDocument.updatedAt = nextDocument.updatedAt || now;
  return nextDocument;
}

function assertUniqueFields(storeKey, uniqueFields, nextDocument) {
  const collection = getLocalCollection(storeKey);
  uniqueFields.forEach((field) => {
    const value = nextDocument[field];
    if (!value) {
      return;
    }

    if (collection.some((document) => document[field] === value)) {
      const error = new Error(`Duplicate value for ${field}.`);
      error.code = 11000;
      error.keyPattern = { [field]: 1 };
      throw error;
    }
  });
}

function cloneValue(value) {
  if (value === undefined) {
    return undefined;
  }
  return JSON.parse(JSON.stringify(value));
}

function matchesQuery(document, query = {}) {
  return Object.entries(query).every(([field, expectedValue]) => {
    if (field === "$or") {
      return Array.isArray(expectedValue) && expectedValue.some((branch) => matchesQuery(document, branch));
    }

    const actualValue = document[field];
    if (expectedValue && typeof expectedValue === "object" && !Array.isArray(expectedValue)) {
      if (Object.hasOwn(expectedValue, "$in")) {
        return Array.isArray(expectedValue.$in) && expectedValue.$in.includes(actualValue);
      }

      return Object.entries(expectedValue).every(([nestedField, nestedValue]) =>
        document[field]?.[nestedField] === nestedValue);
    }

    return actualValue === expectedValue;
  });
}

function sortDocuments(documents, sortSpec) {
  const entries = Object.entries(sortSpec || {});
  if (!entries.length) {
    return [...documents];
  }

  return [...documents].sort((left, right) => {
    for (const [field, directionValue] of entries) {
      const direction = directionValue < 0 ? -1 : 1;
      const leftValue = normalizeSortValue(left[field]);
      const rightValue = normalizeSortValue(right[field]);
      if (leftValue < rightValue) {
        return -1 * direction;
      }
      if (leftValue > rightValue) {
        return 1 * direction;
      }
    }
    return 0;
  });
}

function normalizeSortValue(value) {
  if (value instanceof Date) {
    return value.getTime();
  }

  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed) && value.includes("T")) {
      return parsed;
    }
  }

  if (value === undefined || value === null) {
    return "";
  }

  return value;
}

function normalizeStore(store) {
  const source = store && typeof store === "object" ? store : {};

  return {
    users: Array.isArray(source.users) ? source.users : [],
    sessions: Array.isArray(source.sessions) ? source.sessions : [],
    kittens: Array.isArray(source.kittens) ? source.kittens : [],
    applications: Array.isArray(source.applications) ? source.applications : [],
    messages: Array.isArray(source.messages) ? source.messages : [],
    staffMembers: Array.isArray(source.staffMembers) ? source.staffMembers : [],
    accessRequests: Array.isArray(source.accessRequests) ? source.accessRequests : [],
    auditLog: Array.isArray(source.auditLog) ? source.auditLog : [],
    settings: normalizeSettings(source.settings),
  };
}

function normalizeSettings(settings) {
  const source = settings && typeof settings === "object" ? settings : {};
  const currentCapacityPercent = Number(source.currentCapacityPercent);
  const platformHealthPercent = Number(source.platformHealthPercent);
  const adminHealthPercent = Number(source.adminHealthPercent);

  return {
    currentCapacityPercent: Number.isFinite(currentCapacityPercent) ? currentCapacityPercent : 0,
    platformHealthPercent: Number.isFinite(platformHealthPercent) ? platformHealthPercent : 0,
    adminHealthPercent: Number.isFinite(adminHealthPercent) ? adminHealthPercent : 0,
  };
}

async function loadSiteSettings() {
  const settings = await SiteSetting.findOne({ key: SITE_SETTINGS_KEY }).lean();
  return settings ? normalizeSettings(settings) : normalizeSettings({});
}

function mapSeedUsers(users) {
  return (Array.isArray(users) ? users : []).map((user) =>
    withSeedTimestamps({
      id: user.id,
      firstName: clean(user.firstName),
      lastName: clean(user.lastName),
      email: clean(user.email).toLowerCase(),
      role: clean(user.role) || "user",
      passwordHash: String(user.passwordHash || ""),
      savedKittenSlugs: Array.isArray(user.savedKittenSlugs) ? user.savedKittenSlugs : [],
      prepChecklist: Array.isArray(user.prepChecklist) ? user.prepChecklist : [],
      profileCompletion: Number.isFinite(Number(user.profileCompletion)) ? Number(user.profileCompletion) : 0,
    }, user.createdAt, user.updatedAt),
  );
}

function mapSeedKittens(kittens) {
  return (Array.isArray(kittens) ? kittens : []).map((kitten) =>
    withSeedTimestamps({
      id: kitten.id,
      slug: clean(kitten.slug),
      name: clean(kitten.name),
      status: clean(kitten.status) || "Available",
      age: clean(kitten.age),
      coat: clean(kitten.coat),
      energyLevel: clean(kitten.energyLevel),
      homeFit: clean(kitten.homeFit),
      shortDescription: clean(kitten.shortDescription),
      temperament: clean(kitten.temperament),
      feedingRoutine: clean(kitten.feedingRoutine),
      healthNotes: clean(kitten.healthNotes),
      images: Array.isArray(kitten.images) ? kitten.images : [],
      featuredImage: clean(kitten.featuredImage),
      profilePage: clean(kitten.profilePage) || "/pages/kittens.html",
      dailyRhythm: Array.isArray(kitten.dailyRhythm) ? kitten.dailyRhythm : [],
      idealHome: Array.isArray(kitten.idealHome) ? kitten.idealHome : [],
      featuredOnHome: Boolean(kitten.featuredOnHome),
      applicationPriority: clean(kitten.applicationPriority) || "Normal",
      profileReady: clean(kitten.profileReady),
      published: typeof kitten.published === "boolean" ? kitten.published : true,
    }, kitten.createdAt, kitten.updatedAt),
  );
}

function mapSeedApplications(applications) {
  return (Array.isArray(applications) ? applications : []).map((application) =>
    withSeedTimestamps({
      id: application.id,
      userId: application.userId || null,
      applicantName: clean(application.applicantName),
      firstName: clean(application.firstName),
      lastName: clean(application.lastName),
      email: clean(application.email).toLowerCase(),
      phone: clean(application.phone),
      kittenSlug: clean(application.kittenSlug),
      kittenName: clean(application.kittenName),
      housingType: clean(application.housingType),
      homeRoutine: clean(application.homeRoutine),
      petExperience: clean(application.petExperience),
      status: clean(application.status) || "Submitted",
      reviewStatus: clean(application.reviewStatus) || "Waiting for staff review",
      nextStep: clean(application.nextStep) || "Expect a follow-up call within one business day.",
      progress: Number.isFinite(Number(application.progress)) ? Number(application.progress) : 0,
      submittedAt: normalizeDate(application.submittedAt) || normalizeDate(application.createdAt) || new Date(),
      meetupDate: application.meetupDate || null,
      meetupTime: application.meetupTime || null,
      advisor: application.advisor || null,
    }, application.createdAt || application.submittedAt, application.updatedAt),
  );
}

function mapSeedMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map((message) =>
    withSeedTimestamps({
      id: message.id,
      name: clean(message.name),
      email: clean(message.email).toLowerCase(),
      category: clean(message.category),
      message: clean(message.message),
      status: clean(message.status) || "New",
    }, message.createdAt, message.updatedAt),
  );
}

function mapSeedStaffMembers(staffMembers) {
  return (Array.isArray(staffMembers) ? staffMembers : []).map((member) =>
    withSeedTimestamps({
      id: member.id,
      name: clean(member.name),
      email: clean(member.email).toLowerCase(),
      roleType: clean(member.roleType),
      primaryScope: clean(member.primaryScope),
      accessStatus: clean(member.accessStatus),
      publishingRights: clean(member.publishingRights),
      applicationVisibility: clean(member.applicationVisibility),
    }, member.createdAt, member.updatedAt),
  );
}

function mapSeedAccessRequests(accessRequests) {
  return (Array.isArray(accessRequests) ? accessRequests : []).map((request) =>
    withSeedTimestamps({
      id: request.id,
      request: clean(request.request),
      owner: clean(request.owner),
      email: clean(request.email).toLowerCase(),
      requestedRole: clean(request.requestedRole),
      primaryScope: clean(request.primaryScope),
      accessStatus: clean(request.accessStatus),
      publishingRights: clean(request.publishingRights),
      applicationVisibility: clean(request.applicationVisibility),
      approvalNotes: clean(request.approvalNotes),
      status: clean(request.status),
    }, request.createdAt, request.updatedAt),
  );
}

function mapSeedAuditEntries(auditLog) {
  return (Array.isArray(auditLog) ? auditLog : [])
    .map((entry, index, list) => {
      const parsedEntry = parseAuditEntry(entry);
      if (!parsedEntry) {
        return null;
      }
      const createdAt = new Date(Date.now() - (list.length - index) * 60 * 1000);
      return withSeedTimestamps({
        id: stableId(`audit:${index}:${String(entry)}`),
        timeLabel: parsedEntry.timeLabel,
        message: parsedEntry.message,
      }, createdAt, createdAt);
    })
    .filter(Boolean);
}

function withSeedTimestamps(document, createdAtValue, updatedAtValue) {
  const createdAt = normalizeDate(createdAtValue) || new Date();
  const updatedAt = normalizeDate(updatedAtValue) || createdAt;
  return {
    ...document,
    createdAt,
    updatedAt,
  };
}

function normalizeDate(value) {
  if (!value) {
    return null;
  }

  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseAuditEntry(entry) {
  const text = clean(entry);
  if (!text) {
    return null;
  }

  const separator = text.lastIndexOf(": ");
  if (separator === -1) {
    return {
      timeLabel: formatTime(new Date()),
      message: text,
    };
  }

  return {
    timeLabel: text.slice(0, separator),
    message: text.slice(separator + 2),
  };
}

function formatAuditEntry(entry) {
  return `${entry.timeLabel}: ${entry.message}`;
}

function stableId(value) {
  return crypto.createHash("sha1").update(String(value)).digest("hex").slice(0, 24);
}

function buildUserDashboard(store, user) {
  const applications = store.applications.filter((application) => application.userId === user.id || application.email === user.email);
  const activeApplication = applications[0] || null;
  const savedKittens = store.kittens.filter((kitten) => user.savedKittenSlugs.includes(kitten.slug));

  return {
    currentUser: sanitizeUser(user),
    metrics: {
      activeApplication: activeApplication ? activeApplication.kittenName : "None",
      activeApplicationStatus: activeApplication ? activeApplication.status : "No application yet",
      meetupDate: activeApplication?.meetupDate || "Not booked",
      meetupLabel: activeApplication?.meetupTime ? `${activeApplication.meetupTime} confirmed` : "Awaiting scheduling",
      savedKittensCount: savedKittens.length,
      savedKittensLabel: `Across ${Math.max(savedKittens.length, 1)} categories`,
      profileCompletion: `${user.profileCompletion || 0}%`,
      profileCompletionLabel: "Profile readiness based on backend data",
    },
    applicationProgress: activeApplication
      ? {
          summary: `Your adoption request for ${activeApplication.kittenName} is moving through the current review queue.`,
          progress: activeApplication.progress,
          timeline: [
            `Submitted: ${displayDate(activeApplication.submittedAt)}`,
            `Reviewed: ${activeApplication.reviewStatus}`,
            `Next: ${activeApplication.nextStep}`,
          ],
        }
      : {
          summary: "You have not submitted an adoption request yet.",
          progress: 0,
          timeline: ["Submitted: --", "Reviewed: --", "Next: Start an application"],
        },
    savedKittens: savedKittens.map((kitten) => ({
      name: kitten.name,
      status: kitten.status,
      fit: kitten.homeFit,
    })),
    upcomingVisit: activeApplication?.meetupDate
      ? {
          date: activeApplication.meetupDate,
          time: activeApplication.meetupTime,
          advisor: activeApplication.advisor || "Adoption Team",
        }
      : null,
    prepChecklist: user.prepChecklist,
  };
}

function buildAdminDashboard(store, user) {
  const openApplications = store.applications.filter((application) => application.status !== "Adopted");
  const publishedKittens = store.kittens.filter((kitten) => kitten.published);

  return {
    currentUser: sanitizeUser(user),
    metrics: {
      openApplications: openApplications.length,
      openApplicationsLabel: `${Math.min(openApplications.length, 5)} need follow-up today`,
      availableKittens: publishedKittens.length,
      availableKittensLabel: `${publishedKittens.filter((kitten) => kitten.status === "Meetup only").length} quiet-home profiles`,
      visitsBooked: openApplications.filter((application) => application.meetupDate).length,
      visitsBookedLabel: "Tracked directly from backend records",
      capacity: `${store.settings.currentCapacityPercent}%`,
      capacityLabel: "Within healthy range",
    },
    recentApplications: openApplications.slice(0, 3).map((application) => ({
      applicant: application.applicantName,
      kitten: application.kittenName,
      status: application.status,
    })),
    listingHealth: publishedKittens.slice(0, 3).map((kitten) => `${kitten.name}: profile complete, ${kitten.applicationPriority.toLowerCase()} application priority`),
    tasks: [
      "Approve two meetup requests",
      "Upload Fig medical follow-up note",
      "Confirm Saturday transport plan for Juniper pickup",
      "Review quiet-home applications",
    ],
    capacityAndCare: {
      summary: "Current kitten room usage is stable, but the socialization schedule is approaching its weekend limit.",
      progress: store.settings.currentCapacityPercent,
      recommendation: "Recommendation: shift one intake review to Monday to avoid compressing observation windows.",
    },
  };
}

function buildSuperAdminDashboard(store, user) {
  return {
    currentUser: sanitizeUser(user),
    metrics: {
      totalApplications: store.applications.length,
      totalApplicationsLabel: "Across all active kitten profiles",
      liveStaffAccounts: store.staffMembers.filter((member) => member.accessStatus === "Active").length,
      liveStaffAccountsLabel: `${store.staffMembers.filter((member) => member.publishingRights === "Can publish directly").length} with direct publishing rights`,
      escalationsWaiting: store.messages.filter((message) => message.status !== "Resolved").length + store.accessRequests.filter((request) => request.status !== "Ready to approve").length,
      escalationsWaitingLabel: "Combined role and support review queue",
      platformHealth: `${store.settings.platformHealthPercent}%`,
      platformHealthLabel: "Catalog and dashboard services stable",
    },
    approvalQueue: store.accessRequests.slice(0, 3).map((request) => ({
      request: request.request,
      owner: request.owner,
      status: request.status,
    })),
    auditHighlights: store.auditLog.slice(0, 4),
    teamHealth: {
      summary: "Most staff workflows are within policy, but publishing approvals are clustering around the weekend schedule.",
      progress: store.settings.adminHealthPercent,
      checklist: [
        "Catalog review coverage confirmed through Sunday",
        "All public kitten pages have visible care notes",
        "Two staff accounts need scope confirmation before publish access",
        "Escalation response target remains under four hours",
      ],
    },
    alerts: [
      { area: "Catalog", issue: "One profile awaiting final photo approval", nextStep: "Assign reviewer" },
      { area: "Operations", issue: "Weekend room capacity tightening", nextStep: "Shift intake review" },
      { area: "Support", issue: "Escalated adopter message unanswered", nextStep: "Route to lead" },
    ],
    staffMembers: store.staffMembers.map((member) => ({
      id: member.id,
      name: member.name,
      email: member.email,
      roleType: member.roleType,
      primaryScope: member.primaryScope,
      accessStatus: member.accessStatus,
      publishingRights: member.publishingRights,
      applicationVisibility: member.applicationVisibility,
    })),
  };
}

function buildSeedData() {
  const kittens = [
    seedKitten("juniper", "Juniper", "Available", "11 weeks old", "Longhair mix", "Moderate", "Best for steady indoor homes", "Affectionate, calm after play, and easy for first-time adopters.", ["/assets/images/juniper-1.jpg", "/assets/images/juniper-2.jpg", "/assets/images/juniper-3.jpg", "/assets/images/juniper-4.jpg", "/assets/images/juniper-5.jpg"], "/pages/kitten-profile.html"),
    seedKitten("nori", "Nori", "Meetup only", "12 weeks old", "Cream tabby", "Low to moderate", "Calm households", "Gentle sleeper with a predictable routine and a lower-noise preference.", ["/assets/images/nori-1.jpg", "/assets/images/nori-2.jpg", "/assets/images/nori-3.jpg", "/assets/images/nori-4.jpg", "/assets/images/nori-5.jpg"], "/pages/kitten-nori.html"),
    seedKitten("basil", "Basil", "Available", "10 weeks old", "Blue-gray coat", "High", "Older kids welcome", "Fast learner who does well with towers, toys, and short active play windows.", ["/assets/images/basil-1.jpg", "/assets/images/basil-2.jpg", "/assets/images/basil-3.jpg", "/assets/images/basil-4.jpg", "/assets/images/basil-5.jpg"], "/pages/kitten-basil.html"),
    seedKitten("poppy", "Poppy", "Available", "10 weeks old", "Golden tabby", "High", "High energy indoor homes", "Window watcher, toy hunter, and a bright curious companion.", ["/assets/images/poppy-1.jpg", "/assets/images/poppy-2.jpg", "/assets/images/poppy-3.jpg", "/assets/images/poppy-4.jpg", "/assets/images/poppy-5.jpg"], "/pages/kitten-poppy.html"),
    seedKitten("fig", "Fig", "Reviewing", "13 weeks old", "Siamese mix", "Moderate to high", "Solo pet preferred", "Bright, vocal, and observant, with a strong need for patient introductions.", ["/assets/images/fig-1.png", "/assets/images/fig-2.jpg", "/assets/images/fig-3.jpg", "/assets/images/fig-4.jpg", "/assets/images/fig-5.jpg"], "/pages/kitten-fig.html"),
    seedKitten("marigold", "Marigold", "Available", "9 weeks old", "Longhair mix", "Moderate", "Great first-time fit", "Steady and observant, with excellent adjustment to new rooms.", ["/assets/images/studio-kitten.jpg", "/assets/images/kitten-11.jpg", "/assets/images/kitten-12.jpg", "/assets/images/kitten-13.jpg"], "/pages/kitten-marigold.html"),
  ];

  return {
    users: [],
    sessions: [],
    kittens,
    applications: [
      {
        id: crypto.randomUUID(),
        userId: null,
        applicantName: "Ariana Coleman",
        firstName: "Ariana",
        lastName: "Coleman",
        email: "ariana@example.com",
        phone: "(614) 555-2081",
        kittenSlug: "juniper",
        kittenName: "Juniper",
        housingType: "Apartment",
        homeRoutine: "Quiet apartment with one transition room and a predictable evening schedule.",
        petExperience: "Previous indoor cat experience.",
        status: "Home review pending",
        reviewStatus: "Personality match approved",
        nextStep: "Confirm first-night setup",
        progress: 76,
        submittedAt: "2026-05-01T10:00:00.000Z",
        meetupDate: "May 8",
        meetupTime: "11:30 AM",
        advisor: "Taylor, Adoption Team",
      },
      {
        id: crypto.randomUUID(),
        userId: null,
        applicantName: "David Kerr",
        firstName: "David",
        lastName: "Kerr",
        email: "david@example.com",
        phone: "(503) 555-1122",
        kittenSlug: "fig",
        kittenName: "Fig",
        housingType: "House",
        homeRoutine: "Lower-traffic home with no current pets.",
        petExperience: "Experience with shy indoor cats.",
        status: "Interview booked",
        reviewStatus: "Behavior fit review pending",
        nextStep: "Hold scheduled interview",
        progress: 62,
        submittedAt: "2026-05-02T09:30:00.000Z",
        meetupDate: "May 10",
        meetupTime: "2:00 PM",
        advisor: "Taylor, Adoption Team",
      },
      {
        id: crypto.randomUUID(),
        userId: null,
        applicantName: "Natalie Hall",
        firstName: "Natalie",
        lastName: "Hall",
        email: "natalie@example.com",
        phone: "(602) 555-3344",
        kittenSlug: "marigold",
        kittenName: "Marigold",
        housingType: "Apartment",
        homeRoutine: "Indoor-only home with steady daytime schedule.",
        petExperience: "First-time adopter with mentor support.",
        status: "Documents received",
        reviewStatus: "Pending room-prep confirmation",
        nextStep: "Complete document review",
        progress: 48,
        submittedAt: "2026-05-03T15:20:00.000Z",
        meetupDate: null,
        meetupTime: null,
        advisor: null,
      },
    ],
    messages: [
      { id: crypto.randomUUID(), name: "Ethan Parker", email: "ethan@example.com", category: "Meetup booking", message: "Can I move my kitten visit from Saturday to Friday afternoon?", status: "Escalated", createdAt: "2026-04-29T12:00:00.000Z" },
      { id: crypto.randomUUID(), name: "Lauren Reed", email: "lauren@example.com", category: "Application follow-up", message: "I want to confirm whether my application for Nori needs any more documents.", status: "New", createdAt: "2026-04-30T11:40:00.000Z" },
    ],
    staffMembers: [],
    accessRequests: [],
    auditLog: [],
    settings: {
      currentCapacityPercent: 74,
      platformHealthPercent: 99.2,
      adminHealthPercent: 91,
    },
  };
}

function buildAccountRecord({ firstName, lastName, email, password, role }) {
  const baseUser = {
    id: crypto.randomUUID(),
    firstName,
    lastName,
    email,
    role,
    passwordHash: hashPassword(password),
    savedKittenSlugs: [],
    prepChecklist: [],
    profileCompletion: 100,
    createdAt: new Date().toISOString(),
  };

  if (role === "user") {
    baseUser.savedKittenSlugs = ["juniper", "nori", "basil"];
    baseUser.prepChecklist = [
      "Quiet room ready for first-night settling",
      "Food and litter supplies selected",
      "Transport carrier confirmed",
      "Emergency vet contact saved",
    ];
    baseUser.profileCompletion = 55;
  }

  return baseUser;
}

function seedKitten(slug, name, status, age, coat, energyLevel, homeFit, shortDescription, images, profilePage) {
  return {
    id: crypto.randomUUID(),
    slug,
    name,
    status,
    age,
    coat,
    energyLevel,
    homeFit,
    shortDescription,
    temperament: shortDescription,
    feedingRoutine: "Backend seed record ready for fuller routine notes.",
    healthNotes: "Starter vaccinations and care notes can be edited from admin tools.",
    images,
    featuredImage: images[0],
    profilePage,
    dailyRhythm: [],
    idealHome: [],
    featuredOnHome: slug === "juniper" || slug === "basil",
    applicationPriority: slug === "fig" || slug === "juniper" ? "High" : "Normal",
    published: true,
    createdAt: "2026-04-15T12:00:00.000Z",
  };
}

async function createSession(req, res, userId) {
  const token = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + SESSION_MAX_AGE_SECONDS * 1000);
  await Session.deleteMany({ userId });
  await Session.create({ token, userId, expiresAt });
  setSessionCookie(req, res, token);
}

async function getCurrentUser(req) {
  const token = readCookies(req)[SESSION_COOKIE_NAME];
  if (!token) {
    return null;
  }

  const session = await Session.findOne({ token }).lean();
  if (!session) {
    return null;
  }

  if (new Date(session.expiresAt).getTime() < Date.now()) {
    await Session.deleteOne({ token });
    return null;
  }

  const user = await User.findOne({ id: session.userId }).lean();
  if (!user) {
    await Session.deleteOne({ token });
    return null;
  }

  return user;
}

async function createUniqueKittenSlug(base) {
  let candidate = base || "kitten";
  let counter = 2;

  while (await Kitten.exists({ slug: candidate })) {
    candidate = `${base}-${counter}`;
    counter += 1;
  }

  return candidate;
}

async function logAudit(message) {
  const now = new Date();
  await AuditEntry.create({
    id: crypto.randomUUID(),
    timeLabel: formatTime(now),
    message,
    createdAt: now,
  });
}

function readCookies(req) {
  const source = req.headers.cookie || "";
  return source
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean)
    .reduce((cookies, pair) => {
      const separator = pair.indexOf("=");
      if (separator === -1) {
        return cookies;
      }
      const key = decodeURIComponent(pair.slice(0, separator));
      const value = decodeURIComponent(pair.slice(separator + 1));
      cookies[key] = value;
      return cookies;
    }, {});
}

function setSessionCookie(req, res, token) {
  res.setHeader("Set-Cookie", buildSessionCookieHeader(req, encodeURIComponent(token), SESSION_MAX_AGE_SECONDS));
}

function clearSessionCookie(req, res) {
  res.setHeader("Set-Cookie", buildSessionCookieHeader(req, "", 0));
}

function buildSessionCookieHeader(req, value, maxAgeSeconds) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${value}`,
    "Path=/",
    "HttpOnly",
    `SameSite=${SESSION_COOKIE_SAME_SITE}`,
    `Max-Age=${maxAgeSeconds}`,
  ];

  if (shouldUseSecureCookies(req)) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

function shouldUseSecureCookies(req) {
  return SESSION_COOKIE_SECURE || req.secure || String(req.headers["x-forwarded-proto"] || "").toLowerCase() === "https";
}

function sanitizeUser(user) {
  return {
    id: user.id,
    firstName: user.firstName,
    lastName: user.lastName,
    email: user.email,
    role: user.role,
  };
}

function getDashboardPathForRole(role) {
  if (role === "super-admin") {
    return "/pages/super-admin-dashboard.html";
  }
  if (role === "admin") {
    return "/pages/admin-dashboard.html";
  }
  return "/pages/user-dashboard.html";
}

function toPublicKitten(kitten) {
  return {
    slug: kitten.slug,
    name: kitten.name,
    status: kitten.status,
    age: kitten.age,
    coat: kitten.coat,
    energyLevel: kitten.energyLevel,
    homeFit: kitten.homeFit,
    shortDescription: kitten.shortDescription,
    temperament: kitten.temperament,
    feedingRoutine: kitten.feedingRoutine,
    healthNotes: kitten.healthNotes,
    images: kitten.images,
    featuredImage: kitten.featuredImage,
    profilePage: kitten.profilePage,
    dailyRhythm: kitten.dailyRhythm,
    idealHome: kitten.idealHome,
  };
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, passwordHash) {
  const [salt, storedHash] = String(passwordHash).split(":");
  if (!salt || !storedHash) {
    return false;
  }
  const currentHash = crypto.scryptSync(password, salt, 64).toString("hex");
  return crypto.timingSafeEqual(Buffer.from(storedHash, "hex"), Buffer.from(currentHash, "hex"));
}

function clean(value) {
  return String(value || "").trim();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ""));
}

function meetsPasswordPolicy(password) {
  const value = String(password || "");
  return value.length >= 8 && /[A-Za-z]/.test(value) && /\d/.test(value);
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function normalizeSameSiteValue(value) {
  const normalized = String(value || "Lax").trim().toLowerCase();
  if (normalized === "strict") {
    return "Strict";
  }
  if (normalized === "none") {
    return "None";
  }
  return "Lax";
}

function slugify(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function displayDate(dateValue) {
  if (!dateValue) {
    return "--";
  }
  return new Date(dateValue).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

function formatTime(date) {
  return date.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function describeMongoTarget(uri, dbName) {
  try {
    const parsed = new URL(uri);
    const hosts = parsed.host || "unknown-host";
    return `${hosts}/${dbName}`;
  } catch (_error) {
    return `database "${dbName}"`;
  }
}

function describeMongoConnectionError(error) {
  const baseMessage = clean(error?.message) || "Unknown MongoDB connection error.";
  const serverErrors = collectMongoServerErrors(error);

  if (serverErrors.some((message) => /tlsv1 alert internal error|ssl3_read_bytes/i.test(message))) {
    const hostList = extractMongoServerAddresses(error);
    const hostSummary = hostList.length ? ` Atlas hosts reached: ${hostList.join(", ")}.` : "";
    return `TLS handshake with MongoDB Atlas failed after DNS and TCP succeeded.${hostSummary} This usually points to VPN/proxy SSL inspection, antivirus HTTPS scanning, a machine TLS policy problem, or an Atlas-side TLS issue. Try another network, disable SSL inspection, and verify the cluster is healthy in Atlas.`;
  }

  if (serverErrors.some((message) => /unexpected or badly formatted|sspi failed/i.test(message))) {
    return "Windows TLS failed while negotiating with MongoDB Atlas. Try another network, disable antivirus HTTPS inspection, and verify the machine clock and TLS settings.";
  }

  return baseMessage;
}

function collectMongoServerErrors(error) {
  const serverDescriptions = error?.reason?.servers instanceof Map
    ? Array.from(error.reason.servers.values())
    : [];

  return serverDescriptions
    .map((server) => clean(server?.error?.message) || clean(server?.error?.cause?.message))
    .filter(Boolean);
}

function extractMongoServerAddresses(error) {
  if (!(error?.reason?.servers instanceof Map)) {
    return [];
  }

  return Array.from(error.reason.servers.keys());
}

async function initializeDataStore() {
  if (FORCE_LOCAL_DATA_STORE) {
    activateLocalDataStore(loadSeedStore());
    console.warn(`FORCE_LOCAL_DATA_STORE=true. Using local data store at ${STORE_FILE}.`);
    return;
  }

  if (!MONGODB_URI) {
    activateLocalDataStore(loadSeedStore());
    console.warn(`MONGODB_URI is not set. Using local data store at ${STORE_FILE}.`);
    return;
  }

  try {
    await connectToDatabase();
    databaseMode = "mongo";
    console.log(`MongoDB connected: ${describeMongoTarget(MONGODB_URI, MONGODB_DB_NAME)}`);
    await bootstrapDatabase();
    console.log("Database seeded and ready.");
  } catch (error) {
    await disconnectMongoQuietly();
    activateLocalDataStore(loadSeedStore());
    console.warn(`MongoDB connection failed. Using local data store at ${STORE_FILE}. ${describeMongoConnectionError(error)}`);
  }
}

async function disconnectMongoQuietly() {
  if (mongoose.connection.readyState === 0) {
    return;
  }

  try {
    await mongoose.disconnect();
  } catch (_error) {
    // Ignore disconnect cleanup failures.
  }
}

async function startServer() {
  await initializeDataStore();

  app.listen(PORT, () => {
    console.log(`Whisker Haven backend running on http://localhost:${PORT}`);
    if (databaseMode === "local") {
      console.log(`Local data store ready: ${STORE_FILE}`);
    }
  });
}

startServer().catch((error) => {
  console.error("Failed to start Whisker Haven backend.", error);
  process.exit(1);
});
