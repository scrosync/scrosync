# Builds the Expo web app, then serves it behind Caddy. The build context is the repository root.
FROM oven/bun:1.5.0-alpine AS build
WORKDIR /src
COPY . .
# Baked into the page. All optional: by default the app talks to the address it is served from.
ARG EXPO_PUBLIC_SERVER_URL EXPO_PUBLIC_EXTENSION_ID EXPO_PUBLIC_EXTENSION_URL
RUN bun install --frozen-lockfile --filter @scrosync/app --filter @scrosync/adapters \
    && bun run --filter @scrosync/adapters build \
    && bun run --filter @scrosync/app build

FROM caddy:2.10-alpine
COPY apps/app/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /src/apps/app/dist /srv
