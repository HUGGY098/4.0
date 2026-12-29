import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizeAssignmentCandidate,
  parseCanvasAssignmentUrl,
  readAssignmentsFromDocument
} from "./assignment-reader.js";

test("parses Canvas assignment and course IDs from a same-origin URL", () => {
  const result = parseCanvasAssignmentUrl("/courses/42/assignments/9001", "https://school.instructure.com/courses/42");
  assert.equal(result.canvasCourseId, 42);
  assert.equal(result.canvasAssignmentId, 9001);
  assert.equal(new URL(result.url).hostname, "school.instructure.com");
});

test("rejects unrelated and malformed URLs", () => {
  assert.equal(parseCanvasAssignmentUrl("https://example.com/courses/42/assignments/9001", "https://school.instructure.com"), null);
  assert.equal(parseCanvasAssignmentUrl("/courses/42/modules/9001", "https://school.instructure.com"), null);
  assert.equal(parseCanvasAssignmentUrl("javascript:alert(1)", "https://school.instructure.com"), null);
});

test("normalizes a complete assignment with timezone-aware due date", () => {
  const result = normalizeAssignmentCandidate({
    title: "  Algebra   Review ",
    courseName: "Math 6",
    canvasCourseId: "42",
    canvasAssignmentId: "9001",
    dueAt: "2027-01-05T23:59:00-06:00"
  });
  assert.equal(result.valid, true);
  assert.equal(result.assignment.title, "Algebra Review");
  assert.equal(result.assignment.dueAt, "2027-01-06T05:59:00.000Z");
  assert.equal(result.assignment.needsReview, false);
});

test("does not guess a missing or timezone-ambiguous due date", () => {
  const result = normalizeAssignmentCandidate({
    title: "Reading",
    courseName: "English",
    canvasCourseId: 42,
    canvasAssignmentId: 9002,
    dueAt: "2027-01-05 23:59"
  });
  assert.equal(result.valid, true);
  assert.equal(result.assignment.dueAt, null);
  assert.equal(result.assignment.needsReview, true);
});

test("rejects a record without stable assignment identity", () => {
  const result = normalizeAssignmentCandidate({ title: "Homework", courseName: "Math", canvasCourseId: 0, canvasAssignmentId: 12 });
  assert.equal(result.valid, false);
});

test("returns a diagnostic when the page has no supported assignment links", () => {
  const result = readAssignmentsFromDocument({ querySelectorAll: () => [] }, "https://school.instructure.com/courses/42");
  assert.deepEqual(result.assignments, []);
  assert.ok(result.diagnostics.includes("no_supported_assignment_links_found"));
});
