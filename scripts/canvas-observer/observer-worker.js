import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const BASE_URL = (process.env.FOUR_POINT_O_BASE_URL || "https://4-0-iota.vercel.app").replace(/\/$/, "");
const WORKER_SECRET = process.env.OBSERVER_WORKER_SECRET || "";
const TIMEOUT = 20_000;

if (!WORKER_SECRET) throw new Error("OBSERVER_WORKER_SECRET is not configured.");

async function apiJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      Authorization: `Bearer ${WORKER_SECRET}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    },
    signal: AbortSignal.timeout(30_000)
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.code ? data.error + " [" + data.code + "]" : (data.error || "4.0 API returned " + response.status));
    error.status = response.status;
    error.code = data.code || "";
    error.retryAfterMs = Number(data.retryAfterMs) || 0;
    throw error;
  }
  return data;
}

function stopCode(page) {
  const url = page.url().toLowerCase();
  if (/saml|sso|oauth|openid|mfa|two.factor|verify/.test(url)) return "login_challenge";
  return null;
}

async function saveParentLoginDiagnostics(page) {
  const directory = "artifacts/canvas-parent-login";
  await mkdir(directory, { recursive: true });
  const frames = await Promise.all(page.frames().map(async (frame, index) => {
    try {
      return await frame.evaluate(({ index }) => {
        const clean = value => String(value || "").replace(/\s+/g, " ").trim().slice(0, 5000);
        const controls = [...document.querySelectorAll('a,button,input,[role="link"],[role="button"],[role="textbox"],[role="combobox"],[role="option"]')].slice(0, 250).map(element => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return {
            tag: element.tagName.toLowerCase(),
            type: element.getAttribute("type"),
            label: clean([element.innerText, element.getAttribute("aria-label"), element.getAttribute("title"), element.getAttribute("placeholder")].filter(Boolean).join(" ")).slice(0, 180),
            visible: rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" && style.display !== "none",
            disabled: Boolean(element.disabled),
            hrefPath: element instanceof HTMLAnchorElement ? (element.pathname || "") : null
          };
        });
        return {
          index,
          url: location.origin + location.pathname,
          title: document.title,
          readyState: document.readyState,
          bodyText: clean(document.body?.innerText),
          courseLinks: [...document.querySelectorAll('a[href]')].filter(link => {
            const path = link.pathname || "";
            const label = clean(link.innerText || link.getAttribute("aria-label"));
            return link.getClientRects().length > 0 &&
              (/\/courses(?:\/|$)/i.test(path) || /course/i.test(label));
          }).slice(0, 100).map(link => ({
            text: clean(link.innerText || link.getAttribute("aria-label")).slice(0, 180),
            hrefPath: link.pathname || ""
          })),
          controls
        };
      }, { index });
    } catch (error) {
      return { index, frameUrl: frame.url().split("?")[0], evaluationError: String(error.message || error).slice(0, 300) };
    }
  }));
  const diagnostics = {
    capturedAt: new Date().toISOString(),
    pageUrl: page.url().split("?")[0],
    pageTitle: await page.title().catch(() => ""),
    navigationCheckpoints: page.__loginCheckpoints || [],
    frames
  };
  await writeFile(`${directory}/diagnostics.json`, JSON.stringify(diagnostics, null, 2));
  await page.screenshot({ path: `${directory}/login-page.png`, fullPage: true, animations: "disabled" }).catch(async error => {
    diagnostics.screenshotError = String(error.message || error).slice(0, 300);
    await writeFile(`${directory}/diagnostics.json`, JSON.stringify(diagnostics, null, 2));
  });
  console.error("Parent login diagnostics saved to", directory);
}

async function signInAsParent(page, school, credentials) {
  const origin = `https://${school.canvasDomain}`;
  const loginPath = school.canvasLoginPath || "/login/canvas";
  if (!loginPath.startsWith("/") || loginPath.startsWith("//") || loginPath.includes("..")) {
    throw new Error("invalid_school_login_path");
  }

  await page.goto(new URL(loginPath, origin).toString(), {
    waitUntil: "domcontentloaded",
    timeout: TIMEOUT
  });
  await page.waitForTimeout(1500);

  // Record navigation checkpoints without collecting form values or credentials.
  page.__loginCheckpoints = [];
  const checkpoint = async label => {
    const snapshot = await page.evaluate(label => ({
      label,
      url: location.origin + location.pathname,
      title: document.title,
      readyState: document.readyState,
      bodyText: String(document.body?.innerText || "").replace(/\\s+/g, " ").trim().slice(0, 900),
      links: [...document.querySelectorAll('a[href]')].slice(0, 30).map(link => ({
        text: String(link.innerText || link.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 100),
        hrefPath: link.pathname,
        visible: link.getClientRects().length > 0
      })),
      inputs: [...document.querySelectorAll("input")].slice(0, 20).map(input => ({
        type: input.type,
        name: input.name || null,
        id: input.id || null,
        visible: input.getClientRects().length > 0
      }))
    }), label).catch(error => ({ label, snapshotError: String(error.message || error).slice(0, 200) }));
    page.__loginCheckpoints.push(snapshot);
    console.error("Canvas login checkpoint:", JSON.stringify(snapshot));
  };

  const usernameSelectors = [
    "#pseudonym_session_unique_id",
    "input[name='pseudonym_session[unique_id]']",
    "#username"
  ];
  const passwordSelectors = [
    "#pseudonym_session_password",
    "input[name='pseudonym_session[password]']",
    "#password"
  ];
  const firstVisible = async selectors => {
    for (const selector of selectors) {
      const locator = page.locator(selector).first();
      if (await locator.isVisible().catch(() => false)) return locator;
    }
    return null;
  };
  const hasDirectLoginForm = async () =>
    Boolean(await firstVisible(usernameSelectors)) && Boolean(await firstVisible(passwordSelectors));

  await checkpoint("initial_login_route");

  // Some districts land directly on the standard Canvas username/password form.
  // Use it as-is; only follow Parent-specific navigation when no login form exists.
  let directLoginForm = await hasDirectLoginForm();
  console.error("Canvas direct login form:", JSON.stringify({ found: directLoginForm }));

  if (!directLoginForm) {
    const existingAccountLink = page.locator('a[href="/login/canvas"]').filter({
      hasText: "Log in"
    }).first();
    const linkCount = await page.locator('a[href="/login/canvas"]').count();
    const linkVisible = await existingAccountLink.isVisible().catch(() => false);
    console.error("Canvas existing-account link:", JSON.stringify({ count: linkCount, visible: linkVisible }));

    if (linkVisible) {
      const href = await existingAccountLink.getAttribute("href");
      if (!href) throw new Error("unsupported_parent_login");
      const loginUrl = new URL(href, page.url());
      if (loginUrl.hostname !== school.canvasDomain || loginUrl.protocol !== "https:") {
        throw new Error("external_login_flow_blocked");
      }
      await checkpoint("before_existing_account_click");
      await existingAccountLink.click({ timeout: 10000 });
      await page.waitForURL(url => url.hostname === school.canvasDomain && url.pathname === "/login/canvas", { timeout: 10000 }).catch(() => {});
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await page.waitForTimeout(750);
      await checkpoint("after_existing_account_click");
    } else {
      // Retain support for schools that explicitly present a Parent login choice.
      const controlSelector = 'a, button, [role="link"], [role="button"]';
      let parentControl = null;
      for (const frame of page.frames()) {
        const controls = frame.locator(controlSelector);
        const candidates = await controls.evaluateAll(elements => elements.map((element, index) => {
          const style = getComputedStyle(element);
          const label = [
            element.innerText,
            element.getAttribute("aria-label"),
            element.getAttribute("title")
          ].filter(Boolean).join(" ").replace(/\\s+/g, " ").trim();
          return {
            index,
            label,
            visible: element.getClientRects().length > 0 &&
              style.visibility !== "hidden" && style.display !== "none"
          };
        }).filter(item => item.visible && /parent/i.test(item.label)));
        if (candidates.length) {
          parentControl = { frame, index: candidates[0].index };
          break;
        }
      }
      if (!parentControl) {
        await checkpoint("no_parent_control_found");
        throw new Error("unsupported_parent_login");
      }
      await checkpoint("before_parent_control_click");
      await parentControl.frame.locator(controlSelector).nth(parentControl.index).click();
      await page.waitForLoadState("domcontentloaded").catch(() => {});
      await page.waitForTimeout(750);
      await checkpoint("after_parent_control_click");
    }
  }

  const username = await firstVisible(usernameSelectors);
  const password = await firstVisible(passwordSelectors);
  if (!username || !password) {
    await checkpoint("expected_canvas_login_fields_not_found");
    throw new Error(stopCode(page) || "unsupported_parent_login");
  }

  await checkpoint("canvas_login_fields_found");
  const formAction = await username.evaluate(input => input.form?.action || location.href);
  const parsedFormAction = new URL(formAction, page.url());
  if (parsedFormAction.protocol !== "https:" || parsedFormAction.hostname !== school.canvasDomain) {
    throw new Error("external_login_flow_blocked");
  }

  await username.fill(credentials.username);
  await password.fill(credentials.password);
  const submit = username.locator("xpath=ancestor::form[1]").locator("button[type='submit'], input[type='submit']").first();
  if (!(await submit.isVisible().catch(() => false))) throw new Error("unsupported_parent_login");
  await submit.click();
  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(1500);

  const challenge = stopCode(page);
  if (challenge) throw new Error(challenge);
  if (new URL(page.url()).hostname !== school.canvasDomain) throw new Error("external_login_flow_blocked");
  if (await page.locator("input[type='password']").isVisible().catch(() => false)) {
    const text = (await page.locator("body").innerText().catch(() => "")).toLowerCase();
    if (/captcha|verification code|authenticator|multi.factor|two.factor|security challenge/.test(text)) {
      throw new Error("login_challenge");
    }
    throw new Error("parent_login_failed");
  }
}

