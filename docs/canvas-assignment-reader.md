# Canvas assignment reader

## Current implementation

The first reader stage is a deterministic parser in `scripts/canvas-observer/assignment-reader.js`.

It recognizes assignment links with Canvas-style course and assignment IDs, extracts titles from accessible link text, and reads due dates only from explicit `time[datetime]` metadata. Dates without an explicit timezone are not converted into deadlines. Records with missing course names or due dates are marked for review rather than guessed.

The parser is deliberately read-only: it does not navigate, click, sign in, switch student profiles, or collect credentials. It only processes a DOM document that has already been provided to it.

## Tests

Run locally:

```bash
node --test scripts/canvas-observer/assignment-reader.test.js
```

GitHub Actions runs the same tests when the reader or its workflow changes.

## Not yet implemented

- No Canvas browser login or Observer account automation.
- No student switching or unattended collection of student records.
- No integration from the parser into the 4.0 import endpoint.
- No production sync schedule.
- No claim that the current selectors cover every Canvas theme or school configuration.

## Production integration requirements

Canvas course pages vary by institution and theme. Before supporting a layout, add sanitized synthetic HTML fixtures and tests for that layout. Do not put real student names, course data, assignment text, pairing codes, session cookies, or credentials in test fixtures or CI logs.

For production student data, use a school-approved Canvas integration (preferably an institution-authorized API/OAuth arrangement with least-privilege access) or an explicitly authorized export/import process. Do not use a shared Observer password as a substitute for institution-approved application access. Any integration must preserve school isolation, verified numeric Canvas user identity, consent/authorization, and audit logs.
