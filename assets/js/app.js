const DEFAULT_LOCAL_API_PORT = "3000";

function getConfiguredApiOrigin() {
  const metaOrigin = document.querySelector('meta[name="api-origin"]')?.content?.trim();
  if (metaOrigin) {
    return metaOrigin.replace(/\/+$/g, "");
  }

  const globalOrigin =
    typeof window !== "undefined" && typeof window.__WHISKER_API_ORIGIN__ === "string"
      ? window.__WHISKER_API_ORIGIN__.trim()
      : "";
  if (globalOrigin) {
    return globalOrigin.replace(/\/+$/g, "");
  }

  const { protocol, hostname, port } = window.location;
  const isLocalHost = hostname === "localhost" || hostname === "127.0.0.1";

  if (protocol === "file:") {
    return `http://localhost:${DEFAULT_LOCAL_API_PORT}`;
  }

  if (isLocalHost && port && port !== DEFAULT_LOCAL_API_PORT) {
    return `${protocol}//${hostname}:${DEFAULT_LOCAL_API_PORT}`;
  }

  return "";
}

function buildApiUrl(path) {
  if (/^https?:\/\//i.test(path)) {
    return path;
  }

  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  const apiOrigin = getConfiguredApiOrigin();
  return apiOrigin ? `${apiOrigin}${normalizedPath}` : normalizedPath;
}