async function selectObservedStudentWithPicker(page, canvasUserId, displayName, selector) {
  const tag = await selector.evaluate(element => element.tagName.toLowerCase());
  if (tag === "select") {
    const option = await selector.locator("option").evaluateAll((options, wanted) =>
      options.find(item => item.value === wanted || item.getAttribute("data-user-id") === wanted)?.value || null,
      String(canvasUserId)
    );
    if (!option) throw new Error("student_identity_option_missing");
    await selector.selectOption(option);
  } else {
    const currentId = await selector.getAttribute("data-observed-user-id")
      || await selector.getAttribute("data-selected-user-id");
    if (currentId !== String(canvasUserId)) {
      await selector.click();
      // This Canvas Observer picker exposes accessible option labels, but not
      // the numeric Canvas user ID as a DOM attribute. Match the exact,
      // previously verified display name from the worker configuration.
      const normalizeName = value => String(value || "").replace(/\\s+/g, " ").trim().toLocaleLowerCase();
      const expectedName = normalizeName(displayName);
      if (!expectedName) throw new Error("student_identity_option_missing");
      const options = page.getByRole("option");
      const optionCount = await options.count();
      let matchedIndex = -1;
      for (let index = 0; index < optionCount; index += 1) {
        const option = options.nth(index);
        const label = normalizeName(await option.innerText().catch(() => ""));
        if (label === expectedName || label.startsWith(expectedName + " ")) {
          matchedIndex = index;
          break;
        }
      }
      if (matchedIndex < 0) {
        console.error("Canvas student-picker option diagnostics:", JSON.stringify({
          expanded: await selector.getAttribute("aria-expanded"),
          optionCount,
          expectedNamePresent: Boolean(expectedName)
        }));
        throw new Error("student_identity_option_missing");
      }
      const option = options.nth(matchedIndex);
      if (await option.getAttribute("aria-selected") !== "true") {
        await option.click();
        await page.waitForTimeout(300);
        // Reopen only if Canvas closed the menu, so the selected accessible
        // option can be checked after the selection change.
        if (await selector.getAttribute("aria-expanded") !== "true") {
          await selector.click();
          await page.getByRole("option").first().waitFor({ state: "visible", timeout: 5000 });
        }
      }
    }
  }

  await page.waitForLoadState("domcontentloaded").catch(() => {});
  await page.waitForTimeout(300);
  const confirmed = await selector.evaluate((element, wanted) => {
    if (element.tagName.toLowerCase() === "select") {
      const option = element.selectedOptions?.[0];
      return element.value === wanted || option?.getAttribute("data-user-id") === wanted;
    }
    return element.getAttribute("data-observed-user-id") === wanted ||
      element.getAttribute("data-selected-user-id") === wanted;
  }, String(canvasUserId));
  if (!confirmed) {
    // Canvas's accessible option is the identity confirmation when it does
    // not expose a numeric ID in the DOM. The API ingest lease independently
    // binds the resulting sync to the verified Canvas user ID.
    const selectedName = await page.getByRole("option").evaluateAll((items, expected) => {
      const normalize = value => String(value || "").replace(/\\s+/g, " ").trim().toLocaleLowerCase();
      return items.some(item => item.getAttribute("aria-selected") === "true" &&
        (normalize(item.innerText) === normalize(expected) ||
         normalize(item.innerText).startsWith(normalize(expected) + " ")));
    }, displayName).catch(() => false);
    if (!selectedName) throw new Error("student_identity_not_confirmed");
  }
}

