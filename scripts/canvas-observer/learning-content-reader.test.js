import test from "node:test";
import assert from "node:assert/strict";
import {
  classifyAgendaEntry,
  normalizeLearningItem,
  parseCanvasResourceUrl,
  readCanvasLearningContent
} from "./learning-content-reader.js";

test("parses assignment and quiz resources only on the same Canvas origin", () => {
  const base = "https://school.instructure.com/courses/42";
  assert.deepEqual(
    (({ canvasCourseId, resourceType, canvasResourceId }) => ({ canvasCourseId, resourceType, canvasResourceId }))(
      parseCanvasResourceUrl("/courses/42/assignments/9001", base)
    ),
    { canvasCourseId: 42, resourceType: "assignment", canvasResourceId: 9001 }
  );
  assert.equal(parseCanvasResourceUrl("/courses/42/quizzes/77", base).resourceType, "assessment");
  assert.equal(parseCanvasResourceUrl("https://other.example/courses/42/assignments/9001", base), null);
  assert.equal(parseCanvasResourceUrl("javascript:alert(1)", base), null);
});

test("classifies explicit homework, study, and class sections separately", () => {
  assert.equal(classifyAgendaEntry("Finish chapter questions", "Homework").kind, "task");
  assert.equal(classifyAgendaEntry("Greek and Latin stems", "Study / Review").kind, "study_topic");
  assert.equal(classifyAgendaEntry("Grammar warm-up", "In Class Today").kind, "class_activity");
});

test("does not treat an arbitrary activity as homework or study material", () => {
  assert.equal(classifyAgendaEntry("Grammar warm-up", "Monday").kind, "class_activity");
  assert.equal(classifyAgendaEntry("Read silently", "Agenda").kind, "class_activity");
});

test("normalizes learning items without inventing due dates", () => {
  const result = normalizeLearningItem({
    title: "Book Club Part 4",
    kind: "task",
    dueText: "due BOC Friday",
    courseName: "Language Arts",
    canvasCourseId: 42
  });
  assert.equal(result.valid, true);
  assert.equal(result.item.dueAt, null);
  assert.equal(result.item.dueText, "due BOC Friday");
  assert.equal(result.item.needsReview, true);
});

test("preserves explicit timezone-aware due dates and published state", () => {
  const result = normalizeLearningItem({
    title: "Stem Quiz 5",
    kind: "assessment",
    dueAt: "2027-01-08T09:00:00-06:00",
    published: false,
    canvasCourseId: 42,
    canvasResourceId: 77
  });
  assert.equal(result.item.dueAt, "2027-01-08T15:00:00.000Z");
  assert.equal(result.item.published, false);
  assert.equal(result.item.canvasResourceId, 77);
});

test("rejects empty or unsupported learning items", () => {
  assert.equal(normalizeLearningItem({ title: "", kind: "task" }).valid, false);
  assert.equal(normalizeLearningItem({ title: "Something", kind: "unknown" }).valid, false);
});

test("returns clear diagnostics for a page with no supported content", () => {
  const document = {
    querySelectorAll: () => [],
    querySelector: () => null
  };
  const result = readCanvasLearningContent(document, "https://school.instructure.com/courses/42");
  assert.deepEqual(result.assignments, []);
  assert.deepEqual(result.assessments, []);
  assert.ok(result.diagnostics.includes("no_explicit_study_sections_found"));
});

test("preserves weekly agenda day labels and informal due wording", () => {
  const result = normalizeLearningItem({
    title: "Book Club Part 4",
    kind: "task",
    day: "Thursday",
    dueText: "due BOC Friday",
    section: "Homework",
    sourceText: "Book Club Part 4 — due BOC Friday"
  });
  assert.equal(result.item.day, "Thursday");
  assert.equal(result.item.dueText, "due BOC Friday");
  assert.equal(result.item.needsReview, true);
});

test("keeps unpublished assessments distinct from active calendar work", () => {
  const result = normalizeLearningItem({
    title: "Stem Quiz 5",
    kind: "assessment",
    published: false,
    dueAt: "2027-01-08T09:00:00-06:00"
  });
  assert.equal(result.item.kind, "assessment");
  assert.equal(result.item.published, false);
});

test("extracts homework from a labelled weekly-agenda table and keeps its day", () => {
  const row = { querySelectorAll: () => [dayCell, homeworkCell, contentCell] };
  const dayCell = { closest: () => row };
  const homeworkCell = { closest: () => row };
  const contentCell = {
    textContent: "Book Club Part 4 — due BOC Friday",
    querySelectorAll: () => [],
    closest: () => null
  };
  const dayHeading = { textContent: "Thursday", closest: () => dayCell };
  const homeworkHeading = { textContent: "Homework", closest: () => homeworkCell };
  const document = {
    querySelector: () => null,
    querySelectorAll: selector => selector.startsWith("h1,")
      ? [dayHeading, homeworkHeading]
      : []
  };
  const result = readCanvasLearningContent(document, "https://school.instructure.com/courses/42");
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].title, "Book Club Part 4 — due BOC Friday");
  assert.equal(result.tasks[0].day, "Thursday");
  assert.equal(result.tasks[0].dueAt, null);
  assert.equal(result.tasks[0].dueText, "due BOC Friday");
});

test("strips query strings and fragments from stored Canvas resource URLs", () => {
  const parsed = parseCanvasResourceUrl(
    "/courses/42/assignments/9001?download=1&temporary_key=example#details",
    "https://school.instructure.com/courses/42"
  );
  assert.equal(parsed.url, "https://school.instructure.com/courses/42/assignments/9001");
});
