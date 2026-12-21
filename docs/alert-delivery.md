# Alert delivery

If no delivery service is set up, Hub keeps printer events in the private timeline. Each account can opt in to browser, email, messaging, or webhook notices. Email, messaging, and webhooks go through one operator-configured relay. The browser never supplies a destination URL.

Set `ENMESH_ALERT_VAPID_PUBLIC_KEY`, `ENMESH_ALERT_VAPID_PRIVATE_KEY`, and `ENMESH_ALERT_VAPID_SUBJECT` to enable Web Push. Generate a VAPID pair with the `web-push` CLI. The subject must be a `mailto:` or HTTPS contact URI. Keep the private key in the server secret store. Use HTTPS for Hub so browsers can register its service worker. Changing the key pair requires browsers to enroll again.

Set `ENMESH_ALERT_RELAY_URL` and `ENMESH_ALERT_RELAY_TOKEN` to enable the other channels. The URL must be an HTTPS endpoint under the operator's control. Hub sends a JSON POST with `channel`, `recipient` (the account email), `title`, `body`, and `url`, authenticated by `Authorization: Bearer`. Use a relay that maps this JSON format to your mail or messaging service or a webhook. The relay must enforce its own destination policy. Hub does not offer user-entered webhook URLs or messaging addresses.

Delivery is opt in per account. One browser can be enrolled per account and workspace at a time. Enrolling another browser replaces the old subscription. A user can revoke that enrollment from any signed-in browser. This removes Hub's server record, so the old browser receives no new Hub push notices. Before sending, Hub checks printer mode, alert rules, membership, opt-in, browser enrollment, acknowledgement, mute and quiet hours. Quiet hours suppress external delivery. The alert stays in Hub's timeline. The incident link opens the exact alert in Hub. Browser notices are limited to known push services.

The outbox claims each notice once before making a network request. This avoids duplicate sends after a crash or timeout, but a failed or timed-out attempt can be lost. The outbox records `failed` so an operator can investigate. Acknowledged or revoked notices are suppressed. It does not retry uncertain sends automatically.
