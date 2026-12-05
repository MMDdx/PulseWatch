# Pulsewatch

**Know when your APIs stop beating.**

Pulsewatch is a backend API monitoring platform built with **NestJS, TypeScript, PostgreSQL, Redis, and BullMQ**.

It allows users to monitor HTTP endpoints, automatically perform scheduled health checks, track response history, detect incidents, and receive email notifications when something goes wrong.

The project focuses on backend engineering concepts such as background job processing, distributed locking, scheduled tasks, authentication, authorization, multi-tenant access control, and automated testing.

**Live API:** https://pulsewatch-wviv.onrender.com

---

## Table of Contents

- [Overview](#overview)
- [Features](#features)
- [How It Works](#how-it-works)
- [Architecture](#architecture)
- [Tech Stack](#tech-stack)
- [Monitoring and Incident Management](#monitoring-and-incident-management)
- [API Overview](#api-overview)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [Testing](#testing)
- [Deployment](#deployment)
- [Project Structure](#project-structure)
- [Future Improvements](#future-improvements)

---

## Overview

When an API goes down, even a short period of downtime can affect users and business operations. Manually checking endpoints is not a reliable solution, especially when multiple services need to be monitored.

Pulsewatch automates this process.

Users can create organizations, add HTTP monitors, and configure how frequently each endpoint should be checked. Pulsewatch schedules these checks in the background, stores their results, and detects consecutive failures.

When a monitor starts failing, Pulsewatch automatically creates an incident. If failures continue, the monitor can be paused to prevent unnecessary checks. When the endpoint recovers, the incident is automatically resolved.

The application is designed as a **REST API**, with monitoring and background processing handled on the backend.

## Features

### Authentication and Authorization
- User registration and login.
- JWT-based authentication.
- Password hashing using Argon2.
- Role-based access control for organizations.
- Organization membership validation.

### Organization Management
- Create and manage organizations.
- Add members to an organization.
- Remove members.
- Support for three organization roles:
    - `OWNER`
    - `ADMIN`
    - `MEMBER`
- Organization-scoped access to monitors and incidents.

### HTTP Monitoring
- Create, update, pause, resume, and delete monitors.
- Configure check intervals and request timeouts.
- Automatically schedule recurring health checks.
- Store individual check results.
- Track consecutive failures.
- Retrieve paginated check history.
- View monitor statistics.

### Incident Management
- Automatically detect repeated failures.
- Create incidents when failure thresholds are reached.
- Prevent duplicate active incidents for the same monitor.
- Automatically resolve incidents when a monitor recovers.
- Retrieve incidents within an organization's scope.

### Background Processing
- Scheduled monitoring jobs using BullMQ.
- Redis-backed job queues.
- Automatic retries with exponential backoff.
- Distributed locking to prevent overlapping checks.
- Automatic removal of scheduled jobs when a monitor is paused or deleted.

### Notifications
- Email notifications when monitoring incidents occur.
- Email delivery through the Maileroo API.

### Security and Reliability
- JWT authentication.
- Argon2 password hashing.
- Role-based authorization.
- Organization-level access control.
- Redis-backed rate limiting.
- Distributed monitor locks.

---

## How It Works

The monitoring process is automated and runs in the background.

1. A user creates an HTTP monitor and configures its check interval and timeout.
2. Pulsewatch registers a recurring job in BullMQ.
3. BullMQ schedules the job through Redis.
4. The worker receives the job and performs an HTTP request to the target endpoint.
5. The result is stored in PostgreSQL.
6. If the check fails repeatedly, Pulsewatch creates an incident and sends a notification.
7. If failures continue to the configured threshold, the monitor is automatically paused.
8. When a later successful check confirms recovery, the active incident is resolved.

This approach keeps monitoring tasks separate from incoming HTTP requests, allowing the API to handle user operations while background jobs perform the actual checks.

---

## Architecture

```mermaid
flowchart TD
    Client["Client / API Consumer"]

    subgraph Application["Pulsewatch - NestJS Application"]
        API["REST API"]
        Auth["Authentication & Authorization"]
        MonitorService["Monitor Services"]
        IncidentService["Incident Services"]
        Worker["BullMQ Worker"]
        Checker["HTTP Monitor Checker"]
        Notification["Notification Service"]
    end

    Redis[("Redis")]
    Queue["BullMQ Queue & Scheduler"]
    Lock["Distributed Lock"]
    DB[("PostgreSQL")]
    Maileroo["Maileroo API"]
    Target["External HTTP Endpoints"]

    Client --> API
    API --> Auth
    Auth --> DB
    API --> MonitorService
    API --> IncidentService

    MonitorService --> DB
    MonitorService --> Queue
    Queue <--> Redis
    Redis <--> Worker
    Worker --> Lock
    Lock <--> Redis
    Worker --> Checker
    Checker --> Target
    Checker --> DB
    Checker --> IncidentService
    IncidentService --> DB
    IncidentService --> Notification
    Notification --> Maileroo
```

**Main components:**

- **NestJS:** Handles REST endpoints, authentication, business logic, and application modules.
- **BullMQ:** Manages recurring monitoring jobs and background processing.
- **Redis:** Provides queue storage, distributed locks, and rate-limiting storage.
- **PostgreSQL:** Stores users, organizations, monitors, check results, and incidents.
- **Prisma:** Provides type-safe database access.
- **Maileroo:** Handles email delivery through its HTTP API.

The API and BullMQ worker are currently deployed together in the same application service.

---

## Tech Stack

| Technology | Purpose |
|---|---|
| TypeScript | Main programming language |
| NestJS | Backend framework |
| Bun | Runtime and package management |
| PostgreSQL | Relational database |
| Prisma ORM | Database access and migrations |
| Redis | Queue storage, locking, and rate limiting |
| BullMQ | Background jobs and recurring scheduling |
| ioredis | Redis communication |
| Passport.js | Authentication strategy integration |
| JWT | Stateless authentication |
| Argon2 | Password hashing |
| Maileroo | Email notifications |
| Bun Test | Unit, integration, and E2E testing |

### Infrastructure and Hosting

| Service | Purpose |
|---|---|
| Render | Application hosting |
| Neon | Managed PostgreSQL |
| Upstash | Managed Redis |

---

## Monitoring and Incident Management

Pulsewatch tracks the result of every monitoring attempt.

A check can produce one of the following statuses:

- `SUCCESS` — The HTTP endpoint responded successfully.
- `FAILURE` — The endpoint returned an unsuccessful result or the request failed.
- `TIMEOUT` — The request exceeded its configured timeout.

### Failure Detection

Pulsewatch uses consecutive failures to detect incidents.

The current thresholds are:

| Condition | Action |
|---|---|
| 3 consecutive failures | Open an incident |
| 6 consecutive failures | Automatically pause the monitor |
| Successful recovery check | Resolve the active incident |

These thresholds help avoid creating incidents after a single temporary failure while also preventing a continuously failing monitor from running indefinitely.

### Preventing Overlapping Checks

A distributed lock is acquired before a monitor check begins.

This prevents multiple workers from processing the same monitor simultaneously. The lock uses a unique token and a Redis Lua script to ensure that only the process holding the correct token can release it.

This is particularly important when background jobs are retried or multiple worker processes are running.

---

## API Overview

All endpoints are exposed through a REST API. Protected endpoints require a JWT access token.

Send the token using:

```http
Authorization: Bearer <access_token>
```

### Authentication

| Method | Endpoint | Description |
|---|---|---|
| POST | `/auth/register` | Register a new user |
| POST | `/auth/login` | Authenticate a user |

### Organizations

| Method | Endpoint | Description |
|---|---|---|
| POST | `/organization` | Create an organization |
| GET | `/organization` | Get the user's organizations |
| GET | `/organization/:id` | Get an organization |
| POST | `/organization/:id/members` | Add an organization member |
| DELETE | `/organization/:id/members/:memberId` | Remove a member |

### Monitors

| Method | Endpoint | Description |
|---|---|---|
| POST | `/organizations/:organizationId/monitors` | Create a monitor |
| GET | `/organizations/:organizationId/monitors` | List monitors |
| GET | `/organizations/:organizationId/monitors/:monitorId` | Get monitor details |
| PATCH | `/organizations/:organizationId/monitors/:monitorId` | Update a monitor |
| DELETE | `/organizations/:organizationId/monitors/:monitorId` | Delete a monitor |
| POST | `/organizations/:organizationId/monitors/:monitorId/pause` | Pause a monitor |
| POST | `/organizations/:organizationId/monitors/:monitorId/resume` | Resume a monitor |
| GET | `/organizations/:organizationId/monitors/:monitorId/checks` | Get paginated check history |
| GET | `/organizations/:organizationId/monitors/:monitorId/stats` | Get monitor statistics |

### Incidents

| Method | Endpoint | Description |
|---|---|---|
| POST | `/incident/:organizationId` | Create an incident |
| GET | `/incident/:organizationId` | List organization incidents |
| GET | `/incident/:organizationId/:incidentId` | Get incident details |

All organization-related resources are scoped to the user's organization membership and permissions.

---

## Getting Started

### Prerequisites

Make sure you have the following installed:

- [Bun](https://bun.sh/)
- [PostgreSQL](https://www.postgresql.org/)
- [Redis](https://redis.io/)
- [Git](https://git-scm.com/)

### 1. Clone the Repository

```bash
git clone https://github.com/MMDdx/pulsewatch.git

cd pulsewatch
```

### 2. Install Dependencies

```bash
bun install
```

### 3. Configure Environment Variables

Create a `.env` file in the project root and configure the required variables.

See the [Environment Variables](#environment-variables) section below.

### 4. Generate the Prisma Client

```bash
bunx prisma generate --config prisma7.config.ts
```

### 5. Run Database Migrations

```bash
bunx prisma migrate dev --config prisma7.config.ts
```

### 6. Start the Application

```bash
bun run start:dev
```

The API should now be available at:

```text
http://localhost:3000
```

---

## Environment Variables

Example configuration:

```env
# Application
PORT=3000
NODE_ENV=development

# Database
DATABASE_URL="postgresql://USER:PASSWORD@localhost:5432/api_monitoring"
DIRECT_URL="postgresql://USER:PASSWORD@localhost:5432/api_monitoring"

# Authentication
JWT_SECRET="your_secret_key"
EXPIRES_IN="30m"

# Redis
REDIS_URL="redis://localhost:6379"

# Rate Limiting
THROTTLER_KEY_PREFIX="api-monitoring:dev:throttler"

# Maileroo
MAILEROO_API_KEY="your_maileroo_api_key"
MAIL_FROM_EMAIL="your_verified_sender@example.com"
MAIL_FROM_NAME="Pulsewatch"
```

**Notes:**

- `DATABASE_URL` is used for the application's database connection.
- `DIRECT_URL` is used for direct database connections where required by the Prisma configuration.
- `REDIS_URL` points to your Redis instance. Use the appropriate connection URL and TLS configuration for hosted Redis providers.
- `JWT_SECRET` must be a strong, private secret.
- The Maileroo sender address must be verified with your email provider.

Never commit your real `.env` file or expose your credentials.

---

## Testing

Pulsewatch includes multiple levels of testing to verify application behavior.

### Unit Tests

```bash
bun test
```

### Integration Tests

```bash
bun run test:integration
```

Integration tests cover interactions between components such as the monitor checker, Redis locks, BullMQ jobs, and incident management.

### End-to-End Tests

```bash
bun run test:e2e
```

E2E tests verify application behavior through HTTP requests, including authentication, organization permissions, monitor operations, and incident access.

### Build

```bash
bun run build
```

---

## Deployment

The application is deployed using:

- **Render** for hosting the NestJS application.
- **Neon** for PostgreSQL.
- **Upstash** for Redis.

The production application uses environment variables for its database, Redis, authentication, and email configuration.

The API and background worker currently run within the same deployed service. For continuous monitoring workloads, an always-on deployment is recommended, since some free hosting plans can suspend services after periods of inactivity.

**Live API:** https://pulsewatch-wviv.onrender.com

---

## Project Structure

The application follows NestJS's modular architecture.

```text
src/
├── auth/                 # Registration, login, JWT authentication
├── common/               # Shared services, guards, decorators, utilities
├── incident/             # Incident creation, retrieval, and resolution
├── monitor/              # Monitor management and HTTP checking
├── notifications/        # Email notification service
├── organization/         # Organizations and membership management
├── prisma/               # Prisma service and database integration
├── generated/
│   └── prisma/           # Generated Prisma client
├── app.module.ts
└── main.ts

prisma/
├── migrations/           # Database migrations
└── schema.prisma         # Database schema

test/
├── e2e/                  # End-to-end tests
└── integration/          # Integration tests

prisma7.config.ts         # Prisma configuration
```

---

## Future Improvements

Some ideas for extending Pulsewatch:

- Support additional monitor types, such as TCP and DNS checks.
- Add a public status page for organizations.
- Introduce response-time charts and historical performance analytics.
- Add configurable incident thresholds.
- Support Slack and Discord notifications.
- Add webhook integrations.
- Introduce separate API and worker deployments for better scalability.
- Add more advanced monitoring metrics and alerting rules.

---

## License

No license has been added to this repository yet.
