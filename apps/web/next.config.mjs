const REQUIRED = ['NEXT_PUBLIC_SITE_URL', 'NEXT_PUBLIC_APP_URL', 'NEXT_PUBLIC_DOCS_URL', 'NEXT_PUBLIC_LEGAL_NAME', 'NEXT_PUBLIC_CONTACT_EMAIL'];

/** @type {import('next').NextConfig} */
const config = {
  reactStrictMode: true,
};

/** Without these the trial and docs buttons lead nowhere and the legal pages name nobody, so the build stops instead. */
export default function nextConfig() {
  const missing = REQUIRED.filter((name) => !process.env[name]);
  // Not the build phase: `next typegen` runs in that phase too, and needs none of these.
  if (process.argv.includes('build') && missing.length) {
    throw new Error(`Set ${missing.join(', ')} before building the site. See apps/web/.env.example.`);
  }
  return config;
}
