import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal';
import { TextLink } from '@/components/ui';
import { CONTACT_EMAIL, LEGAL_NAME } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Terms',
  description: 'The terms for using ScroSync Hosted.',
  alternates: { canonical: '/terms' },
};

export default function Terms() {
  return (
    <LegalPage title="Terms" updated="22 December 2026">
      <p>
        These terms cover ScroSync Hosted, run by {LEGAL_NAME}. By creating an account you agree to them. If you host
        ScroSync yourself, the software licence, the GNU AGPL v3, applies instead.
      </p>

      <h2>Your account</h2>
      <p>
        One account is for one person. Keep your password safe. In Strict E2EE mode, keep your passphrase safe too: without
        it nobody can recover your data, and that includes us.
      </p>

      <h2>Streaming services</h2>
      <p>
        ScroSync reads your own watch history from accounts you sign in to. Connect only accounts that are yours. You are
        responsible for following the terms of each service you connect. ScroSync does not play, copy or download any
        video, and it is not affiliated with these services.
      </p>
      <p>
        These services can change their pages without notice. A connection may pause or stop working, and we may remove it.
      </p>

      <h2>Trial and payment</h2>
      <ul>
        <li>The trial lasts 7 days from the day you create your account. It needs no card and does not renew.</li>
        <li>Monthly and yearly plans renew until you cancel. When you cancel, access continues to the end of the period you paid for.</li>
        <li>Deleting your account ends a web plan at once, without a refund for the days left. Plans bought on a phone must also be cancelled with Apple or Google.</li>
        <li>Lifetime is one payment. It lasts for as long as we run ScroSync Hosted.</li>
        <li>Web payments are not refunded, unless the law where you live gives you that right. Apple and Google decide refunds for purchases made on a phone.</li>
        <li>If we change a price, we tell you before your next renewal.</li>
      </ul>

      <h2>Fair use</h2>
      <p>
        Use ScroSync for your own watch history. Do not resell access, attack the service, or send it automated traffic
        that slows it down for others. We may suspend an account that does this.
      </p>

      <h2>What we promise</h2>
      <p>
        We work to keep ScroSync running and your data safe, but we provide it as it is, without a guarantee that it is
        always available or free of errors. Export your library from time to time. To the extent the law allows, our total
        liability is limited to what you paid us in the last 12 months.
      </p>

      <h2>If we close ScroSync Hosted</h2>
      <p>We will tell you by email at least 60 days before, so you can export your library or move to your own server.</p>

      <h2>Contact</h2>
      <p>
        Questions: <TextLink href={`mailto:${CONTACT_EMAIL}`}>{CONTACT_EMAIL}</TextLink>
      </p>
    </LegalPage>
  );
}
