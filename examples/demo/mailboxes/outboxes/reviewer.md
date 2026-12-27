# Outbox: reviewer

<!-- exchange:v1 -->
## demo-release
```json
{
  "schema": 1,
  "id": "demo-release",
  "from": "reviewer",
  "to": "operator",
  "kind": "report",
  "topic": "release-notes",
  "status": "in_progress",
  "priority": "normal",
  "session": "32",
  "created": "2026-01-15T11:12:00Z",
  "title": "Release notes cover the new import flow",
  "reply_to": null,
  "next": "Compare the screenshots with the latest build."
}
```

The draft explains the validation errors. The last screenshots need checking.
<!-- /exchange -->

<!-- exchange:v1 -->
## demo-guide
```json
{
  "schema": 1,
  "id": "demo-guide",
  "from": "reviewer",
  "to": "operator",
  "kind": "report",
  "topic": "setup-guide",
  "status": "done",
  "priority": "normal",
  "session": "31",
  "created": "2026-01-15T09:30:00Z",
  "title": "Setup instructions verified on a clean checkout",
  "reply_to": null
}
```

The installation steps worked without any additional packages.
<!-- /exchange -->

