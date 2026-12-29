const RESOURCE_PATH = /\/courses\/(\d+)\/(assignments|quizzes)\/(\d+)(?:\/(?:submissions|edit))?(?:[/?#]|$)/i;
const DAY_NAMES = /^(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?:\b|\s*[-:])/i;
const STUDY_HEADING = /\b(study|review|learning targets?|learning objectives?|you will learn|skills to know|vocabulary|key concepts)\b/i;
const HOMEWORK_HEADING = /\b(homework|to do|work to complete|assignments? due)\b/i;
const CLASS_HEADING = /\b(in class|classwork|today in class|agenda|activities)\b/i;

function text(value, max = 1000) {
  return String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function sameOriginUrl(href, baseUrl) {
  try {
    const url = new URL(href, baseUrl);
    const base = new URL(baseUrl);
    return url.origin === base.origin ? url : null;
  } catch {
    return null;
  }
}

export function parseCanvasResourceUrl(href, baseUrl) {
  if (!href) return null;
  const url = sameOriginUrl(href, baseUrl);
  if (!url) return null;
  url.search = "";
  url.hash = "";
  const match = url.pathname.match(RESOURCE_PATH);
  if (!match) return null;
  return {
    canvasCourseId: Number(match[1]),
    resourceType: match[2].toLowerCase() === "quizzes" ? "assessment" : "assignment",
    canvasResourceId: Number(match[3]),
    url: url.toString()
  };
}

export function classifyAgendaEntry(value, sectionHeading = "") {
  const label = text(sectionHeading, 160).toLowerCase();
  const content = text(value, 1000);
  if (!content) return null;

  let kind = "class_activity";
  if (HOMEWORK_HEADING.test(label)) kind = "task";
  else if (STUDY_HEADING.test(label)) kind = "study_topic";
  else if (CLASS_HEADING.test(label) || DAY_NAMES.test(label)) kind = "class_activity";

  // Explicit study verbs inside homework are still tasks; study topics belong
  // in a study/review/objectives section, not inferred from arbitrary prose.
  return { kind, title: content, sourceText: content, section: text(sectionHeading, 160) };
}

export function normalizeLearningItem(item, context = {}) {
  const title = text(item?.title, 500);
  const kind = ["assignment", "assessment", "task", "study_topic", "class_activity"].includes(item?.kind)
    ? item.kind : null;
  if (!title || !kind) return { valid: false, reason: "missing_title_or_supported_kind" };

  const dueRaw = item?.dueAt ? String(item.dueAt).trim() : "";
  const dueDate = dueRaw ? new Date(dueRaw) : null;
  const timezoneAware = /(?:[zZ]|[+-]\d{2}:?\d{2})$/.test(dueRaw);
  const dueAt = dueDate && !Number.isNaN(dueDate.getTime()) && timezoneAware
    ? dueDate.toISOString() : null;

  const courseId = Number(item?.canvasCourseId ?? context.canvasCourseId);
  const resourceId = item?.canvasResourceId == null ? null : Number(item.canvasResourceId);
  return {
    valid: true,
    item: {
      title,
      kind,
      courseName: text(item?.courseName ?? context.courseName, 250),
      canvasCourseId: Number.isSafeInteger(courseId) && courseId > 0 ? courseId : null,
      canvasResourceId: Number.isSafeInteger(resourceId) && resourceId > 0 ? resourceId : null,
      dueAt,
      dueText: text(item?.dueText, 250) || null,
      day: text(item?.day, 40) || null,
      section: text(item?.section, 160) || null,
      url: item?.url ? String(item.url) : null,
      published: typeof item?.published === "boolean" ? item.published : null,
      sourceText: text(item?.sourceText ?? title, 1000),
      needsReview: !dueAt && !!dueRaw || (kind === "task" && !!item?.dueText && !dueAt)
    }
  };
}

function explicitDueDate(node) {
  const timeNode = node.closest("li, tr, article, section, td")?.querySelector?.("time[datetime]")
    || node.parentElement?.querySelector?.("time[datetime]");
  return timeNode?.getAttribute?.("datetime") || null;
}

function explicitDueText(value) {
  const match = text(value, 1000).match(/\\b(?:due|by)\\s+(?:BOC\\s+)?(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\\b[^,.;]*/i);
  return match ? text(match[0], 250) : null;
}

function collectHeadingItems(document, matcher, kind, context) {
  const output = [];
  const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading],strong,b")];
  let currentDay = null;

  for (const heading of headings) {
    const headingText = text(heading.textContent, 160);
    if (DAY_NAMES.test(headingText)) {
      currentDay = (headingText.match(DAY_NAMES) || [headingText])[0].replace(/[-:].*$/, "").trim();
      continue;
    }
    if (!matcher.test(headingText)) continue;

    const candidates = [];
    const cell = heading.closest?.("td,th");
    if (cell) {
      const row = cell.closest?.("tr");
      const cells = row ? [...row.querySelectorAll("td,th")] : [];
      const cellIndex = cells.indexOf(cell);
      const followingCells = cellIndex >= 0 ? cells.slice(cellIndex + 1) : [];
      for (const nextCell of followingCells) {
        const nested = [...(nextCell.querySelectorAll?.("li,p,dd") || [])];
        if (nested.length) candidates.push(...nested);
        else candidates.push(nextCell);
      }
      if (!followingCells.length) {
        const cellText = text(cell.textContent, 2000).replace(headingText, "").trim();
        if (cellText) candidates.push({ textContent: cellText, closest: () => cell, getAttribute: () => null });
      }
    } else {
      let sibling = heading.nextElementSibling;
      let guard = 0;
      while (sibling && guard++ < 40 && !/^H[1-6]$/.test(sibling.tagName || "")) {
        const nested = sibling.matches?.("li,p,td,th,dd") ? [sibling] : [...(sibling.querySelectorAll?.("li,p,td,th,dd") || [])];
        if (nested.length) candidates.push(...nested);
        else if (text(sibling.textContent, 1000)) candidates.push(sibling);
        sibling = sibling.nextElementSibling;
      }
    }

    for (const candidate of candidates) {
      const value = text(candidate.textContent, 1000);
      if (!value || value.length < 3 || value.toLowerCase() === headingText.toLowerCase()) continue;
      const item = normalizeLearningItem({
        title: value,
        kind,
        section: headingText,
        day: currentDay,
        sourceText: value,
        dueAt: explicitDueDate(candidate),
        dueText: explicitDueText(value)
      }, context);
      if (item.valid) output.push(item.item);
    }
  }
  return output;
}

/**
 * Parses an already-loaded, already-authorized Canvas course or weekly agenda DOM.
 * It never navigates, clicks, signs in, or changes the selected student.
 */
export function readCanvasLearningContent(document, pageUrl, context = {}) {
  if (!document?.querySelectorAll) {
    return { assignments: [], assessments: [], tasks: [], studyTopics: [], classActivities: [], diagnostics: ["document_unavailable"] };
  }

  const courseHeading = document.querySelector("nav[aria-label='Breadcrumb'] [aria-current='page'], h1");
  const courseName = text(context.courseName || courseHeading?.textContent || "", 250);
  let pageCourseId = null;
  try { pageCourseId = Number(new URL(pageUrl).pathname.match(/\/courses\/(\d+)/)?.[1]) || null; } catch { /* invalid page URL is handled by same-origin checks */ }
  const canvasCourseId = Number(context.canvasCourseId) || pageCourseId;
  const common = { courseName, canvasCourseId };
  const assignments = [];
  const assessments = [];
  const seen = new Set();

  for (const link of document.querySelectorAll("a[href]")) {
    const parsed = parseCanvasResourceUrl(link.getAttribute("href"), pageUrl);
    const apiType = text(link.getAttribute("data-api-returntype"), 80).toLowerCase();
    const courseType = text(link.getAttribute("data-course-type"), 80).toLowerCase();
    const isQuiz = parsed?.resourceType === "assessment" || apiType === "quiz" || courseType === "quizzes";
    const isAssignment = parsed?.resourceType === "assignment" || apiType === "assignment" || courseType === "assignments";
    if (!isQuiz && !isAssignment) continue;

    const title = text(link.getAttribute("aria-label") || link.textContent, 500);
    if (!title) continue;
    const row = link.closest("li,tr,article,[role='row']") || link.parentElement;
    const id = parsed?.canvasResourceId || text(link.getAttribute("data-api-endpoint"), 300) || title;
    const kind = isQuiz ? "assessment" : "assignment";
    const key = kind + ":" + id;
    if (seen.has(key)) continue;
    seen.add(key);

    const item = normalizeLearningItem({
      ...parsed,
      title,
      kind,
      courseName,
      dueAt: explicitDueDate(link),
      published: row?.getAttribute?.("data-published") === "false" ? false : null,
      sourceText: title,
      url: parsed?.url || sameOriginUrl(link.getAttribute("href"), pageUrl)?.toString()
    }, common);
    if (item.valid) (kind === "assessment" ? assessments : assignments).push(item.item);
  }

  const tasks = collectHeadingItems(document, HOMEWORK_HEADING, "task", common);
  const studyTopics = collectHeadingItems(document, STUDY_HEADING, "study_topic", common);
  const classActivities = collectHeadingItems(document, CLASS_HEADING, "class_activity", common);

  const diagnostics = [];
  if (!assignments.length) diagnostics.push("no_assignment_resources_found");
  if (!assessments.length) diagnostics.push("no_assessment_resources_found");
  if (!tasks.length) diagnostics.push("no_homework_section_items_found");
  if (!studyTopics.length) diagnostics.push("no_explicit_study_sections_found");

  return { assignments, assessments, tasks, studyTopics, classActivities, diagnostics };
}