async function apiRequest(url, options = {}) {
  const requestUrl = buildApiUrl(url);
  const config = {
    credentials: "include",
    ...options,
  };

  if (config.body && !(config.body instanceof FormData) && !config.headers?.["Content-Type"]) {
    config.headers = {
      ...(config.headers || {}),
      "Content-Type": "application/json",
    };
  }

  let response;
  try {
    response = await fetch(requestUrl, config);
  } catch (_error) {
    const backendTarget = getConfiguredApiOrigin() || window.location.origin;
    const error = new Error(`Could not reach the backend at ${backendTarget}. Start the backend with npm start.`);
    error.status = 0;
    throw error;
  }

  let payload = null;
  try {
    payload = await response.json();
  } catch (_error) {
    payload = null;
  }

  if (!response.ok) {
    const runningOnDifferentLocalPort =
      Boolean(getConfiguredApiOrigin()) &&
      (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
    const message =
      payload?.error ||
      (response.status === 405 && runningOnDifferentLocalPort
        ? "The page is running on a static server. Keep the backend running with npm start."
        : `Request failed with status ${response.status}`);
    const error = new Error(message);
    error.status = response.status;
    error.requestId = payload?.requestId || response.headers.get("X-Request-Id");
    error.retryAfter = response.headers.get("Retry-After");
    throw error;
  }

  return payload;
}

function setFeedback(form, message, tone = "info") {
  const target = form.querySelector("[data-form-feedback]");
  if (!target) {
    return;
  }
  target.hidden = false;
  target.textContent = message;
  target.dataset.tone = tone;
}

function getErrorMessage(error) {
  if (!error) {
    return "Something went wrong.";
  }

  if (error.status >= 500 && error.requestId) {
    return `${error.message} Reference: ${error.requestId}`;
  }

  return error.message || "Something went wrong.";
}

function setFormBusy(form, isBusy, pendingLabel = "Working...") {
  const controls = form.querySelectorAll("input, select, textarea, button");
  const submitButton = form.querySelector('button[type="submit"]');

  form.setAttribute("aria-busy", isBusy ? "true" : "false");
  controls.forEach((control) => {
    control.disabled = isBusy;
  });

  if (!submitButton) {
    return;
  }

  if (!submitButton.dataset.originalLabel) {
    submitButton.dataset.originalLabel = submitButton.textContent;
  }

  if (isBusy) {
    submitButton.textContent = pendingLabel;
    submitButton.dataset.busy = "true";
  } else {
    submitButton.textContent = submitButton.dataset.originalLabel;
    delete submitButton.dataset.busy;
  }
}

function requireCard(title) {
  return Array.from(document.querySelectorAll(".dash-card")).find((card) => card.querySelector("h3")?.textContent.trim() === title);
}

function renderRows(tbody, rows) {
  tbody.innerHTML = rows.join("");
}

function renderList(list, items) {
  list.innerHTML = items.map((item) => `<li>${item}</li>`).join("");
}

function getPublicPagePath(path) {
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;

  if (window.location.protocol !== "file:") {
    return normalizedPath;
  }

  const insidePagesDirectory = /\/pages\//i.test(window.location.pathname.replace(/\\/g, "/"));
  if (!insidePagesDirectory) {
    return normalizedPath.replace(/^\//, "");
  }

  if (normalizedPath.startsWith("/pages/")) {
    return normalizedPath.replace(/^\/pages\//, "");
  }

  return `..${normalizedPath}`;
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

function getCurrentPageName() {
  const normalizedPath = window.location.pathname.replace(/\\/g, "/");
  return normalizedPath.split("/").pop() || "";
}

function isLoginPage() {
  return getCurrentPageName() === "login.html";
}

function isSignupPage() {
  return getCurrentPageName() === "signup.html";
}

function isAuthPage() {
  return isLoginPage() || isSignupPage();
}

function isProtectedKittenPage() {
  return /^kitten-[a-z0-9-]+\.html$/i.test(getCurrentPageName());
}

function isAdoptionPage() {
  return getCurrentPageName() === "adopt.html";
}

function getAllowedRolesForCurrentPage() {
  const pageName = getCurrentPageName();
  if (pageName === "user-dashboard.html") {
    return ["user"];
  }
  if (pageName === "admin-dashboard.html") {
    return ["admin", "super-admin"];
  }
  if (pageName === "super-admin-dashboard.html") {
    return ["super-admin"];
  }
  return null;
}

function getRoleRedirectPath(session) {
  const redirectPath = session?.redirectPath || getDashboardPathForRole(session?.user?.role);
  return getPublicPagePath(redirectPath);
}

function normalizeKittenName(name) {
  if (typeof name !== "string") {
    return "";
  }

  const cleanedName = name.trim().replace(/\s+/g, " ");
  return /^[A-Za-z -]{1,40}$/.test(cleanedName) ? cleanedName : "";
}

function normalizeRedirectPath(path) {
  if (typeof path !== "string") {
    return "";
  }

  const trimmedPath = path.trim();
  if (!trimmedPath || trimmedPath.startsWith("//") || /^[a-z]+:/i.test(trimmedPath)) {
    return "";
  }

  let parsedPath;
  try {
    parsedPath = new URL(trimmedPath, "http://whiskerhaven.local");
  } catch (_error) {
    return "";
  }

  if (!/^\/(?:Index\.html|pages\/[a-z0-9-]+\.html)$/i.test(parsedPath.pathname)) {
    return "";
  }

  const normalizedParams = new URLSearchParams();
  if (parsedPath.pathname === "/pages/adopt.html") {
    const kitten = normalizeKittenName(parsedPath.searchParams.get("kitten") || "");
    if (kitten) {
      normalizedParams.set("kitten", kitten);
    }
  }

  const queryString = normalizedParams.toString();
  return `${parsedPath.pathname}${queryString ? `?${queryString}` : ""}`;
}

function getRequestedRedirectPath() {
  const params = new URLSearchParams(window.location.search);
  return normalizeRedirectPath(params.get("redirect") || "");
}

function getPostAuthRedirectPath(fallbackPath) {
  const requestedRedirectPath = getRequestedRedirectPath();
  return getPublicPagePath(requestedRedirectPath || fallbackPath);
}

function buildAuthPageUrl(pagePath, redirectPath, reason = "") {
  const safeRedirectPath = normalizeRedirectPath(redirectPath);
  const query = new URLSearchParams();

  if (safeRedirectPath) {
    query.set("redirect", safeRedirectPath);
  }

  if (reason) {
    query.set("reason", reason);
  }

  const basePath = getPublicPagePath(pagePath);
  const queryString = query.toString();
  return queryString ? `${basePath}?${queryString}` : basePath;
}

function buildProtectedKittenRedirectPath() {
  const pageName = getCurrentPageName();
  return pageName ? `/pages/${pageName}` : "";
}

function buildProtectedAdoptionRedirectPath() {
  const kitten = normalizeKittenName(new URLSearchParams(window.location.search).get("kitten") || "");
  return kitten ? `/pages/adopt.html?kitten=${encodeURIComponent(kitten)}` : "/pages/adopt.html";
}

function getProtectedPageGuard() {
  if (isProtectedKittenPage()) {
    return {
      allowedRoles: null,
      reason: "kitten",
      redirectPath: buildProtectedKittenRedirectPath(),
    };
  }

  if (isAdoptionPage()) {
    return {
      allowedRoles: ["user"],
      reason: "adoption",
      redirectPath: buildProtectedAdoptionRedirectPath(),
    };
  }

  return null;
}

function buildLogoutUrl() {
  const redirectBase = getConfiguredApiOrigin() || window.location.origin;
  const redirectUrl = new URL("/pages/login.html", `${redirectBase}/`).toString();
  return buildApiUrl(`/api/auth/logout?redirect=${encodeURIComponent(redirectUrl)}`);
}

function updateLogoutLinks() {
  const logoutUrl = buildLogoutUrl();
  document.querySelectorAll('a[href^="/api/auth/logout"]').forEach((link) => {
    link.href = logoutUrl;
  });
}

function setGuestHeaderActions() {
  const loginPath = getPublicPagePath("/pages/login.html");
  const signupPath = getPublicPagePath("/pages/signup.html");

  document.querySelectorAll(".header-actions").forEach((container) => {
    container.innerHTML = `
      <a class="button ghost" href="${loginPath}">Login</a>
      <a class="button" href="${signupPath}">Sign Up</a>
    `;
  });
}

function setAuthenticatedHeaderActions(user) {
  const dashboardPath = getPublicPagePath(getDashboardPathForRole(user.role));
  const logoutUrl = buildLogoutUrl();

  document.querySelectorAll(".header-actions").forEach((container) => {
    container.innerHTML = `
      <a class="button ghost" href="${dashboardPath}">Dashboard</a>
      <a class="button" href="${logoutUrl}">Log out</a>
    `;
  });
}

function protectPublicKittenLinks() {
  document.querySelectorAll(".kitten-card-link[href]").forEach((link) => {
    const originalHref = link.dataset.publicHref || link.getAttribute("href") || "";
    const normalizedHref = originalHref.replace(/^\.?\//, "");

    if (!/^kitten-[a-z0-9-]+\.html$/i.test(normalizedHref)) {
      return;
    }

    link.dataset.publicHref = normalizedHref;
    link.href = buildAuthPageUrl("/pages/login.html", `/pages/${normalizedHref}`, "kitten");
  });
}

function restorePublicKittenLinks() {
  document.querySelectorAll(".kitten-card-link[data-public-href]").forEach((link) => {
    link.href = link.dataset.publicHref;
  });
}

function protectAdoptionLinks() {
  document.querySelectorAll('a[href*="adopt.html"]').forEach((link) => {
    const originalHref = link.dataset.adoptionHref || link.getAttribute("href") || "";
    const normalizedTarget = normalizeRedirectPath(
      originalHref.startsWith("/pages/") ? originalHref : `/pages/${originalHref.replace(/^\.?\//, "")}`,
    );

    if (!normalizedTarget.startsWith("/pages/adopt.html")) {
      return;
    }

    link.dataset.adoptionHref = originalHref;
    link.href = buildAuthPageUrl("/pages/login.html", normalizedTarget, "adoption");
  });
}

function restoreAdoptionLinks() {
  document.querySelectorAll("a[data-adoption-href]").forEach((link) => {
    link.href = link.dataset.adoptionHref;
  });
}

function hydrateAuthEntryUi() {
  if (!isAuthPage()) {
    return;
  }

  const requestedRedirectPath = getRequestedRedirectPath();
  const reason = new URLSearchParams(window.location.search).get("reason");
  const messageTarget = document.querySelector("[data-auth-gate-message]");
  const switchLinks = document.querySelectorAll("[data-auth-switch]");

  switchLinks.forEach((link) => {
    const targetPage = link.getAttribute("href");
    if (!targetPage) {
      return;
    }

    const normalizedTargetPage = targetPage.startsWith("/pages/") ? targetPage : `/pages/${targetPage.replace(/^\.?\//, "")}`;
    link.href = buildAuthPageUrl(normalizedTargetPage, requestedRedirectPath, reason || "");
  });

  if (!messageTarget || !requestedRedirectPath) {
    return;
  }

  if (reason === "kitten") {
    messageTarget.textContent = isSignupPage()
      ? "Create an account or sign in to open kitten profiles and continue with adoption steps."
      : "Sign in or create an account to open kitten profiles and continue with adoption steps.";
  } else if (reason === "adoption") {
    messageTarget.textContent = isSignupPage()
      ? "Create an account or sign in to start your adoption application."
      : "Sign in or create an account to start your adoption application.";
  } else {
    messageTarget.textContent = "Sign in to continue where you left off.";
  }

  messageTarget.dataset.tone = "info";
  messageTarget.hidden = false;
}

async function hydrateSessionUi() {
  updateLogoutLinks();
  const allowedRoles = getAllowedRolesForCurrentPage();
  const protectedPageGuard = getProtectedPageGuard();
  const hasHeaderActions = Boolean(document.querySelector(".header-actions"));
  let sessionCheckFailed = false;

  try {
    const session = await apiRequest("/api/session");
    if (session?.authenticated && session.user) {
      restorePublicKittenLinks();
      restoreAdoptionLinks();

      if (hasHeaderActions) {
        setAuthenticatedHeaderActions(session.user);
      }

      if (isAuthPage()) {
        window.location.replace(getPostAuthRedirectPath(session.redirectPath || getDashboardPathForRole(session.user.role)));
        return { redirected: true, user: session.user };
      }

      if (protectedPageGuard?.allowedRoles && !protectedPageGuard.allowedRoles.includes(session.user.role)) {
        window.location.replace(getRoleRedirectPath(session));
        return { redirected: true, user: session.user };
      }

      if (allowedRoles && !allowedRoles.includes(session.user.role)) {
        window.location.replace(getRoleRedirectPath(session));
        return { redirected: true, user: session.user };
      }

      return { user: session.user };
    }
  } catch (_error) {
    sessionCheckFailed = true;
    // Keep public pages usable if the session check fails.
  }

  if (allowedRoles && !sessionCheckFailed) {
    window.location.replace(getPublicPagePath("/pages/login.html"));
    return { redirected: true };
  }

  if (protectedPageGuard) {
    window.location.replace(buildAuthPageUrl("/pages/login.html", protectedPageGuard.redirectPath, protectedPageGuard.reason));
    return { redirected: true };
  }

  if (hasHeaderActions) {
    setGuestHeaderActions();
  }

  return null;
}

function attachLoginForm() {
  const form = document.querySelector("[data-login-form]");
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);

    try {
      setFormBusy(form, true, "Signing in...");
      const result = await apiRequest("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({
          email: formData.get("email"),
          password: formData.get("password"),
        }),
      });
      setFeedback(form, result.message, "success");
      window.location.href = getPostAuthRedirectPath(result.redirectPath);
    } catch (error) {
      setFeedback(form, getErrorMessage(error), "error");
    } finally {
      setFormBusy(form, false);
    }
  });
}

