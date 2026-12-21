import { deriveMaster, fromBase64, keysFromMaster, newSalt, toBase64, type Account } from '@scrosync/core';
import { syncMetadataKeys } from '@/storage/metadataKeys';
import { syncSecrets } from '@/storage/secretsSync';
import type { useServices } from '@/storage/ServicesProvider';

type S = ReturnType<typeof useServices>;

/** First device picks the salt (set-once on the server); later devices derive from it and must match existing ciphertext. */
export async function setPassphrase(s: S, pass: string): Promise<Account> {
  if (pass.length < 8) throw new Error('Use at least 8 characters.');
  let acct = await s.engine.account();
  if (!acct.e2eeSalt) {
    await s.api.request('PUT', '/api/v1/account/privacy', { privacyMode: acct.privacyMode, e2eeSalt: toBase64(newSalt()) });
    acct = await s.engine.account(); // another device may have won the race; use the stored salt
  }
  const master = await deriveMaster(pass, fromBase64(acct.e2eeSalt!));
  if ((await s.engine.checkKeys(keysFromMaster(master))) === false) throw new Error('Wrong passphrase: it does not decrypt your existing data.');
  await s.setMasterKey(master);
  await s.sync();
  await syncMetadataKeys(s).catch(() => undefined);
  await syncSecrets(s).catch(() => undefined);
  return acct;
}

/** Switches the server's privacy mode: pull first (the switch wipes the server copy), PUT, then push this device back. */
export async function setPrivacyMode(s: S, mode: 'HYBRID' | 'E2EE', e2eeSalt: string | null | undefined): Promise<void> {
  // Pull everything first: the switch wipes the server copy, and this device re-uploads what it holds.
  await s.engine.sync();
  await s.api.request('PUT', '/api/v1/account/privacy', { privacyMode: mode, e2eeSalt });
  await s.engine.sync();
}
