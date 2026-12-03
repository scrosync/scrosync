# Static RN Web build behind Caddy. Build the web bundle first: pnpm --filter @stream-sync/app build
FROM caddy:2.10-alpine
COPY Caddyfile /etc/caddy/Caddyfile
COPY dist /srv