function attachSignupForm() {
  const form = document.querySelector("[data-signup-form]");
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);
    const password = String(formData.get("password") || "");
    const confirmPassword = String(formData.get("confirmPassword") || "");

    if (password !== confirmPassword) {
      setFeedback(form, "Passwords do not match.", "error");
      return;
    }

    try {
      setFormBusy(form, true, "Creating account...");
      const result = await apiRequest("/api/auth/signup", {
        method: "POST",
        body: JSON.stringify({
          firstName: formData.get("firstName"),
          lastName: formData.get("lastName"),
          email: formData.get("email"),
          password,
        }),
      });
      setFeedback(form, result.message, "success");
      window.location.href = getPostAuthRedirectPath(result.redirectPath);
    } catch (error) {
      setFeedback(form, getErrorMessage(error), "error");
    } finally {
      setFormBusy(form, false);
    }
  });
}

function attachAdoptionForm() {
  const form = document.querySelector("[data-adoption-form]");
  if (!form) return;

  const preferredKittenField = form.querySelector('select[name="preferredKitten"]');
  if (preferredKittenField) {
    const requestedKitten = normalizeKittenName(new URLSearchParams(window.location.search).get("kitten") || "");
    const matchingOption = Array.from(preferredKittenField.options).find(
      (option) => option.value.toLowerCase() === requestedKitten.toLowerCase(),
    );
    if (matchingOption) {
      preferredKittenField.value = matchingOption.value;
    }
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);

    try {
      setFormBusy(form, true, "Submitting...");
      const result = await apiRequest("/api/applications", {
        method: "POST",
        body: JSON.stringify({
          firstName: formData.get("firstName"),
          lastName: formData.get("lastName"),
          email: formData.get("email"),
          phone: formData.get("phone"),
          preferredKitten: formData.get("preferredKitten"),
          housingType: formData.get("housingType"),
          homeRoutine: formData.get("homeRoutine"),
          petExperience: formData.get("petExperience"),
        }),
      });
      setFeedback(form, result.message, "success");
      form.reset();
    } catch (error) {
      if (await handleProtectedError(error)) {
        return;
      }
      setFeedback(form, getErrorMessage(error), "error");
    } finally {
      setFormBusy(form, false);
    }
  });
}

