# Static RN Web build behind Caddy. Build the web bundle first: bun run --filter @scrosync/app build
FROM caddy:2.10-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY dist /srv