async function selectObservedStudent(page, canvasUserId, displayName) {
  const selector = page.locator('[data-testid="observed-student-dropdown"]').first();
  // Canvas can render the dashboard first and mount the Observer student picker
  // afterward. Wait for the actual control, then continue with identity checks.
  const pickerAppeared = await selector.waitFor({ state: "visible", timeout: 20000 })
    .then(() => true)
    .catch(() => false);
  if (!pickerAppeared) {
    // Canvas may still be rendering its dashboard after the login redirect.
    // Wait for the document and visible page text to settle before capturing evidence.
    await page.waitForFunction(() => document.readyState === "complete", { timeout: 15000 }).catch(() => {});
    let previousText = "";
    let stableChecks = 0;
    for (let attempt = 0; attempt < 12 && stableChecks < 3; attempt += 1) {
      const currentText = await page.locator("body").innerText().catch(() => "");
      if (currentText && currentText === previousText) stableChecks += 1;
      else stableChecks = 0;
      previousText = currentText;
      if (stableChecks < 3) await page.waitForTimeout(1000);
    }
    await page.waitForTimeout(1500);
    // Capture only the DOM structure around Canvas's visible student-picker prompt.
    // Do not record form values, student names, or account identifiers.
    const studentPickerCandidates = await page.evaluate(() => {
      const clean = value => String(value || "").replace(/\\s+/g, " ").trim().slice(0, 160);
      const prompts = [...document.querySelectorAll("body *")]
        .filter(element => element.children.length === 0 && /select a student to view/i.test(element.textContent || ""))
        .slice(0, 5);
      return prompts.map(prompt => {
        const ancestors = [];
        let node = prompt;
        for (let depth = 0; node && depth < 5; depth += 1, node = node.parentElement) {
          const controls = [...node.querySelectorAll("button,a,select,[role=button],[role=combobox],[role=listbox],[role=option],input")]
            .slice(0, 20).map(control => ({
              tag: control.tagName.toLowerCase(),
              role: control.getAttribute("role"),
              ariaLabel: clean(control.getAttribute("aria-label")),
              title: clean(control.getAttribute("title")),
              testId: clean(control.getAttribute("data-testid")),
              text: clean(control.innerText || control.textContent),
              visible: !!(control.getClientRects().length)
            }));
          ancestors.push({
            tag: node.tagName.toLowerCase(),
            role: node.getAttribute("role"),
            ariaLabel: clean(node.getAttribute("aria-label")),
            testId: clean(node.getAttribute("data-testid")),
            className: clean(typeof node.className === "string" ? node.className : ""),
            text: clean(node.innerText || node.textContent),
            controls
          });
        }
        return ancestors;
      });
    }).catch(() => []);
    console.error("Canvas student-picker DOM candidates:", JSON.stringify(studentPickerCandidates));

    // The diagnostics above show that Canvas can mount the picker after the
    // initial visibility timeout. Re-query after the dashboard has settled
    // instead of treating that late-mounted control as permanently missing.
    const latePicker = page.locator('input[role="combobox"][data-testid="observed-student-dropdown"]').first();
    const latePickerAppeared = await latePicker.waitFor({ state: "visible", timeout: 10000 })
      .then(() => true)
      .catch(() => false);
    if (latePickerAppeared) {
      console.error("Canvas student selector appeared after dashboard settle:", JSON.stringify({
        found: true,
        tag: await latePicker.evaluate(element => element.tagName.toLowerCase()).catch(() => "unknown")
      }));
      // Continue below using the exact control that the DOM diagnostic found.
      return await selectObservedStudentWithPicker(page, canvasUserId, displayName, latePicker);
    }

    // Capture the settled post-login Canvas page to identify its real Observer UI.
    // Diagnostics contain page structure and labels, never input values or credentials.
    await saveParentLoginDiagnostics(page).catch(error => {
      console.error("Could not save student-selector diagnostics:", String(error.message || error).slice(0, 250));
    });
    console.error("Canvas student selector not found:", JSON.stringify({
      url: page.url().split("?")[0],
      title: await page.title().catch(() => ""),
      expectedSelector: '[data-testid="observed-student-dropdown"]'
    }));
    throw new Error("student_selector_unavailable");
  }

  return selectObservedStudentWithPicker(page, canvasUserId, displayName, selector);
}