function attachContactForm() {
  const form = document.querySelector("[data-contact-form]");
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);

    try {
      setFormBusy(form, true, "Sending...");
      const result = await apiRequest("/api/messages", {
        method: "POST",
        body: JSON.stringify({
          name: formData.get("name"),
          email: formData.get("email"),
          category: formData.get("category"),
          message: formData.get("message"),
        }),
      });
      setFeedback(form, result.message, "success");
      form.reset();
    } catch (error) {
      setFeedback(form, getErrorMessage(error), "error");
    } finally {
      setFormBusy(form, false);
    }
  });
}

function attachAdminForm() {
  const form = document.querySelector("[data-admin-kitten-form]");
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);

    try {
      setFormBusy(form, true, "Saving listing...");
      const result = await apiRequest("/api/admin/kittens", {
        method: "POST",
        body: formData,
      });
      setFeedback(form, result.message, "success");
      form.reset();
      loadAdminDashboard();
    } catch (error) {
      setFeedback(form, getErrorMessage(error), "error");
    } finally {
      setFormBusy(form, false);
    }
  });
}

function attachSuperAdminForm() {
  const form = document.querySelector("[data-super-admin-form]");
  if (!form) return;

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(form);

    try {
      setFormBusy(form, true, "Creating admin account...");
      const result = await apiRequest("/api/super-admin/admin-accounts", {
        method: "POST",
        body: JSON.stringify({
          firstName: formData.get("firstName"),
          lastName: formData.get("lastName"),
          email: formData.get("email"),
          password: formData.get("password"),
          primaryScope: formData.get("primaryScope"),
          publishingRights: formData.get("publishingRights"),
          applicationVisibility: formData.get("applicationVisibility"),
        }),
      });
      setFeedback(form, result.message, "success");
      form.reset();
      loadSuperAdminDashboard();
    } catch (error) {
      setFeedback(form, getErrorMessage(error), "error");
    } finally {
      setFormBusy(form, false);
    }
  });
}

