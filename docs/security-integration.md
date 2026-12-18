# Future integration with a separate security project

This is a proposed API contract for the two projects. The current application performs no security assessment and makes no requests to a security service.

After the user opts in, a future adapter could send `POST /v1/assessments` with an authenticated, idempotent request containing only the public repository, the exact commit and the local scan ID.

```json
{
  "schemaVersion": 1,
  "scanId": "f0581ef0-5666-47fc-ba02-ab829cbcb30e",
  "repository": "https://github.com/octocat/Spoon-Knife",
  "commit": "d0dd1f61b33d64e29d8bc1372a94ef6a2fee76a9"
}
```

The other service could return HTTP 202 with an assessment ID, then expose `GET /v1/assessments/{id}` with a state of `queued`, `running`, `completed`, `failed` or `cancelled`. A completed response would include the original identifiers, commit, scope, unavailable checks, and a list of findings. Each finding would have an ID, severity, title, plain-English impact, recommendation and optional file and line references.

The adapter should reject mismatched commits and unexpected formats, display results separately from the quality score and identify the provider. A timeout or rejected request leaves security unassessed. The quality report should remain available independently.
