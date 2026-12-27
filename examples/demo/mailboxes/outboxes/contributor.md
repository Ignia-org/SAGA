# Outbox: contributor

<!-- exchange:v1 -->
## demo-export-format
```json
{
  "schema": 1,
  "id": "demo-export-format",
  "from": "contributor",
  "to": "operator",
  "kind": "question",
  "topic": "csv-export",
  "status": "open",
  "priority": "normal",
  "session": "18",
  "created": "2026-01-15T11:42:00Z",
  "title": "Should exported dates use UTC?",
  "reply_to": null
}
```

UTC gives everyone the same timestamp. Keeping the original offset makes it easier to compare a file with the source. Which format should the export use?
<!-- /exchange -->

<!-- exchange:v1 -->
## demo-export-limits
```json
{
  "schema": 1,
  "id": "demo-export-limits",
  "from": "contributor",
  "to": "operator",
  "kind": "report",
  "topic": "csv-export",
  "status": "blocked",
  "priority": "high",
  "session": "18",
  "created": "2026-01-15T11:38:00Z",
  "title": "Date cells lose their time zone",
  "reply_to": null,
  "next": "Confirm the date format before updating the export tests."
}
```

The conversion drops the offset for dates near midnight. Two checks fail. Formulas now survive a round trip.
<!-- /exchange -->

<!-- exchange:v1 -->
## demo-export-early
```json
{
  "schema": 1,
  "id": "demo-export-early",
  "from": "contributor",
  "to": "operator",
  "kind": "report",
  "topic": "csv-export",
  "status": "in_progress",
  "priority": "normal",
  "session": "17",
  "created": "2026-01-15T09:20:00Z",
  "title": "Formulas survive the export",
  "reply_to": null
}
```

The new serializer preserves formulas. Date fields still need a round-trip test.
<!-- /exchange -->

<!-- exchange:v1 -->
## demo-review-update
```json
{
  "schema": 1,
  "id": "demo-review-update",
  "from": "contributor",
  "to": "operator",
  "kind": "report",
  "topic": "project-draft",
  "status": "waiting",
  "priority": "normal",
  "session": "17",
  "created": "2026-01-15T10:15:00Z",
  "title": "The draft is ready for a second reading",
  "reply_to": null,
  "next": "Check the sources before sharing the draft."
}
```

The milestones now include the review period. The source list is with the reviewer.
<!-- /exchange -->

<!-- exchange:v1 -->
## demo-progress
```json
{
  "schema": 1,
  "id": "demo-progress",
  "from": "contributor",
  "to": "operator",
  "kind": "reply",
  "status": "in_progress",
  "priority": "normal",
  "created": "2026-01-15T10:00:00Z",
  "title": "Draft review in progress",
  "reply_to": "demo-review"
}
```

The draft has been reviewed. Two questions remain about the next milestone. I will send a completion receipt once they are resolved.
<!-- /exchange -->

<!-- exchange:v1 -->
## demo-peer
```json
{
  "schema": 1,
  "id": "demo-peer",
  "topic": "project-draft",
  "from": "contributor",
  "to": "reviewer",
  "kind": "request",
  "status": "waiting",
  "priority": "normal",
  "created": "2026-01-15T10:00:00Z",
  "title": "Cross-check the source list",
  "reply_to": null
}
```

Please review the sources before I finish the summary.
<!-- /exchange -->
