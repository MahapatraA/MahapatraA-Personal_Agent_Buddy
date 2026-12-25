# Deploying Buddy

M22 provides a portable single-host deployment foundation, not a managed hosting service. The mobile application is distributed separately (Expo development/native builds). Deployment does not require any optional AI/Google/FCM credentials to start the API.

## Local development (Docker)

Install Docker Engine/Desktop and the Docker Compose v2 plugin (2.24 or later). From the repository root:

```bash
cp .env.example .env  # first run only; do not overwrite existing configuration
# Set BUDDY_DEV_JWT_SECRET in .env to the output of: openssl rand -hex 32
docker compose -f docker/docker-compose.yml -f docker/compose.dev.yml up --build -d --wait
curl --fail http://127.0.0.1:3000/api/health/ready
docker compose -f docker/docker-compose.yml -f docker/compose.dev.yml ps
```

The overlay starts PostgreSQL, Redis, the one-shot migration service, API and worker. API and datastore ports are bound to loopback. The development database password defaults to `change_me`; use a different URL-safe alphanumeric password in `.env` if desired (existing PostgreSQL volumes retain their old password). All provider integrations are optional. Leave them blank for a disposable local smoke run.

The infrastructure-only command from README still works for running Node directly on your host. Stop the local stack with:

```bash
docker compose -f docker/docker-compose.yml -f docker/compose.dev.yml down
```

Named database and Redis volumes persist. Never use `down -v` unless explicitly deleting a disposable stack. For physical mobile device testing, configure a controlled reachable development backend as explained in the mobile README; this stack intentionally does not publish the API to the LAN.

## Production topology

```text
Mobile app -- HTTPS --> Caddy :443 --> API :3000 (private)
                                      |        |
                                     TLS      worker (optional)
                                      |        |
                               external PostgreSQL + TLS Redis
```

- Linux host with Docker/Compose, firewall permitting inbound HTTPS and HTTP for certificate issuance, public DNS pointing directly at this host. No direct publication of API, database, Redis or metrics ports.
- External PostgreSQL 16-compatible service with verified TLS, durable encrypted storage, backups and a database reserved for Buddy. External Redis 7-compatible service with authenticated TLS, noeviction, appropriate persistence and a dedicated namespace if jobs are enabled. Restrict both services to the application network/host.
- Use a migration database role with DDL privileges and a separate minimally privileged runtime role. Grant the runtime role only necessary connect, schema usage, table DML and sequence usage privileges (including default privileges for future objects created by the migration role). Test grants in staging.
- Hostname verification uses the system/Node trusted CA set. If a private CA is needed, mount its public CA file read-only using a deployment-specific Compose override and set `NODE_EXTRA_CA_CERTS` for API, worker and migrator. Never disable TLS verification.
- Caddy terminates TLS, overwrites forwarded client IP and excludes internal metrics. Express trusts only the explicit Caddy container address. If the default edge subnet overlaps an existing network, set both `BUDDY_EDGE_SUBNET` and `BUDDY_PROXY_IP` to a free subnet/address. Do not attach untrusted workloads to these networks. A CDN/load balancer in front requires a separate reviewed proxy-trust setup.

## First deployment

Build the image from a reviewed commit. Pin the image tag or digest and review/scan both the Node and Caddy base images before production use.

```bash
docker build --pull -t buddy-backend:v1-candidate backend
umask 077
cp docker/production.env.example .env.production
cp docker/migration.env.example .env.migrate
```

Edit the files locally; never commit or print their contents. Set:

- `BUDDY_IMAGE` to the reviewed tag above and `BUDDY_DOMAIN` to the real DNS name (hostname only, no scheme or path).
- `DATABASE_URL` in both files to the **same** database, using the appropriate role and a URL ending in `?sslmode=verify-full`. Percent-encode user/password URL components. Use single-quoted dotenv values when needed to avoid interpolation.
- `JWT_SECRET` in the runtime file to an independent random secret (e.g. generate with `openssl rand -hex 32`). Keep encryption keys independent and securely backed up.
- For automation, set `JOBS_ENABLED=true`, a password-authenticated `rediss://` URL, and a unique `JOBS_PREFIX`. Start with the jobs profile. Otherwise leave jobs disabled and omit the profile.
- Configure optional integrations from `.env.example`, with exact HTTPS OAuth callbacks, restricted scopes and explicit consent. Do not add production provider credentials to CI.

Run:

```bash
docker compose --env-file .env.production -f docker/compose.production.yml config --quiet
docker compose --env-file .env.production -f docker/compose.production.yml up -d --wait
# If JOBS_ENABLED=true, use the following instead of the preceding up command:
# docker compose --env-file .env.production -f docker/compose.production.yml --profile jobs up -d --wait
```

The migration process exits successfully after applying the checked-in Drizzle SQL; a session advisory lock serializes simultaneous M22 migrators. A failed migration blocks API and worker startup. The migrator receives only its dedicated configuration file. Caddy stores ACME material in persistent volumes. Verify HTTPS health/readiness using your real domain, test protected routes, and verify worker status with `docker compose ps` (include the same file/env/profile options). The worker health marker is refreshed after successful scheduler ticks when both Redis connections are ready; a stale marker becomes unhealthy. It is not proof of notification delivery or successful processing of every job.

## Updates, recovery and operations

1. Back up PostgreSQL, Redis state where needed, and deployment secrets securely; test restoration separately. Review migration compatibility and image changes.
2. Stop API/worker before schema changes. Build the new immutable image, update `BUDDY_IMAGE` in the runtime file, and remove the old completed migration container using the same Compose options and `rm -f migrate`. Start with `up -d --wait` and the correct jobs profile so migration must succeed before serving.
3. Check readiness, logs, worker status, auth, OAuth and device notifications in staging first. The runtime image includes no dev dependencies or application secrets. Containers use bounded JSON logs; preserve Caddy certificate volumes.
4. If rollout fails, keep traffic stopped while diagnosing. Roll back to a previous image only when schema compatibility is known; otherwise restore the verified backup according to a documented recovery plan. Never automatically run destructive reverse migrations.

Use private metrics endpoints only through a controlled local scrape path with an independent token. Do not enable access/query logging that exposes OAuth codes, tokens, or personal content. Docker's health status alone does not automatically restart an unhealthy running service; alert and investigate. Configure external uptime/worker health monitoring, CPU/memory and connection limits, provider budgets, secret rotation, backup retention and restore drills.

This topology intentionally keeps one API instance with process-local rate limits; distributed admission controls and capacity testing are required before horizontal scaling or untrusted public traffic. It does not provision cloud resources, DNS, certificates in advance, or app-store releases. Live-provider, native-device, independent security and load testing remain release gates.

## CI smoke verification

[Deployment CI](.github/workflows/deployment-ci.yml) validates the production configuration and Caddyfile, builds and starts the disposable local stack, verifies the image is non-root, reruns migrations and uses real HTTP/auth/PostgreSQL/Redis worker execution. It also exercises Caddy with a verified local HTTPS certificate and checks that internal metrics are blocked. Synthetic reminders cannot send live FCM notifications; the worker must record the expected failed delivery exactly once. CI destroys only its own disposable volumes.
