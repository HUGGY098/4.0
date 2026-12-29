const ASSIGNMENT_PATH = /\/courses\/(\d+)\/assignments\/(\d+)(?:\/(?:submissions|edit))?(?:[/?#]|$)/i;

function cleanText(value, max = 500) {
  return String(value ?? "").replace(/[\\u0000-\\u001f\\u007f]/g, " ").replace(/\\s+/g, " ").trim().slice(0, max);
}

export function parseCanvasAssignmentUrl(href, baseUrl) {
  if (!href) return null;
  let url;
  try {
    url = new URL(href, baseUrl);
  } catch {
    return null;
  }
  let base;
  try {
    base = new URL(baseUrl);
  } catch {
    return null;
  }
  if (url.origin !== base.origin) return null;
  const match = url.pathname.match(ASSIGNMENT_PATH);
  if (!match) return null;
  return {
    canvasCourseId: Number(match[1]),
    canvasAssignmentId: Number(match[2]),
    url: url.toString()
  };
}

export function normalizeAssignmentCandidate(candidate) {
  const title = cleanText(candidate?.title);
  const courseName = cleanText(candidate?.courseName, 250);
  const courseId = Number(candidate?.canvasCourseId);
  const assignmentId = Number(candidate?.canvasAssignmentId);
  const rawDueAt = candidate?.dueAt ? String(candidate.dueAt).trim() : "";
  const dueDate = rawDueAt ? new Date(rawDueAt) : null;
  const hasOffset = /(?:[zZ]|[+-]\\d{2}:?\\d{2})$/.test(rawDueAt);
  const dueAt = dueDate && !Number.isNaN(dueDate.getTime()) && hasOffset
    ? dueDate.toISOString()
    : null;

  if (!title || !Number.isSafeInteger(courseId) || courseId <= 0 ||
      !Number.isSafeInteger(assignmentId) || assignmentId <= 0) {
    return { valid: false, reason: "missing_identity_or_title" };
  }

  return {
    valid: true,
    assignment: {
      title,
      courseName,
      canvasCourseId: courseId,
      canvasAssignmentId: assignmentId,
      dueAt,
      url: candidate?.url ? String(candidate.url) : null,
      needsReview: !dueAt || !courseName
    }
  };
}

/**
 * Read assignment links from an already-authorized Canvas page.
 * This function never navigates, clicks, signs in, or changes page state.
 * It relies on semantic links and nearby accessible/date metadata, not Canvas CSS class names.
 */
export function readAssignmentsFromDocument(document, pageUrl) {
  if (!document?.querySelectorAll) {
    return { assignments: [], diagnostics: ["document_unavailable"] };
  }

  const links = [...document.querySelectorAll('a[href]')];
  const seen = new Set();
  const assignments = [];
  const diagnostics = [];

  for (const link of links) {
    const parsed = parseCanvasAssignmentUrl(link.getAttribute("href"), pageUrl);
    if (!parsed) continue;
    const key = String(parsed.canvasAssignmentId);
    if (seen.has(key)) continue;
    seen.add(key);

    const row = link.closest("tr, li, article, [role='row'], [data-testid]") || link.parentElement;
    const title = cleanText(link.getAttribute("aria-label") || link.textContent);
    const rowText = cleanText(row?.textContent || "", 2000);
    const time = row?.querySelector("time[datetime]") || link.closest("tr, li, article")?.querySelector("time[datetime]");
    const dueAt = time?.getAttribute("datetime") || null;
    const courseHeading = document.querySelector("nav[aria-label='Breadcrumb'] [aria-current='page'], h1");
    const courseName = cleanText(courseHeading?.textContent || "");

    const normalized = normalizeAssignmentCandidate({
      ...parsed,
      title,
      courseName,
      dueAt
    });

    if (!normalized.valid) {
      diagnostics.push({ assignmentId: parsed.canvasAssignmentId, reason: normalized.reason });
      continue;
    }

    assignments.push({
      ...normalized.assignment,
      sourceEvidence: {
        titleLinkText: title,
        dueDateAttribute: dueAt,
        rowText: rowText.slice(0, 1000)
      }
    });
  }

  if (assignments.length === 0) diagnostics.push("no_supported_assignment_links_found");
  return { assignments, diagnostics };
}