async function canvasGet(context, domain, path) {
  const response = await context.request.get(`https://${domain}${path}`, {
    timeout: TIMEOUT,
    headers: { Accept: "application/json" }
  });
  if (!response.ok()) throw new Error(`canvas_read_failed_${response.status()}`);
  return response.json();
}

async function canvasGetAll(context, domain, path, maxPages = 10) {
  const results = [];
  let nextUrl = `https://${domain}${path}`;
  for (let pageNumber = 0; nextUrl && pageNumber < maxPages; pageNumber += 1) {
    const parsed = new URL(nextUrl);
    if (parsed.protocol !== "https:" || parsed.hostname !== domain ||
        !parsed.pathname.startsWith("/api/v1/")) {
      throw new Error("canvas_pagination_url_rejected");
    }
    const response = await context.request.get(nextUrl, {
      timeout: TIMEOUT,
      headers: { Accept: "application/json" }
    });
    if (!response.ok()) throw new Error(`canvas_read_failed_${response.status()}`);
    const data = await response.json();
    if (Array.isArray(data)) results.push(...data);
    else if (Array.isArray(data?.dashboard_cards)) results.push(...data.dashboard_cards);
    else return data;
    const link = response.headers()["link"] || "";
    const match = link.match(/<([^>]+)>;\s*rel="next"/i);
    nextUrl = match?.[1] || null;
  }
  return results;
}