async function handleProtectedError(error) {
  if (error.status !== 401 && error.status !== 403) {
    return false;
  }

  const protectedPageGuard = getProtectedPageGuard();

  try {
    const session = await apiRequest("/api/session");
    if (session?.authenticated && session.user) {
      window.location.href = getRoleRedirectPath(session);
      return true;
    }
  } catch (_error) {
    // Fall through to login redirect.
  }

  if (protectedPageGuard) {
    window.location.href = buildAuthPageUrl("/pages/login.html", protectedPageGuard.redirectPath, protectedPageGuard.reason);
    return true;
  }

  window.location.href = getPublicPagePath("/pages/login.html");
  return true;
}

async function loadUserDashboard() {
  if (!document.body.classList.contains("dashboard-page") || !window.location.pathname.endsWith("user-dashboard.html")) return;

  try {
    const data = await apiRequest("/api/dashboard/user");
    document.querySelector(".sidebar-tag").textContent = `Signed in as ${data.currentUser.firstName} ${data.currentUser.lastName}`;
    document.querySelector(".dashboard-topbar h1").textContent = `Welcome back, ${data.currentUser.firstName}.`;

    const metricCards = document.querySelectorAll(".metric-grid .metric-card");
    metricCards[0].querySelector("strong").textContent = data.metrics.activeApplication;
    metricCards[0].querySelector(".muted").textContent = data.metrics.activeApplicationStatus;
    metricCards[1].querySelector("strong").textContent = data.metrics.meetupDate;
    metricCards[1].querySelector(".muted").textContent = data.metrics.meetupLabel;
    metricCards[2].querySelector("strong").textContent = data.metrics.savedKittensCount;
    metricCards[2].querySelector(".muted").textContent = data.metrics.savedKittensLabel;
    metricCards[3].querySelector("strong").textContent = data.metrics.profileCompletion;
    metricCards[3].querySelector(".muted").textContent = data.metrics.profileCompletionLabel;

    const applicationCard = requireCard("Application progress");
    applicationCard.querySelector("p.muted").textContent = data.applicationProgress.summary;
    applicationCard.querySelector(".progress span").style.width = `${data.applicationProgress.progress}%`;
    renderList(applicationCard.querySelector(".timeline-list"), data.applicationProgress.timeline.map((line) => {
      const [label, value] = line.split(": ");
      return `<strong>${label}:</strong> ${value}`;
    }));

    const savedCard = requireCard("Saved kittens");
    renderRows(savedCard.querySelector("tbody"), data.savedKittens.map((kitten) => `<tr><td>${kitten.name}</td><td>${kitten.status}</td><td>${kitten.fit}</td></tr>`));

    const visitCard = requireCard("Upcoming visit");
    if (data.upcomingVisit) {
      renderList(visitCard.querySelector(".schedule-list"), [
        `<strong>Date:</strong> ${data.upcomingVisit.date}`,
        `<strong>Time:</strong> ${data.upcomingVisit.time}`,
        `<strong>Advisor:</strong> ${data.upcomingVisit.advisor}`,
      ]);
    }

    const prepCard = requireCard("Preparation checklist");
    renderList(prepCard.querySelector(".check-list"), data.prepChecklist);
  } catch (error) {
    if (!(await handleProtectedError(error))) {
      console.error(error);
    }
  }
}

