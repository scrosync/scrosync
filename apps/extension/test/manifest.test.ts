import { expect, it } from 'vitest';
// @ts-expect-error plain build script without types
import { manifest } from '../build.mjs';

it('store builds trust only the real app and ask for no host at install', () => {
  const chrome = manifest('chrome', { origins: ['https://app.example.com'], store: true });
  expect(chrome.externally_connectable.matches).toEqual(['https://app.example.com/*']);
  expect(chrome).not.toHaveProperty('host_permissions');
  expect(chrome.permissions).toEqual(['scripting', 'storage']);
  expect(chrome.description.length).toBeLessThanOrEqual(132);
  expect(manifest('firefox', { origins: ['https://app.example.com'], store: true }).content_scripts[0].matches).toEqual(['https://app.example.com/*']);
  expect(manifest('chrome', { origins: ['https://app.example.com'] }).externally_connectable.matches).toContain('http://localhost/*');
});

it('asks only for services that were checked against the real site', () => {
  const hosts = manifest().optional_host_permissions.join(' ');
  expect(hosts).toContain('netflix.com');
  expect(hosts).not.toMatch(/sonyliv|zee5|disneyplus|hbomax|max\.com/);
});
