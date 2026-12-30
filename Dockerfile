
# ---------- Base ----------
FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS base

WORKDIR /app

# Pin Bun to the version used by the project.
RUN npm install --global bun@1.4.5


# ---------- Build ----------
FROM base AS build

# Install all dependencies, including development dependencies.
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile

# Copy the application source.
COPY . .

# Prisma 7 reads DIRECT_URL from prisma7.config.ts.
# This dummy URL is only used during client generation.
# Prisma does not connect to the database during generate.
ARG DIRECT_URL="postgresql://docker:docker@localhost:5432/pulsewatch?schema=public"

RUN DIRECT_URL="${DIRECT_URL}" bunx prisma generate --config prisma7.config.ts

# Compile NestJS.
RUN bun run build


# ---------- Production dependencies ----------
FROM base AS production-deps

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production


# ---------- Runtime ----------
FROM public.ecr.aws/docker/library/node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# Only production dependencies.
COPY --from=production-deps --chown=node:node /app/node_modules ./node_modules

# Compiled NestJS application, including generated Prisma code.
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/package.json ./package.json

EXPOSE 3000

# Check whether the HTTP application is responding.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

# Run as a non-root user.
USER node

CMD ["node", "dist/main.js"]
