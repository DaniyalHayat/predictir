# Bounded catalog loading

The initial category request and visible-page catalog refresh now have a 20-second end-to-end deadline. A stalled response produces a readable error with the existing Try again action, clears the loading state and preserves the existing list during a failed refresh. Switching category or unmounting still cancels the request without showing an error for the abandoned selection.

The shared JSON transport also has a 65-second default ceiling for other requests. More specific existing caller deadlines remain effective. The deadline covers both the wait for response headers and consumption of the JSON body, and is cleared after completion. HTML responses, malformed JSON and excessive response bodies retain their existing validation.

This bounds the interface's wait; it does not establish the cause of any particular production outage or substitute for checking the deployed frontend/backend revision, backend address, health and upstream connectivity. There is no retry loop or synthetic market fallback. Actual local HTTP tests exercise servers that never send headers and servers that send partial JSON without finishing; both return typed timeout errors. Normal JSON succeeds and explicit caller cancellation remains an AbortError.

## Account interruption recovery

An initial session failure now offers an explicit retry in the account panel, paper-entry view and portfolio. One action retries session verification; a successful verification restores the paper engine and ledger without a page refresh. Fresh guest ledgers receive the existing $20,000 simulated starting balance, while retained balances, trade history and cash movements remain intact. The recovery path performs the same verified identity, active-browser identity and guest-expiry checks as normal paper writes. An unavailable owner identity never falls back to a guest account. Owner portfolio conflict review and revision checks remain unchanged. There is no automatic retry loop.

## Browser stream presence

Browser quote streams negotiate an opaque presence lease. An active browser renews it every 15 seconds through the authenticated, same-origin `POST /api/stream/lease` endpoint. After the 45-second lease expires, the backend removes the subscription and destroys the stream socket, including when a hosted proxy retains a disconnected browser or a socket is backpressured. Normal stream lifetimes, connection caps and streaming allowances remain unchanged.

Renewals can extend only an existing, unexpired lease belonging to the same trusted client IP and authenticated capability kind. Request bodies allow exactly one UUID lease identifier and are bounded to 256 bytes. The proxy shares one five-second budget across body reading and upstream I/O; the backend also bounds complete body reads to five seconds. Renewals use the existing global and per-IP ingress limits plus a five-second minimum interval per lease, with no exchange requests or database quota writes. Closing or completing a browser stream cancels its timer and pending renewal. Older backends without the lease acknowledgment continue using the existing stream protocol during rollout.

Lease ownership is held in process memory. Before increasing a backend beyond one replica, configure routing affinity for stream and renewal requests or implement a shared lease registry. A renewal reaching a process that does not own its lease receives a safe 404 and the browser reconnects.