async function extractAgendaItems(page, html, course) {
  if (!html) return [];
  return page.evaluate(({ html, courseId, courseName, baseUrl, pageTitle }) => {
    const parsedDocument = new DOMParser().parseFromString(html, "text/html");
    const clean = value => String(value || "").replace(/\s+/g, " ").trim().slice(0, 1000);
    const explicitDate = value => {
      const text = String(value || "");
      const numeric = text.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/);
      if (numeric) {
        const month = Number(numeric[1]), day = Number(numeric[2]);
        let year = Number(numeric[3]);
        if (year < 100) year += year >= 70 ? 1900 : 2000;
        const date = new Date(year, month - 1, day, 12, 0, 0);
        if (date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day) return date.toISOString();
      }
      const named = text.match(/\b(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\.?\s+(\d{1,2}),?\s+(\d{4})\b/i);
      if (named) {
        const month = new Date(Date.parse(named[1] + " 1, 2000")).getMonth();
        const date = new Date(Number(named[3]), month, Number(named[2]), 12, 0, 0);
        if (!Number.isNaN(date.getTime())) return date.toISOString();
      }
      return null;
    };
    let dateContext = explicitDate(pageTitle);
    const headings = [...parsedDocument.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading],strong,b")];
    const output = [];
    const dayPattern = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
    const groups = [
      { pattern: /homework|to do|work to complete|assignments? due/i, kind: "task" },
      { pattern: /study|review|learning targets?|learning objectives?|vocabulary|key concepts|skills to know/i, kind: "study_topic" },
      { pattern: /in class|classwork|today in class|agenda|activities/i, kind: "class_activity" }
    ];
    let day = null;
    for (const heading of headings) {
      const headingText = clean(heading.textContent);
      dateContext = explicitDate(headingText) || dateContext;
      if (dayPattern.test(headingText)) {
        day = headingText.match(dayPattern)[0];
        continue;
      }
      const group = groups.find(item => item.pattern.test(headingText));
      if (!group) continue;
      const candidates = [];
      const cell = heading.closest("td,th");
      if (cell?.parentElement?.tagName === "TR") {
        const cells = [...cell.parentElement.querySelectorAll("td,th")];
        const index = cells.indexOf(cell);
        for (const next of cells.slice(index + 1)) candidates.push(...next.querySelectorAll("li,p,dd"));
        if (!candidates.length && cells[index + 1]) candidates.push(cells[index + 1]);
      } else {
        let sibling = heading.nextElementSibling;
        let guard = 0;
        while (sibling && guard++ < 30 && !/^H[1-6]$/.test(sibling.tagName)) {
          if (sibling.matches("li,p,td,dd")) candidates.push(sibling);
          else candidates.push(...sibling.querySelectorAll("li,p,td,dd"));
          sibling = sibling.nextElementSibling;
        }
      }
      for (const node of candidates) {
        const title = clean(node.textContent);
        if (title.length < 3 || title.toLowerCase() === headingText.toLowerCase()) continue;
        const time = node.querySelector("time[datetime]") || node.closest("tr,li")?.querySelector("time[datetime]");
        const link = node.querySelector("a[href]");
        let url = null;
        if (link) {
          try {
            const parsed = new URL(link.href, baseUrl);
            if (parsed.origin === new URL(baseUrl).origin) {
              parsed.search = "";
              parsed.hash = "";
              url = parsed.toString();
            }
          } catch {}
        }
        const dueText = title.match(/\b(?:due|by)\s+(?:BOC\s+)?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b[^,.;]*/i)?.[0] ||
          title.match(/\b(?:due|by)\s+[^,.;]{3,40}/i)?.[0] || null;
        const explicitItemDate = explicitDate(title);
        const dueAt = time?.getAttribute("datetime") || explicitItemDate || (/assignments? due/i.test(headingText) ? dateContext : null);
        const startAt = time?.getAttribute("datetime") || dateContext;
        output.push({
          kind: group.kind,
          title,
          courseName,
          canvasCourseId: courseId,
          startAt,
          dueAt,
          dueText,
          day,
          section: headingText,
          sourceText: title,
          url,
          published: null,
          needsReview: Boolean(dueText && !dueAt)
        });
      }
    }
    return output;
  }, {
    courseId: course.id,
    courseName: course.name,
    baseUrl: `https://${course.domain}/courses/${course.id}`,
    pageTitle: course.pageTitle || "",
    html
  });
}


// A Groq 429 is a worker-wide signal: repeated page retries only multiply the
// provider cooldown and can keep a school sync running for many minutes.
let groqRateLimitedForRun = false;
let groqRateLimitNoticeLogged = false;

async function inspectAgendaPageWithAI(context, school, course, pageInfo, html, seenContentHashes) {
  if (groqRateLimitedForRun) {
    return { items: [], duplicate: false, skippedRateLimit: true };
  }
  const extractedText = await context.pages()[0].evaluate(({ html }) => {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script,style,noscript,nav,footer").forEach(node => node.remove());
    return String(doc.body?.innerText || doc.body?.textContent || "")
      .replace(/\s+/g, " ").trim().slice(0, 12000);
  }, { html });

  if (!extractedText) return { items: [], duplicate: false };

  const contentHash = createHash("sha256").update(extractedText).digest("hex");
  if (seenContentHashes.has(contentHash)) {
    console.log("Canvas agenda duplicate page skipped:", JSON.stringify({ course: course.name, page: pageInfo.title }));
    return { items: [], duplicate: true };
  }
  const result = await apiJson(`${BASE_URL}/api/canvas-agenda-analyze`, {
    method: "POST",
    body: JSON.stringify({
      courseName: course.name,
      pageTitle: pageInfo.title || "",
      sourceUrl: `https://${school.canvasDomain}/courses/${course.id}/pages/${encodeURIComponent(pageInfo.url)}`,
      contentText: extractedText
    })
  }).catch(error => {
    if (error.code !== "GROQ_HTTP_429") throw error;
    groqRateLimitedForRun = true;
    if (!groqRateLimitNoticeLogged) {
      groqRateLimitNoticeLogged = true;
      console.warn("Groq rate limit reached; pausing AI extraction for the rest of this worker run. Continuing deterministic Canvas extraction.");
    }
    return null;
  });
  if (!result) return { items: [], duplicate: false, skippedRateLimit: true };
  seenContentHashes.add(contentHash);
  // Keep requests below the free-tier burst rate to avoid repeated 429 backoffs.
  await new Promise(resolve => setTimeout(resolve, 2500));
  return { items: Array.isArray(result?.items) ? result.items : [], duplicate: false };
}

