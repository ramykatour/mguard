import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { parseVersion, versionLabel } from '../src/version';
import { VERSION } from '../src/version-info';

test('package.json version matches the reported version', () => {
  const pkg = JSON.parse(readFileSync(path.join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string };
  assert.equal(pkg.version, VERSION);
});

test('INSTANT arrives in 8.0.12', () => {
  assert.equal(parseVersion('8.0.11').instant, false);
  assert.equal(parseVersion('8.0.12').instant, true);
  assert.equal(parseVersion('8.0.40').instant, true);
  assert.equal(parseVersion('5.7.44').instant, false);
  assert.equal(parseVersion('5.6.51').instant, false);
});

test('version gates for the later INSTANT features', () => {
  assert.equal(parseVersion('8.0.27').instantAddAnywhere, false);
  assert.equal(parseVersion('8.0.29').instantAddAnywhere, true);
  assert.equal(parseVersion('8.0.28').instantDropColumn, false);
  assert.equal(parseVersion('8.0.29').instantDropColumn, true);
  assert.equal(parseVersion('8.0.27').instantRenameColumn, false);
  assert.equal(parseVersion('8.0.28').instantRenameColumn, true);
  assert.equal(parseVersion('5.7.44').instantRenameTable, false);
  assert.equal(parseVersion('8.0.1').instantRenameTable, true);
});

test('MariaDB is detected from its version string', () => {
  const caps = parseVersion('10.11.6-MariaDB-0+deb12u1');
  assert.equal(caps.flavor, 'mariadb');
  assert.equal(caps.instant, true);
  assert.match(versionLabel(caps), /MariaDB/);

  const prefixed = parseVersion('5.5.5-10.6.12-MariaDB');
  assert.equal(prefixed.version.minor, 6);
});

test('Percona keeps the MySQL rules', () => {
  const caps = parseVersion('8.0.35-27', 'Percona Server');
  assert.equal(caps.flavor, 'percona');
  assert.equal(caps.instant, true);
});
