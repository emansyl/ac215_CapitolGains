# Password access and a Cloudflare domain

The root URL shows a password form to visitors. After sign-in, the browser receives an eight-hour, signed session cookie and opens the app. Refreshes and tabs in that browser share the cookie; another browser must sign in separately. The same gate covers frontend API routes and the direct Cloud Run URL, so knowing `*.run.app` does not bypass the login.

## Set the password before merging/deploying

From the repository root, with Node.js and an authorized gcloud account:

```bash
bash src/deployment/setup_site_auth.sh
```

The script prompts twice without echoing the password. Use a unique password of at least 12 characters. It creates or rotates `capitolgains-site-auth` in Secret Manager, containing a salted scrypt password hash and a random session signing key. It grants the runtime and GitHub deploy service accounts access to that secret. Neither the password nor the config is committed or placed in shell history. The GitHub deployment reads the same secret; no duplicate GitHub password secret is needed.

Cloud Run injects `SITE_AUTH_CONFIG` from Secret Manager. GKE deployment copies it into a separate Kubernetes Secret. Both deployments set `SITE_AUTH_REQUIRED=1`, so missing/invalid credentials fail startup instead of leaving the site public. Both replicas use the same signing key. **Create this secret before merging**: deployment stops if it is missing.

Deployment updates the frontend on both platforms. Password rotation also creates a fresh signing key; redeploy both frontends to apply the new config and invalidate old sessions on all instances. Sign out clears the current browser cookie; copied stateless tokens remain valid until expiry or key rotation. This is shared visitor access, not individual user accounts or MFA. Share the password separately with reviewers who need access.

## Cookies, HTTPS and cost controls

Production cookies use `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`, and the host-only `__Host-` prefix. Passwords are submitted in a POST body. Login/logout require a matching Origin, redirects stay within the app, and protected pages/assets are marked private and not cacheable. These cookie attributes follow [OWASP session guidance](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html).

Login permits five attempts per client IP per minute and 30 total attempts per instance per minute, before password hashing. These counters are bounded, in memory, and reset on restart; they are not distributed quotas or a cloud spending cap. Unauthenticated frontend requests are rejected before database/model calls. The existing authenticated Ask limiter and Cloud Run instance limits still apply. DNS-only hosting still sends HTTP traffic to Cloud Run, so request costs are possible. Cloudflare edge controls can be added separately.

Only `/health` is public, and it never queries upstream services. `/api/health`, OpenAPI, reports, member browsing, search and Ask require a session. GitHub smoke tests mint short-lived signed bearer sessions from the secret and still exercise protected routes. GKE checks use a TLS-protected Kubernetes port-forward rather than sending credentials across its public HTTP LoadBalancer. The raw GKE HTTP address can show the login page, but rejects password submission; use Cloud Run HTTPS or add TLS before using GKE as a browser login origin.

This gate protects `frontend-app`. The existing, separate `trade-matcher-api` Cloud Run service remains public; its direct endpoints are not covered by frontend sessions. Making it private and adapting its independent callers is a separate change if all backend access must be restricted. The embedder and Ollama Cloud Run services already require Google authentication.

## Connect the root domain in Cloudflare

Use the root hostname, such as `yourdomain.com`, with no `/login` path in DNS. The application itself serves the password page at `/`.

The mapping option below avoids adding a Google load balancer, but **Cloud Run domain mappings are Preview and Google does not recommend them for production**. A global external Application Load Balancer is Google's recommended production route. See [Google's domain options and limitations](https://docs.cloud.google.com/run/docs/mapping-custom-domains).

1. Verify ownership of your actual root domain using the Google account that will create the mapping:

   ```bash
   gcloud domains list-user-verified
   gcloud domains verify yourdomain.com
   ```

   Complete the Search Console verification by adding its TXT record in Cloudflare DNS.

2. Create the Cloud Run mapping after the authenticated frontend has deployed:

   ```bash
   gcloud components install beta
   bash src/deployment/map_domain.sh create yourdomain.com
   ```

3. In Cloudflare **DNS → Records**, copy **all** returned `status.resourceRecords` exactly. For a root domain these are generally A/AAAA records with name `@`. Use **DNS only** (grey cloud) for this setup; preserve unrelated mail and verification records. Do not point a plain CNAME at the `run.app` URL.

4. Check certificate readiness:

   ```bash
   bash src/deployment/map_domain.sh status yourdomain.com
   ```

   Google issues the HTTPS certificate. Its documented provisioning range is typically about 15 minutes, up to 24 hours. Keeping DNS-only avoids Cloudflare proxy interception during certificate validation/renewal. If you later enable proxying, review Google's Cloudflare/renewal caveats and use Full (strict) TLS; exclude the app from cache rules that could cache authenticated responses. The app will see Cloudflare proxy IPs unless trusted proxy handling is adapted, so its per-client login limit may then be shared by visitors behind the same edge.

5. Open `https://yourdomain.com` in a fresh browser: confirm the password page appears, sign in, browse a company/member, and sign out. Repeat with the direct `run.app` URL to confirm it is also gated. Cookies are host-specific, so signing in on one hostname does not sign you into the other.

## Local development and tests

Authentication stays off when `SITE_AUTH_CONFIG` is absent in local development. To preview it locally, keep the generated config private:

```bash
# From src/frontend-app; the prompt avoids putting a password in shell history (bash).
umask 077
read -r -s -p 'Local test password (12+ characters): ' local_password
printf '%s' "$local_password" | node scripts/site-auth-config.cjs create > /tmp/capitolgains-local-auth.json
unset local_password
SITE_AUTH_CONFIG="$(cat /tmp/capitolgains-local-auth.json)" SITE_AUTH_ALLOW_HTTP=1 npm start
```

Open `http://localhost:3000` after building the frontend. `SITE_AUTH_ALLOW_HTTP=1` is refused in Cloud Run, Kubernetes, or when `SITE_AUTH_REQUIRED=1`. Delete the temporary config after use.

```bash
npm run test:coverage
npm run build
npm run test:auth
```

The browser test uses isolated synthetic fixtures and a public test password, never the deployment secret. It checks the root login, blocked APIs, wrong/right passwords, session reuse across tabs, a fresh visitor, logout, and login-page accessibility. Node tests cover expiry, signing-key/password rotation, redirect/Origin checks, request limits, cookie flags, and upstream isolation.