async function collectStudentData(context, page, school, student) {
  await selectObservedStudent(page, student.canvasUserId, student.displayName);
  const dashboard = await canvasGet(context, school.canvasDomain,
    `/api/v1/dashboard/dashboard_cards?observed_user_id=${student.canvasUserId}`);
  if (!Array.isArray(dashboard) && !Array.isArray(dashboard?.dashboard_cards)) {
    throw new Error("dashboard_identity_check_failed");
  }

  // Dashboard cards can omit courses that are enrolled but not pinned. Read
  // Canvas's course index as well, while the verified observed-student view is active.
  const dashboardCards = await page.locator("#DashboardCard_Container a.ic-DashboardCard__link[href*='/courses/']").evaluateAll(links =>
    links.map(link => {
      const match = link.getAttribute("href")?.match(/^\/courses\/(\d+)/);
      const title = link.querySelector("[data-testid='dashboard-card-title']")?.textContent || link.textContent;
      return match ? { id: Number(match[1]), name: String(title || "").replace(/\s+/g, " ").trim().slice(0, 250) } : null;
    }).filter(Boolean)
  );

  await page.goto(`https://${school.canvasDomain}/courses`, {
    waitUntil: "domcontentloaded",
    timeout: TIMEOUT
  });
  await page.waitForTimeout(500);
  const courseIndex = await page.locator("a[href]").evaluateAll(links =>
    links.map(link => {
      let parsed;
      try { parsed = new URL(link.href, location.origin); } catch { return null; }
      const match = parsed.pathname.match(/^\/courses\/(\d+)\/?$/);
      if (!match || parsed.origin !== location.origin) return null;
      const name = String(link.innerText || link.getAttribute("aria-label") || "")
        .replace(/\s+/g, " ").trim().slice(0, 250);
      return { id: Number(match[1]), name };
    }).filter(Boolean)
  );

  const courseMap = new Map();
  for (const course of [...dashboardCards, ...courseIndex]) {
    if (!course?.id) continue;
    const current = courseMap.get(course.id);
    if (!current || (!current.name && course.name)) courseMap.set(course.id, course);
  }
  const uniqueCourses = [...courseMap.values()];
  if (!uniqueCourses.length) throw new Error("no_observed_courses_found");
  console.log("Canvas course discovery:", JSON.stringify({
    studentVerified: true,
    dashboardCards: dashboardCards.length,
    courseIndexLinks: courseIndex.length,
    uniqueCourses: uniqueCourses.length
  }));

  const items = [];
  const courseResults = [];
  const seenAgendaContentHashes = new Set();
  for (const course of uniqueCourses) {
    const stats = { course: course.name || `Canvas course ${course.id}`, courseId: course.id,
      assignments: 0, quizzes: 0, pageTasks: 0, studyTopics: 0, aiPages: 0, aiFailures: 0, status: "checked" };
    try {
      const assignments = await canvasGetAll(context, school.canvasDomain,
        `/api/v1/courses/${course.id}/assignments?per_page=100&order_by=due_at`);
      for (const assignment of assignments || []) {
        if (!assignment?.id || !assignment?.name || assignment.published === false) continue;
        items.push({
          kind: "assignment",
          title: assignment.name,
          courseName: course.name,
          canvasCourseId: course.id,
          canvasResourceId: Number(assignment.id),
          startAt: assignment.unlock_at || null,
          dueAt: assignment.due_at || null,
          url: assignment.html_url || `https://${school.canvasDomain}/courses/${course.id}/assignments/${assignment.id}`,
          published: assignment.published !== false,
          sourceText: assignment.name
        });
        stats.assignments++;
      }

      const quizzes = await canvasGetAll(context, school.canvasDomain,
        `/api/v1/courses/${course.id}/quizzes?per_page=100`).catch(() => []);
      for (const quiz of quizzes || []) {
        if (!quiz?.id || !quiz?.title || quiz.published === false) continue;
        items.push({
          kind: "assessment",
          title: quiz.title,
          courseName: course.name,
          canvasCourseId: course.id,
          canvasResourceId: Number(quiz.id),
          startAt: quiz.unlock_at || null,
          dueAt: quiz.due_at || quiz.lock_at || null,
          url: quiz.html_url || `https://${school.canvasDomain}/courses/${course.id}/quizzes/${quiz.id}`,
          published: quiz.published !== false,
          sourceText: quiz.title
        });
        stats.quizzes++;
      }

      // Canvas agendas are often embedded in the course homepage, syllabus,
      // or a page linked from a module rather than a page titled "Agenda".
      const pageRefs = new Map();
      const addPageRef = (url, title = "", updatedAt = null, moduleName = "") => {
        if (!url) return;
        const key = String(url);
        const previous = pageRefs.get(key);
        pageRefs.set(key, {
          url: key,
          title: String(title || previous?.title || ""),
          updatedAt: updatedAt || previous?.updatedAt || null,
          moduleName: String(moduleName || previous?.moduleName || "")
        });
      };

      const courseDetail = await canvasGet(context, school.canvasDomain,
        `/api/v1/courses/${course.id}?include[]=syllabus_body`).catch(() => null);
      if (courseDetail?.syllabus_body) {
        const agenda = await extractAgendaItems(page, courseDetail.syllabus_body, { ...course, domain: school.canvasDomain });
        for (const item of agenda) {
          items.push(item);
          if (item.kind === "task") stats.pageTasks++;
          if (item.kind === "study_topic") stats.studyTopics++;
        }
      }
      if (courseDetail?.front_page) addPageRef(courseDetail.front_page, "Course front page");

      const pages = await canvasGetAll(context, school.canvasDomain,
        `/api/v1/courses/${course.id}/pages?per_page=100`).catch(() => []);
      for (const pageInfo of pages || []) {
        if (pageInfo?.url) addPageRef(pageInfo.url, pageInfo.title, pageInfo.updated_at);
      }

      // Module items commonly link to the teacher's weekly agenda page.
      const modules = await canvasGetAll(context, school.canvasDomain,
        `/api/v1/courses/${course.id}/modules?per_page=100`).catch(() => []);
      for (const moduleInfo of modules || []) {
        if (!moduleInfo?.id) continue;
        const moduleItems = await canvasGetAll(context, school.canvasDomain,
          `/api/v1/courses/${course.id}/modules/${moduleInfo.id}/items?per_page=100`).catch(() => []);
        for (const moduleItem of moduleItems || []) {
          if (moduleItem?.type === "Page" && moduleItem.page_url) {
            addPageRef(moduleItem.page_url, moduleItem.title, moduleItem.updated_at, moduleInfo.name);
          }
        }
      }

      // Prioritize likely current agenda pages rather than relying on Canvas's
      // arbitrary API order, which often places old units before current work.
      const pageDate = value => {
        const match = String(value || "").match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/);
        if (!match) return 0;
        const year = Number(match[3].length === 2 ? `20${match[3]}` : match[3]);
        return Date.UTC(year, Number(match[1]) - 1, Number(match[2]));
      };
      const pageSequence = value => {
        const text = String(value || "");
        const unit = text.match(/\bunit\s*(\d+)\b/i);
        const week = text.match(/\bweek\s*(\d+)\b/i);
        return { unit: unit ? Number(unit[1]) : 0, week: week ? Number(week[1]) : 0 };
      };
      const rankedPages = [...pageRefs.values()].sort((a, b) => {
        const aText = `${a.title} ${a.url} ${a.moduleName}`;
        const bText = `${b.title} ${b.url} ${b.moduleName}`;
        const agendaScore = value => {
          if (/assessment plan|current week|this week|week of/i.test(value)) return 3;
          if (/weekly agenda|agenda|homework|planner|calendar|today/i.test(value)) return 2;
          if (/monday|tuesday|wednesday|thursday|friday/i.test(value)) return 1;
          return 0;
        };
        const agendaDifference = agendaScore(bText) - agendaScore(aText);
        if (agendaDifference) return agendaDifference;
        const dateDifference = pageDate(bText) - pageDate(aText);
        if (dateDifference) return dateDifference;
        const aSequence = pageSequence(aText);
        const bSequence = pageSequence(bText);
        if (bSequence.unit !== aSequence.unit) return bSequence.unit - aSequence.unit;
        if (bSequence.week !== aSequence.week) return bSequence.week - aSequence.week;
        return Date.parse(b.updatedAt || "") - Date.parse(a.updatedAt || "");
      }).slice(0, 30);
      const pagesToInspect = rankedPages.slice(0, 12);
      console.log("Canvas agenda page selection:", JSON.stringify({
        course: course.name,
        availablePages: pageRefs.size,
        selectedPages: pagesToInspect.map(item => item.title).slice(0, 12)
      }));
      for (const pageInfo of pagesToInspect) {
        const detail = await canvasGet(context, school.canvasDomain,
          `/api/v1/courses/${course.id}/pages/${encodeURIComponent(pageInfo.url)}`).catch(() => null);
        if (!detail?.body) continue;
        const bodyText = String(detail.body).replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ");
        const hasAgendaSignals = /homework|in class today|agenda|monday|tuesday|wednesday|thursday|friday|due today|week of/i.test(bodyText);
        const hasEmbeddedImages = /<img\b/i.test(detail.body);
        if (!hasAgendaSignals && !hasEmbeddedImages) continue;

        // Keep deterministic extraction as a fallback, then ask the AI to
        // interpret the complete page and any embedded agenda images.
        const agenda = await extractAgendaItems(page, detail.body, { ...course, domain: school.canvasDomain, pageTitle: pageInfo.title });
        for (const item of agenda) {
          items.push(item);
          if (item.kind === "task") stats.pageTasks++;
          if (item.kind === "study_topic") stats.studyTopics++;
        }

        // Deterministic extraction handles ordinary weekly agendas. Reserve AI
        // calls for pages it cannot interpret, image-heavy pages, and assessment plans.
        const isAssessmentPlan = /assessment plan|test|quiz|exam/i.test(
          `${pageInfo.title} ${pageInfo.moduleName} ${pageInfo.url}`
        );
        const needsAI = agenda.length === 0 || hasEmbeddedImages || isAssessmentPlan;
        if (needsAI && (stats.aiPages + stats.aiFailures) < 3) try {
          const aiResult = await inspectAgendaPageWithAI(context, school, course, pageInfo, detail.body, seenAgendaContentHashes);
          if (aiResult.duplicate) continue;
          for (const raw of aiResult.items) {
            const kind = ["task", "study_topic", "class_activity", "assignment", "assessment"].includes(raw.kind)
              ? raw.kind : null;
            const title = String(raw.title || "").replace(/\s+/g, " ").trim().slice(0, 500);
            if (!kind || !title) continue;
            const item = {
              kind,
              title,
              courseName: course.name,
              canvasCourseId: course.id,
              startAt: raw.startAt || null,
              dueAt: raw.dueAt || null,
              dueText: raw.dueText || null,
              day: raw.day || null,
              section: raw.section || "AI-extracted agenda",
              sourceText: String(raw.sourceText || title).slice(0, 1000),
              url: raw.url || `https://${school.canvasDomain}/courses/${course.id}/pages/${encodeURIComponent(pageInfo.url)}`,
              published: null,
              needsReview: Boolean(raw.needsReview || (raw.dueText && !raw.dueAt))
            };
            items.push(item);
            if (kind === "task") stats.pageTasks++;
            if (kind === "study_topic") stats.studyTopics++;
          }
          stats.aiPages = (stats.aiPages || 0) + 1;
        } catch (error) {
          stats.aiFailures++;
          console.error("Canvas agenda AI analysis skipped:", JSON.stringify({
            course: course.name,
            page: pageInfo.title,
            reason: String(error.message || error).slice(0, 180)
          }));
        }
      }
    } catch (error) {
      stats.status = "partial";
      stats.error = String(error.message || error).slice(0, 160);
    }
    courseResults.push(stats);
  }

  // Collapse the same assignment even when it appears as both a Canvas
  // assignment and a task on a weekly agenda. Prefer the most specific kind.
  const kindRank = { assessment: 5, assignment: 4, task: 3, study_topic: 2, class_activity: 1 };
  const deduped = new Map();
  for (const item of items) {
    const title = String(item.title || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!title) continue;
    const key = item.canvasResourceId
      ? `${item.canvasCourseId}:resource:${item.canvasResourceId}`
      : `${item.canvasCourseId}:text:${item.day || ""}:${title}`;
    const existing = deduped.get(key);
    if (!existing) {
      deduped.set(key, item);
      continue;
    }
    const preferred = (kindRank[item.kind] || 0) > (kindRank[existing.kind] || 0) ||
      (!existing.dueAt && item.dueAt);
    const winner = preferred ? item : existing;
    const other = preferred ? existing : item;
    deduped.set(key, {
      ...other,
      ...winner,
      startAt: winner.startAt || other.startAt || null,
      dueAt: winner.dueAt || other.dueAt || null,
      dueText: winner.dueText || other.dueText || null,
      url: winner.url || other.url || null,
      sourceText: winner.sourceText || other.sourceText || winner.title
    });
  }

  console.log("Canvas per-course results:", JSON.stringify(courseResults));
  console.log("Canvas extraction summary:", JSON.stringify({
    coursesDiscovered: uniqueCourses.length,
    coursesChecked: courseResults.filter(course => course.status === "checked").length,
    coursesPartial: courseResults.filter(course => course.status !== "checked").length,
    coursesWithoutItems: courseResults.filter(course =>
      !course.assignments && !course.quizzes && !course.pageTasks && !course.studyTopics).length,
    aiPagesAnalyzed: courseResults.reduce((total, course) => total + course.aiPages, 0),
    aiPageFailures: courseResults.reduce((total, course) => total + course.aiFailures, 0),
    rawItems: items.length,
    uniqueItems: deduped.size
  }));
  await page.goto(`https://${school.canvasDomain}`, { waitUntil: "domcontentloaded", timeout: TIMEOUT });
  return [...deduped.values()];
}

