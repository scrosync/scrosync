# Security policy

## Report a vulnerability

Report it privately on GitHub: open the repository's **Security** tab and choose **Report a vulnerability**
(<https://github.com/scrosync/scrosync/security/advisories/new>). Do not open a public issue or pull request for it.

Please include:

- the part affected: server, app (iOS, Android or web), browser extension, Kodi or mpv extra, or the compose files;
- the version or commit;
- steps to reproduce, and what an attacker gains.

What happens next:

- You get an answer within 7 days.
- You get a status update at least every 14 days until the report is closed.
- Once a fix ships, the advisory is published. You are credited by name unless you ask not to be.

## Supported versions

Only the latest release and the `main` branch get security fixes. If you run your own server, update to the latest tag.

## Scope

In scope: the code in this repository, and ScroSync Hosted, the paid service that runs it.

Out of scope:

- streaming services, media servers, trackers and other third-party services ScroSync connects to;
- denial of service, volume or load testing;
- social engineering of people or providers;
- attacks that need a rooted or jailbroken device, physical access or a malicious browser extension;
- missing headers or settings without a way to exploit them.

## Rules for testing

- Test on a server you run yourself. On ScroSync Hosted, use only your own account and do not run automated scanners.
- Never read, change or delete other people's data. If you reach any, stop and report what you found.
- Never test with streaming-service accounts that are not yours.

If you follow these rules in good faith, we will not take legal action against you for your research, and we will
work with you to understand and fix the problem.
