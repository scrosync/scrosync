import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal';
import { TextLink } from '@/components/ui';
import { CONTACT_EMAIL, EMAIL_PROVIDER, LEGAL_NAME } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Privacy policy',
  description: 'What ScroSync Hosted stores, who else receives data, and how to export or delete it.',
  alternates: { canonical: '/privacy' },
};

export default function Privacy() {
  return (
    <LegalPage title="Privacy policy" updated="23 December 2026">
      <p>
        This policy covers this website and ScroSync Hosted, run by {LEGAL_NAME}. If you host ScroSync yourself, your
        data stays on your server and this policy does not apply to it.
      </p>

      <h2>What we store</h2>
      <ul>
        <li>
          <strong>Your account:</strong> your email address, encrypted, with a keyed hash that lets us find it when you
          sign in. Your password only as an Argon2 hash. If you ask for a password reset, a hash of the link, deleted once
          it is used or within two hours.
        </li>
        <li>
          <strong>Your library, in Hybrid mode:</strong> the titles and episodes you watched, when, how far, on which
          service, plus your ratings, lists and watchlist. Notes are encrypted on your device before we receive them.
        </li>
        <li>
          <strong>Your library, in Strict E2EE mode:</strong> the same data, encrypted on your device. We cannot read it.
          We still see that rows exist and when they changed.
        </li>
        <li>
          <strong>Your connections:</strong> the addresses and access tokens for the media servers and trackers you link,
          encrypted with a key for your account.
        </li>
        <li>
          <strong>Title details:</strong> names, artwork links and episode lists for what is in your library. We delete
          them when they are not refreshed for about six months.
        </li>
        <li>
          <strong>Your plan:</strong> which plan you have, its status, and the customer and subscription numbers from the
          payment company. We never receive your card number.
        </li>
      </ul>

      <h2>What stays on your device</h2>
      <p>
        Your sign-ins to Netflix, Prime Video and the other streaming services. The app or browser extension reads your
        history on your device and sends us only the plays. We never receive your streaming passwords or cookies. Your
        encryption passphrase also never leaves your device.
      </p>

      <h2>Who else receives data</h2>
      <ul>
        <li>
          <strong>Title databases:</strong> your device asks Wikidata, Wikipedia and TVmaze about the titles in your
          library, and TMDB if you add your own token. They see your IP address and the title requested.
        </li>
        <li>
          <strong>Services you link:</strong> Plex, Jellyfin, Emby, Trakt, SIMKL, AniList and Stremio receive the plays
          you chose to sync with them.
        </li>
        <li>
          <strong>Payments:</strong> Dodo Payments receives your email address when you pay on the web. Apple or Google
          handles purchases on a phone, and IAPKit confirms them for us.
        </li>
        <li>
          <strong>Email:</strong> {EMAIL_PROVIDER} receives your email address when you ask for a password reset, to send
          you the link.
        </li>
        <li>
          <strong>Hosting:</strong> the company that runs our servers stores this data for us.
        </li>
      </ul>
      <p>We do not sell data, show ads or use analytics.</p>

      <h2>Logs and cookies</h2>
      <p>
        The ScroSync server does not write request logs. It keeps IP addresses in memory for about a minute to slow down
        password guessing. The web app uses one cookie, to keep you signed in. This website sets no cookies.
      </p>

      <h2>How long we keep it</h2>
      <p>
        Until you delete it. Your library stays if a trial or plan ends, so you can return. Delete your account in
        Settings and everything above is erased from our live database at once. Payment companies keep their own records as tax
        law requires.
      </p>

      <h2>Your choices</h2>
      <p>
        You can export your library, correct it, change the privacy mode or delete your account in the app at any time.
        For anything else, or to use your rights under laws such as the GDPR or India’s DPDP Act, write to{' '}
        <TextLink href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</TextLink>.
      </p>

      <h2>Children</h2>
      <p>ScroSync Hosted is not for anyone under 18 without a parent’s permission.</p>

      <h2>Changes</h2>
      <p>We post changes here and change the date at the top. If a change affects how we use your data, we email you first.</p>
    </LegalPage>
  );
}