async function runSchool(school) {
  const config = await apiJson(`${BASE_URL}/api/canvas-observer-worker?action=school&schoolId=${encodeURIComponent(school.id)}`);
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ acceptDownloads: false });
    const page = await context.newPage();
    page.setDefaultTimeout(TIMEOUT);
    try {
      await signInAsParent(page, config.school, config.credentials);
    } catch (error) {
      if (error.message === "unsupported_parent_login") {
        await saveParentLoginDiagnostics(page).catch(diagnosticError => {
          console.error("Could not save Parent login diagnostics:", String(diagnosticError.message || diagnosticError).slice(0, 300));
        });
      }
      throw error;
    }

    let studentsChecked = 0;
    let itemsSaved = 0;
    for (const student of config.students) {
      try {
        const items = await collectStudentData(context, page, config.school, student);
        const response = await fetch(`${BASE_URL}/api/canvas-observer-ingest`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${student.leaseToken}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ items }),
          signal: AbortSignal.timeout(45_000)
        });
        if (!response.ok) throw new Error("4.0_ingest_failed");
        const result = await response.json();
        studentsChecked++;
        itemsSaved += Number(result.saved || 0);
      } catch (error) {
        // A student identity or access failure must not fall through to another student's data.
        console.error("Student sync stopped:", error.message);
        if (/student_identity|student_selector|login_challenge|unsupported_parent|external_login|parent_login/.test(error.message)) {
          throw error;
        }
      }
    }
    console.log(JSON.stringify({ schoolSync: "completed", studentsChecked, itemsSaved }));
  } finally {
    await browser.close();
  }
}

async function main() {
  const { schools } = await apiJson(`${BASE_URL}/api/canvas-observer-worker?action=schools`);
  let failedSchools = 0;
  for (const school of schools || []) {
    try {
      await runSchool(school);
    } catch (error) {
      failedSchools++;
      console.error("School sync stopped:", error.message);
    }
  }
  if (failedSchools > 0) {
    console.error(`Observer sync finished with ${failedSchools} school(s) stopped by an error.`);
    process.exitCode = 1;
  }
}

main().catch(error => {
  console.error("Observer worker stopped:", error.message);
  process.exitCode = 1;
});