async function loadAdminDashboard() {
  if (!document.body.classList.contains("dashboard-page") || !window.location.pathname.endsWith("admin-dashboard.html")) return;

  try {
    const data = await apiRequest("/api/dashboard/admin");
    document.querySelector(".sidebar-tag").textContent = `Signed in as ${data.currentUser.firstName} ${data.currentUser.lastName}`;
    document.querySelectorAll("[data-super-admin-only]").forEach((element) => {
      element.hidden = data.currentUser.role !== "super-admin";
    });
    const metricCards = document.querySelectorAll(".metric-grid .metric-card");
    metricCards[0].querySelector("strong").textContent = data.metrics.openApplications;
    metricCards[0].querySelector(".muted").textContent = data.metrics.openApplicationsLabel;
    metricCards[1].querySelector("strong").textContent = data.metrics.availableKittens;
    metricCards[1].querySelector(".muted").textContent = data.metrics.availableKittensLabel;
    metricCards[2].querySelector("strong").textContent = data.metrics.visitsBooked;
    metricCards[2].querySelector(".muted").textContent = data.metrics.visitsBookedLabel;
    metricCards[3].querySelector("strong").textContent = data.metrics.capacity;
    metricCards[3].querySelector(".muted").textContent = data.metrics.capacityLabel;

    renderRows(requireCard("Recent applications").querySelector("tbody"), data.recentApplications.map((entry) => `<tr><td>${entry.applicant}</td><td>${entry.kitten}</td><td>${entry.status}</td></tr>`));
    renderList(requireCard("Listing health").querySelector(".timeline-list"), data.listingHealth.map((line) => {
      const [name, detail] = line.split(": ");
      return `<strong>${name}:</strong> ${detail}`;
    }));
    renderList(requireCard("Tasks for today").querySelector(".check-list"), data.tasks);

    const capacityCard = requireCard("Capacity and care");
    capacityCard.querySelector("p.muted").textContent = data.capacityAndCare.summary;
    capacityCard.querySelector(".progress span").style.width = `${data.capacityAndCare.progress}%`;
    capacityCard.querySelector(".helper").textContent = data.capacityAndCare.recommendation;
  } catch (error) {
    if (!(await handleProtectedError(error))) {
      console.error(error);
    }
  }
}

