# Pulsewatch

**Know when your APIs stop beating.**

Pulsewatch is a multi-tenant HTTP API monitoring platform built with **NestJS, TypeScript, PostgreSQL, Redis, and BullMQ**. It periodically checks configured HTTP endpoints, records monitoring history, detects incidents, and notifies organization administrators when a monitor reaches its automatic-pause threshold.

The project demonstrates production-oriented backend engineering concepts, including background job processing, recurring scheduling, distributed locking, rate limiting, JWT authentication, organization-scoped authorization, transactional workflows, and automated testing.

| Resource | Link |
|---|---|
| Live API | [pulsewatch-wviv.onrender.com](https://pulsewatch-wviv.onrender.com) |
| Backend repository | [MMDdx/pulsewatch](https://github.com/MMDdx/pulsewatch) |
| Frontend repository | [MMDdx/pulse-watch-frontend](https://github.com/MMDdx/pulse-watch-frontend) |

---

## Contents

- [Overview](#overview)
- [Key capabilities](#key-capabilities)
- [Architecture](#architecture)
- [Monitoring lifecycle](#monitoring-lifecycle)
- [Technology stack](#technology-stack)
- [API reference](#api-reference)
- [Local development](#local-development)
- [Docker development](#docker-development)
- [Dockerized testing](#dockerized-testing)
- [Environment variables](#environment-variables)
- [Testing](#testing)
- [Production deployment](#production-deployment)
- [Project structure](#project-structure)
- [Security considerations](#security-considerations)
- [Roadmap](#roadmap)
- [License](#license)

---

## Overview

Unexpected API downtime can affect users, integrations, and business operations. Manually checking endpoints does not scale when a team operates multiple services or needs continuous visibility into availability and response times.

Pulsewatch automates HTTP endpoint monitoring. Users create organizations, add monitors, and configure each monitor's check interval and timeout. The application schedules checks in the background, stores their results, and evaluates consecutive failures to identify service incidents.

The platform also supports team workflows. Organization owners and administrators can invite colleagues by email, manage membership, and receive notifications when a monitor is automatically paused. Team members can acknowledge incidents, while monitoring recovery remains automated.

Pulsewatch consists of a REST API and a background processing system. The API and BullMQ processor currently run in the same NestJS application service; PostgreSQL and Redis provide persistent storage and queue infrastructure.

## Key capabilities

### Authentication and authorization

- User registration and login.
- JWT-based authentication using Bearer tokens.
- Password hashing with Argon2.
- Organization-scoped authorization and membership checks.
- Role-based permissions for `OWNER`, `ADMIN`, and `MEMBER` roles.
- Redis-backed API rate limiting.

### Organization and team management

- Create and retrieve organizations.
- List organization members and their roles.
- Add and remove members, subject to role restrictions.
- Invite users by email with an assigned organization role.
- List, revoke, and reissue eligible invitations.
- Accept invitations using a one-time token linked to the invited email address.
- Invitation tokens are stored as hashes rather than plaintext tokens.

### HTTP monitoring

- Create, update, pause, resume, and delete HTTP monitors.
- Configure check intervals and request timeouts.
- Schedule recurring checks through BullMQ.
- Trigger an on-demand check through the API.
- Store individual check results with `SUCCESS`, `FAILURE`, or `TIMEOUT` status.
- Retrieve paginated check history and monitor statistics.
- Retrieve aggregated response-time time series for supported periods.
- Track consecutive failures and automatically pause persistently failing monitors.

### Incident management

- Open incidents after repeated monitor failures.
- Prevent duplicate unresolved incidents for the same monitor.
- Acknowledge incidents and record the acknowledging user and timestamp.
- Automatically resolve open and acknowledged incidents after monitor recovery.
- Create, list, and retrieve organization-scoped incidents.

### Dashboard and notifications

- Organization dashboard summary, including monitor and incident information.
- Recent monitor and incident data for the dashboard.
- Email notifications to organization owners and administrators when a monitor is automatically paused after repeated failures.
- Email delivery through the Maileroo HTTP API.

### Background processing and reliability

- Recurring monitoring jobs managed by BullMQ and Redis.
- Redis-backed distributed locks to prevent overlapping checks for the same monitor.
- Atomic database updates for consecutive failure tracking.
- Automatic removal of recurring schedules when monitors are paused or deleted.
- Queue retries with configured backoff behavior.

---

## Architecture

```mermaid
flowchart TD
    Client[Frontend / API Client]

    subgraph App[Pulsewatch NestJS Application]
        API[REST API]
        Auth[Authentication and Authorization]
        Org[Organization Services]
        Monitor[Monitor Services]
        Incident[Incident Services]
        Queue[Monitor Queue Service]
        Worker[BullMQ Monitor Processor]
        Checker[HTTP Monitor Checker]
        Notify[Notification Service]
    end

    Redis[(Redis)]
    DB[(PostgreSQL)]
    Maileroo[Maileroo API]
    Targets[External HTTP Endpoints]

    Client --> API
    API --> Auth
    API --> Org
    API --> Monitor
    API --> Incident
    Auth --> DB
    Org --> DB
    Monitor --> DB
    Incident --> DB
    Monitor --> Queue
    Queue <--> Redis
    Redis <--> Worker
    Worker <--> Redis
    Worker --> Checker
    Checker --> Targets
    Checker --> DB
    Worker --> Incident
    Incident --> DB
    Worker --> Notify
    Notify --> Maileroo
```

### Core components

| Component | Responsibility |
|---|---|
| NestJS | REST API, dependency injection, application modules, and business logic |
| Prisma 7 | Type-safe PostgreSQL access and schema migrations |
| PostgreSQL | Users, organizations, memberships, invitations, monitors, checks, and incidents |
| Redis | BullMQ queue storage, distributed locks, and rate-limit storage |
| BullMQ | Recurring monitoring jobs and asynchronous processing |
| ioredis | Redis connections used by queues, locks, and rate limiting |
| Passport and JWT | Authentication strategy and access-token validation |
| Argon2 | Password hashing |
| Maileroo | Transactional email delivery through an HTTP API |

The API and monitoring processor currently run together in one service. They can be separated into distinct API and worker deployments later if independent scaling becomes necessary. If that architecture is adopted, the worker module must not also be started in the API process.

## Monitoring lifecycle

1. An authorized organization member creates a monitor and configures its interval and timeout.
2. The monitor queue service registers a recurring BullMQ job.
3. BullMQ stores and schedules the job through Redis.
4. The processor receives the job and checks that the monitor still exists and is active.
5. The processor acquires a Redis lock for the monitor to avoid overlapping checks.
6. The HTTP checker sends a request to the configured endpoint.
7. The result is persisted as a monitor check in PostgreSQL.
8. The processor updates the consecutive-failure counter and applies the incident rules.
9. When the monitor recovers, its active incident is resolved automatically.

### Failure and recovery policy

The current thresholds are:

| Condition | Action |
|---|---|
| 3 consecutive failed checks | Open an incident if no unresolved incident already exists |
| 6 consecutive failed checks | Automatically pause the monitor and remove its recurring schedule |
| Successful check after failures | Reset the consecutive-failure counter and resolve active incidents |

An incident can be `OPEN`, `ACKNOWLEDGED`, or `RESOLVED`. Acknowledgment records who acknowledged the incident and when. Acknowledgment does not stop monitoring or prevent automatic resolution after recovery.

### Distributed locking

Before checking a monitor, the processor attempts to acquire a Redis lock with a unique token and a TTL based on the monitor timeout. The lock prevents concurrent workers from running overlapping checks for the same monitor. Release is performed using the lock token so that a process cannot release a lock owned by another process. If a process fails before releasing the lock, the TTL allows the lock to expire.

---

## Technology stack

| Technology | Purpose |
|---|---|
| TypeScript | Application language |
| NestJS | Backend framework |
| Bun | Package manager, scripts, and test runner |
| Node.js | Runtime for the compiled production application |
| PostgreSQL | Relational database |
| Prisma 7 | ORM, generated client, and migrations |
| Redis | Queue, locking, and rate-limit infrastructure |
| BullMQ | Background jobs and recurring scheduling |
| ioredis | Redis client |
| Passport | Authentication integration |
| JWT | Access-token authentication |
| Argon2 | Password hashing |
| Maileroo | Email delivery |
| Docker Compose | Local services and containerized test environment |
| Bun Test | Unit, integration, and E2E tests |

### Hosted infrastructure

| Service | Current use |
|---|---|
| Render | Hosts the NestJS API and monitoring processor |
| Neon | Managed PostgreSQL for production |
| Upstash | Managed Redis for production |
| Cloudflare | Hosts the separate frontend deployment |

The Docker setup currently supports local development and testing. Production hosting remains on the services listed above; publishing a production image to a container registry is a separate deployment step.

---

## API reference

Protected endpoints require a JWT access token:

```http
Authorization: Bearer <access_token>
```

The following table summarizes the main routes. DTO validation, authorization, and supported query parameters are enforced by the API.

### Authentication

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/auth/register` | Register a user |
| `POST` | `/auth/login` | Authenticate and return an access token |

### Organizations and members

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/organization` | Create an organization |
| `GET` | `/organization` | List organizations accessible to the current user |
| `GET` | `/organization/:id` | Retrieve organization details and current user's role |
| `GET` | `/organization/:id/members` | List organization members |
| `POST` | `/organization/:id/members` | Add an existing user by user identifier |
| `DELETE` | `/organization/:id/members/:memberId` | Remove an organization member |

### Organization invitations

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/organization/:id/invitations` | Create and email an invitation |
| `GET` | `/organization/:id/invitations` | List organization invitations |
| `DELETE` | `/organization/:id/invitations/:invitationId` | Revoke a pending invitation |
| `POST` | `/invitations/accept` | Accept an invitation using its token |

Invitation acceptance requires an authenticated user whose email matches the invited email address. Invitation tokens expire and are stored as hashes in the database.

### Monitors

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/organizations/:organizationId/monitors` | Create a monitor |
| `GET` | `/organizations/:organizationId/monitors` | List organization monitors |
| `GET` | `/organizations/:organizationId/monitors/:monitorId` | Retrieve monitor details |
| `PATCH` | `/organizations/:organizationId/monitors/:monitorId` | Update a monitor |
| `DELETE` | `/organizations/:organizationId/monitors/:monitorId` | Delete a monitor |
| `POST` | `/organizations/:organizationId/monitors/:monitorId/pause` | Pause a monitor |
| `POST` | `/organizations/:organizationId/monitors/:monitorId/resume` | Resume a monitor |
| `POST` | `/organizations/:organizationId/monitors/:monitorId/check` | Enqueue an immediate check |
| `GET` | `/organizations/:organizationId/monitors/:monitorId/checks` | Retrieve paginated check history |
| `GET` | `/organizations/:organizationId/monitors/:monitorId/stats` | Retrieve monitor statistics |
| `GET` | `/organizations/:organizationId/monitors/:monitorId/timeseries` | Retrieve aggregated time-series data |

The time-series endpoint supports `period=1h`, `period=24h`, and `period=7d`. The manual-check endpoint enqueues background work; an HTTP `202 Accepted` response means the job was queued, not that the HTTP check has already completed.

### Incidents

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/incident/:organizationId` | Create an incident |
| `GET` | `/incident/:organizationId` | List organization incidents |
| `GET` | `/incident/:organizationId/:incidentId` | Retrieve incident details |
| `POST` | `/incident/:organizationId/:incidentId/acknowledge` | Acknowledge an incident |

### Dashboard

| Method | Endpoint | Description |
|---|---|---|
| `GET` | `/organizations/:organizationId/dashboard` | Retrieve organization dashboard summary and recent activity |

All organization resources are protected by membership and role checks. A user's access to one organization does not grant access to another organization's resources.

---

## Local development

### Prerequisites

For running the backend directly on your machine, install:

- [Bun](https://bun.sh/)
- [Node.js](https://nodejs.org/) (for the compiled production runtime and tooling where needed)
- [PostgreSQL](https://www.postgresql.org/)
- [Redis](https://redis.io/)
- [Git](https://git-scm.com/)

Docker-based development is also available and is described in the next section.

### 1. Clone the repository

```bash
git clone https://github.com/MMDdx/pulsewatch.git
cd pulsewatch
```

### 2. Install dependencies

```bash
bun install
```

### 3. Configure the environment

Create a local `.env` file using the variables in [Environment variables](#environment-variables). Use a dedicated local PostgreSQL database and Redis instance.

### 4. Generate Prisma Client

```bash
bunx prisma generate --config prisma7.config.ts
```

### 5. Apply development migrations

```bash
bunx prisma migrate dev --config prisma7.config.ts
```

> **Database safety:** `migrate dev` is intended for a development database. Do not point it at the production Neon database. Use `prisma migrate deploy` when applying committed migrations to a deployment environment.

### 6. Start the development server

```bash
bun run start:dev
```

The API is available at `http://localhost:3000` by default. The root route returns a simple health response.

---

## Docker development

The repository includes a multi-stage `Dockerfile`, `.dockerignore`, and `compose.yaml`. Docker Compose can run the API, PostgreSQL, and Redis together. The API process also starts the BullMQ monitoring processor through the current NestJS module configuration.

### 1. Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) or Docker Engine with the Compose plugin.
- A copy of `.env.docker.example` named `.env.docker`.

### 2. Configure local secrets

On PowerShell:

```powershell
Copy-Item .env.docker.example .env.docker
```

On macOS/Linux:

```bash
cp .env.docker.example .env.docker
```

Set a local JWT secret and your Maileroo configuration in `.env.docker`. Do not commit `.env.docker` or place production credentials in it.

### 3. Start PostgreSQL and Redis

```bash
docker compose up -d postgres redis
```

Wait until both services report healthy:

```bash
docker compose ps
```

### 4. Apply migrations to the local Docker database

```bash
docker compose --profile tools run --build --rm migrate
```

This runs the committed Prisma migrations against the Compose PostgreSQL service. The Compose configuration supplies Docker-internal database URLs; it does not use the Neon production database.

If the Docker base image registry is unavailable, the local Prisma CLI can also be used from the host. With the Compose PostgreSQL port mapped to `127.0.0.1:5433`, set `DIRECT_URL` temporarily to the local Docker database and run:

```powershell
$env:DIRECT_URL = "postgresql://pulsewatch:local_pulsewatch_password@127.0.0.1:5433/pulsewatch?schema=public"
bunx prisma migrate deploy --config prisma7.config.ts
Remove-Item Env:DIRECT_URL
```

Verify the host and database name before executing migrations. Never use a production URL for this local workflow.

### 5. Build and start the API

```bash
docker compose up --build -d api
```

Check container health and logs:

```bash
docker compose ps
docker compose logs -f api
```

The API should respond at `http://localhost:3000`.

### Docker services

| Service | Purpose | Default access |
|---|---|---|
| `api` | NestJS REST API and BullMQ processor | `http://localhost:3000` |
| `postgres` | Local application database | Host-bound to `127.0.0.1:5433` |
| `redis` | Application queue, locks, and rate limiting | Internal Docker network |

The Compose API service uses `NODE_ENV=development` with local, non-TLS Redis. Production configuration must continue to use authenticated TLS Redis or another explicitly supported secure deployment connection.

---

## Dockerized testing

The `tests` Compose profile provides isolated PostgreSQL and Redis services plus a Bun test-runner container. It keeps test infrastructure separate from the normal local application database and Redis service.

### 1. Start test dependencies

```bash
docker compose --profile tests up -d postgres-test redis-test
```

### 2. Apply test database migrations

```bash
docker compose --profile tests run --build --rm migrate-test
```

### 3. Run E2E tests in Docker

```bash
docker compose --profile tests run --build --rm test
```

### 4. Run integration tests in Docker

```bash
docker compose --profile tests run --rm test bun run test:integration
```

The integration-test service must set `REDIS_HOST=redis-test` and `REDIS_PORT=6379`, because integration tests that create their own Redis connection use these variables. Within a container, `127.0.0.1` refers to that container itself; Docker service names are used for container-to-container communication.

### Latest reported Docker test results

The latest test output provided for this repository reported:

| Suite | Result |
|---|---:|
| E2E | 131 passed, 0 failed |
| Integration | 8 passed, 0 failed |

These are results from the reported local Docker runs, not a guarantee that every future commit has passed. Run the commands above after making changes.

### Useful Docker commands

```bash
# List services and health status
docker compose ps

# Follow API logs
docker compose logs -f api

# Run E2E tests
docker compose --profile tests run --rm test

# Run integration tests
docker compose --profile tests run --rm test bun run test:integration

# Stop containers but preserve named volumes
docker compose down
```

> **Warning:** Avoid `docker compose down -v` during routine cleanup. The `-v` option deletes named volumes, including local PostgreSQL and Redis data for this Compose project.

---

## Environment variables

The exact values depend on whether the application runs locally, in Docker, or in production. Never commit actual secrets.

| Variable | Purpose | Example / notes |
|---|---|---|
| `NODE_ENV` | Runtime environment | `development`, `test`, or `production` |
| `PORT` | HTTP server port | `3000` |
| `DATABASE_URL` | Application PostgreSQL connection | Use the pooled URL where appropriate for hosted PostgreSQL |
| `DIRECT_URL` | Direct PostgreSQL connection used by Prisma CLI/configuration | Use a direct, non-pooled connection for migrations when required by the provider |
| `JWT_SECRET` | Signs JWT access tokens | Use a strong, unique secret per environment |
| `EXPIRES_IN` | JWT expiration setting | For example, `30m` |
| `REDIS_URL` | Redis connection for BullMQ, locks, and rate limiting | Local example: `redis://redis:6379`; hosted Redis may require `rediss://` and authentication |
| `REDIS_HOST` | Host used by integration tests that create a direct Redis connection | Docker test service: `redis-test` |
| `REDIS_PORT` | Port used by integration tests that create a direct Redis connection | Docker test service: `6379` |
| `THROTTLER_KEY_PREFIX` | Namespace for rate-limit keys | Use an environment-specific prefix |
| `MAILEROO_API_KEY` | Maileroo API authentication | Keep secret |
| `MAIL_FROM_EMAIL` | Verified sender email address | Must be configured with Maileroo |
| `MAIL_FROM_NAME` | Sender display name | `Pulsewatch` |
| `FRONTEND_ORIGIN` | Allowed frontend origin(s) for CORS | Use the actual frontend origin; local example: `http://localhost:5173` |
| `FRONTEND_URL` | Base URL used when generating invitation links | Use the actual frontend URL |

The Docker Compose file supplies the local database and Redis URLs for its services. `.env.docker` supplies local application secrets and email settings. The test profile loads `.env.test` and overrides database and Redis connection values with Docker service names.

---

## Testing

Pulsewatch uses Bun's test runner for unit, integration, and end-to-end testing.

### Unit tests

```bash
bun test
```

### Integration tests

```bash
bun run test:integration
```

Integration tests exercise interactions between services such as monitor processing, Redis locking, queue behavior, and incident management.

### End-to-end tests

```bash
bun run test:e2e
```

E2E tests exercise application behavior through HTTP requests, including authentication, organization permissions, monitor operations, invitations, dashboard access, and incident workflows.

### Type checking and production build

```bash
bunx tsc --noEmit
bun run build
```

For Dockerized E2E and integration tests, use the commands in [Dockerized testing](#dockerized-testing).

---

## Production deployment

The current hosted deployment uses:

- **Render** for the NestJS API and monitoring processor.
- **Neon** for managed PostgreSQL.
- **Upstash** for managed Redis.
- **Cloudflare** for the separate frontend.

Live API: [https://pulsewatch-wviv.onrender.com](https://pulsewatch-wviv.onrender.com)

### Production configuration notes

- Set `NODE_ENV=production` in the hosted backend environment.
- Use production PostgreSQL credentials and the appropriate pooled/direct connection URLs.
- Use authenticated TLS Redis (`rediss://`) or another explicitly supported secure Redis connection. Do not use the local unauthenticated Compose Redis URL in production.
- Configure a strong, private `JWT_SECRET`.
- Configure `FRONTEND_ORIGIN` and `FRONTEND_URL` to match the deployed frontend origin.
- Configure Maileroo credentials and a verified sender address.
- Apply committed Prisma migrations with `prisma migrate deploy`; do not run `migrate dev` against production.
- The API and monitoring processor currently run in the same service. Use an always-on service for continuous monitoring workloads.

The Docker setup currently documents reproducible local development and testing. A published production Docker image and automated image-release pipeline are not part of this deployment description.

---

## Project structure

```text
.
├── prisma/
│   ├── migrations/              # Committed database migrations
│   └── schema.prisma            # Prisma data model
├── src/
│   ├── auth/                    # Registration, login, JWT authentication
│   ├── common/                  # Shared guards, decorators, and utilities
│   ├── dashboard/               # Organization dashboard endpoints
│   ├── incident/                # Incident creation, acknowledgment, and resolution
│   ├── monitor/                 # Monitor CRUD, checks, queue, processor, and locks
│   ├── notifications/           # Maileroo notification integration
│   ├── organization/             # Organizations, membership, and invitations
│   ├── prisma/                  # Prisma service and database integration
│   ├── user/                    # User-related functionality
│   ├── generated/prisma/        # Generated Prisma Client (not committed)
│   ├── app.module.ts
│   └── main.ts
├── test/
│   ├── e2e/                     # HTTP-level end-to-end tests
│   └── integration/             # Cross-service integration tests
├── Dockerfile
├── .dockerignore
├── compose.yaml                 # Local and test service definitions
├── .env.docker.example          # Local Docker environment template
├── prisma7.config.ts            # Prisma 7 CLI configuration
├── package.json
└── bun.lock
```

---

## Security considerations

- Passwords are hashed with Argon2; plaintext passwords must never be stored.
- Protected API routes require JWT authentication.
- Organization membership and role checks are enforced by the backend, not only by frontend visibility rules.
- Invitation tokens are generated using cryptographically secure randomness and stored as hashes.
- Redis-backed rate limiting and distributed locking are used to improve reliability and protect shared operations.
- Production Redis connections must use the secure connection mode required by the application configuration.
- Secrets belong in environment variables or a secrets manager, never in source control or Docker images.
- Do not expose database URLs, Redis credentials, JWTs, invitation tokens, or Maileroo API keys in logs.

The current authentication model uses JWT Bearer tokens. Review token storage, expiration, session invalidation, CORS, and deployment headers as part of the production security configuration.

---

## Roadmap

Potential future improvements include:

- Separate API and worker deployments for independent scaling.
- Public organization status pages.
- Additional monitor types, such as TCP and DNS checks.
- Configurable incident thresholds.
- Slack, Discord, and webhook notifications.
- More advanced alerting rules and performance analytics.
- Automated CI/CD for tests, Docker image builds, and image publication to a container registry.

---

## License

No license file is currently included in this repository. Unless a license is added, standard open-source reuse and redistribution permissions should not be assumed.
