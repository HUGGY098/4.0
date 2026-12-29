# Canvas learning content reader

## What the readers extract

The read-only Canvas parsing layer has two parts:

- `assignment-reader.js` recognizes same-origin Canvas assignment URLs and reads an explicit due date only from timezone-aware `time[datetime]` metadata.
- `learning-content-reader.js` recognizes assignment and quiz links, and can classify content inside explicitly labelled weekly-agenda sections as homework tasks, study topics, or classroom activities.

The learning reader returns five separate collections:

- `assignments`: Canvas assignment resources with a stable course/resource ID when available.
- `assessments`: Canvas quiz resources, kept separate from ordinary assignments.
- `tasks`: items found under an explicit Homework / To Do section.
- `studyTopics`: items found under explicit Study, Review, Learning Targets, Learning Objectives, Vocabulary, or Key Concepts sections.
- `classActivities`: items found under explicit In Class / Classwork / Agenda sections.

Each record preserves source text and section context. The parser does not infer a calendar deadline from phrases such as "due BOC Friday"; it preserves that wording in `dueText` and marks the item for review. A date is normalized only when the source contains an explicit timezone-aware timestamp. Quiz publication state is preserved when the source exposes it; unpublished items must not be silently treated as active assignments.

## Classification rules

- A linked Canvas assignment or quiz is classified from its resource URL or Canvas semantic metadata (`data-api-returntype` / `data-course-type`).
- Text under a Homework / To Do heading is a task.
- Text under a Study / Review / Learning Objectives heading is study material.
- Text under an In Class / Classwork / Agenda heading is a classroom activity, not automatically homework.
- An ordinary day heading or arbitrary paragraph is not enough to create an assignment.
- Duplicate linked resources are de-duplicated by resource type and Canvas resource ID.

These are conservative first-pass rules. Teacher-created pages vary. If a course uses different headings or a table layout the parser does not recognize, it should return diagnostics rather than inventing tasks or study topics. Add sanitized synthetic fixtures and tests before adding support for another layout.

## Tests

Run locally:

```bash
node --test scripts/canvas-observer/assignment-reader.test.js
node --test scripts/canvas-observer/learning-content-reader.test.js
```

GitHub Actions runs both test files for changes under `scripts/canvas-observer/`.

## Current limitations

- The parser processes a DOM document supplied by an already-authorized caller. It does not navigate, click, sign in, switch observed students, or collect credentials.
- The new learning-content reader is not connected to the production import endpoint or the 4.0 UI yet.
- There is no active Canvas browser worker and no real daily assignment sync. The existing scheduled endpoint remains a placeholder.
- The current import receiver handles Canvas assignments only; study topics, agenda tasks, and assessments need a reviewed storage/API integration before they appear in the app.
- The parser has not been validated against every Canvas theme or the full set of teacher page layouts.

## Production requirements

For real student data, use a school-approved Canvas integration with least-privilege access, or an explicitly authorized export/import workflow. A pairing code or individual consent does not automatically settle every school/platform authorization requirement. Keep school isolation and verified numeric Canvas identity checks. Do not place student records, pairing codes, session cookies, or credentials in fixtures, CI output, or source control.

Do not enable production syncing until the worker can prove which school and verified Canvas user it is reading, authenticate to the import receiver with school-scoped credentials, and write auditable sync logs. The existing shared worker secret is not sufficient as a final multi-school trust boundary.
