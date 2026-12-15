"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.parseVersion = parseVersion;
exports.versionLabel = versionLabel;
function cmp(a, b) {
    if (a.major !== b.major)
        return a.major - b.major;
    if (a.minor !== b.minor)
        return a.minor - b.minor;
    return a.patch - b.patch;
}
function atLeast(v, major, minor, patch) {
    return cmp(v, { major, minor, patch }) >= 0;
}
/**
 * Turn SELECT VERSION() output into the capability flags the classifier uses.
 * The version gates come from the MySQL 8.0 manual, "Online DDL Operations":
 * INSTANT appeared in 8.0.12, INSTANT DROP COLUMN and INSTANT ADD COLUMN in any
 * position in 8.0.29, INSTANT RENAME COLUMN in 8.0.28.
 */
function parseVersion(raw, comment = '') {
    const flavor = /mariadb/i.test(raw) || /mariadb/i.test(comment)
        ? 'mariadb'
        : /percona/i.test(raw) || /percona/i.test(comment)
            ? 'percona'
            : 'mysql';
    // MariaDB can report "5.5.5-10.6.12-MariaDB"; take the real version.
    const cleaned = raw.replace(/^5\.5\.5-/, '');
    const m = cleaned.match(/(\d+)\.(\d+)\.(\d+)/);
    const version = m
        ? { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) }
        : { major: 0, minor: 0, patch: 0 };
    if (flavor === 'mariadb') {
        return {
            version,
            raw,
            flavor,
            instant: atLeast(version, 10, 3, 0),
            instantAddAnywhere: false,
            instantDropColumn: atLeast(version, 10, 3, 0),
            instantRenameColumn: false,
            instantRenameTable: true,
            instantMaxRowVersions: Number.MAX_SAFE_INTEGER,
        };
    }
    return {
        version,
        raw,
        flavor,
        instant: atLeast(version, 8, 0, 12),
        instantAddAnywhere: atLeast(version, 8, 0, 29),
        instantDropColumn: atLeast(version, 8, 0, 29),
        instantRenameColumn: atLeast(version, 8, 0, 28),
        instantRenameTable: atLeast(version, 8, 0, 0),
        instantMaxRowVersions: atLeast(version, 9, 0, 0) ? 255 : 64,
    };
}
function versionLabel(caps) {
    const { major, minor, patch } = caps.version;
    const base = `${major}.${minor}.${patch}`;
    return caps.flavor === 'mariadb' ? `${base} (MariaDB)` : caps.flavor === 'percona' ? `${base} (Percona)` : base;
}
