# Security policy

This policy covers Enmesh Hub, Enmesh Capture, the geometry worker, and the deployment files in this repository.

## Report a vulnerability

Email [contact@enmesh.app](mailto:contact@enmesh.app) with the subject “Enmesh security report.” Keep vulnerability details out of public issues, pull requests, and review comments.

Include the affected component, version or commit, and relevant deployment configuration. Describe who can trigger the issue, what data or actions it affects, and how to reproduce it. Use an environment you own or have permission to test. Remove credentials, private models, and personal information from any evidence you share.

Keep follow-up in the private report. Give maintainers time to investigate and coordinate a fix before publishing technical details.

## Review a change

- For authentication changes, make sure that the server enforces workspace membership and role checks. Review setup, session, API key, and reverse proxy header handling when those paths change.
- For workspace data, make sure that tenant tables use PostgreSQL Row-Level Security with `org_id`. Make sure that queries run inside `withOrgContext` and tests cover access from another workspace.
- For file access, keep `local_ro` libraries read-only. Make sure that uploads and derivatives stay in their designated writable storage.
- For archive and mesh parsing, make sure that reads stay within their allowed paths. Review limits on memory, file size, and decompression.
- For Enmesh Capture, review changes to browser permissions, page messages, and what data the extension sends to the Hub.
- For deployment and automation, review exposed ports, credentials, dependency sources, and job permissions. Keep secrets out of source, examples, fixtures, and logs.

For findings safe to share in a pull request, cite the affected line, describe the impact, and identify the test that would catch a regression. Use the private reporting route for sensitive findings.
