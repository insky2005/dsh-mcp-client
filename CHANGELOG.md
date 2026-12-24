# Changelog

## 0.8.0 — 2026-12-24

### Added

- Retry an initial connection failure with the same bounded exponential backoff used for dropped connections; tools are registered after recovery.
- Reconnect immediately when `credentials/reference-updated` matches a referenced `${credential:...}` value, or when a non-connected OAuth record changes via `credentials/record-updated`.
- Add `/mcp-reconnect <serverName>` with a `serverName` input hint. It resets the retry budget and immediately reconnects without starting browser authorization.
- Add OAuth refresh coverage for passive reconnect after expiry, for valid grants, and for permanently rejected refresh tokens.

### Fixed

- URL elicitation cancellation now aborts the original MCP request instead of leaving it pending while only hiding the prompt.
- The URL waiting prompt closes when the original MCP call settles (success, failure, timeout or cancellation), even when no `notifications/elicitation/complete` arrives.
- Wait for optional OAuth services (`credentials` and `webServer`) during startup instead of failing permanently.
- OAuth restart reuses the saved grant passively; only `/mcp-auth` forces a fresh browser authorization.
- Add the missing `serverName` input hint for `/mcp-auth`.
- On `invalid_grant`/`invalid_dpop_proof`, clear the unusable OAuth tokens and report `authorizing` instead of retrying the dead refresh token.
- Treat invalid or unauthorized OAuth clients as unusable registrations and clear them during refresh.

### Changed

- Client version reported to MCP servers is now `0.8.0`.
- `/mcp-reconnect` is documented as passive: reuse the access token, refresh silently when expired, and never open a browser by itself.