async function loadSuperAdminDashboard() {
  if (!document.body.classList.contains("dashboard-page") || !window.location.pathname.endsWith("super-admin-dashboard.html")) return;

  try {
    const data = await apiRequest("/api/dashboard/super-admin");
    document.querySelector(".sidebar-tag").textContent = `Signed in as ${data.currentUser.firstName} ${data.currentUser.lastName}`;
    const metricCards = document.querySelectorAll(".metric-grid .metric-card");
    metricCards[0].querySelector("strong").textContent = data.metrics.totalApplications;
    metricCards[0].querySelector(".muted").textContent = data.metrics.totalApplicationsLabel;
    metricCards[1].querySelector("strong").textContent = data.metrics.liveStaffAccounts;
    metricCards[1].querySelector(".muted").textContent = data.metrics.liveStaffAccountsLabel;
    metricCards[2].querySelector("strong").textContent = data.metrics.escalationsWaiting;
    metricCards[2].querySelector(".muted").textContent = data.metrics.escalationsWaitingLabel;
    metricCards[3].querySelector("strong").textContent = data.metrics.platformHealth;
    metricCards[3].querySelector(".muted").textContent = data.metrics.platformHealthLabel;

    const tables = document.querySelectorAll(".data-table tbody");
    renderRows(tables[0], data.approvalQueue.map((entry) => `<tr><td>${entry.request}</td><td>${entry.owner}</td><td>${entry.status}</td></tr>`));
    renderList(requireCard("Audit log highlights").querySelector(".timeline-list"), data.auditHighlights.map((line) => {
      const [time, detail] = line.split(": ");
      return `<strong>${time}:</strong> ${detail}`;
    }));
    const teamCard = requireCard("Team health and compliance");
    teamCard.querySelector("p.muted").textContent = data.teamHealth.summary;
    teamCard.querySelector(".progress span").style.width = `${data.teamHealth.progress}%`;
    renderList(teamCard.querySelector(".check-list"), data.teamHealth.checklist);
    renderRows(tables[1], data.alerts.map((entry) => `<tr><td>${entry.area}</td><td>${entry.issue}</td><td>${entry.nextStep}</td></tr>`));
    renderRows(tables[2], data.staffMembers.map((entry) => `<tr><td>${entry.name}</td><td>${entry.roleType}</td><td>${entry.primaryScope}</td></tr>`));
  } catch (error) {
    if (!(await handleProtectedError(error))) {
      console.error(error);
    }
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  protectPublicKittenLinks();
  protectAdoptionLinks();
  hydrateAuthEntryUi();
  const sessionState = await hydrateSessionUi();
  if (sessionState?.redirected) {
    return;
  }

  attachLoginForm();
  attachSignupForm();
  attachAdoptionForm();
  attachContactForm();
  attachAdminForm();
  attachSuperAdminForm();
  loadUserDashboard();
  loadAdminDashboard();
  loadSuperAdminDashboard();
});
