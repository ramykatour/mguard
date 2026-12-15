"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = require("node:fs");
const node_path_1 = __importDefault(require("node:path"));
const node_test_1 = __importDefault(require("node:test"));
const version_1 = require("../src/version");
const version_info_1 = require("../src/version-info");
(0, node_test_1.default)('package.json version matches the reported version', () => {
    const pkg = JSON.parse((0, node_fs_1.readFileSync)(node_path_1.default.join(__dirname, '..', '..', 'package.json'), 'utf8'));
    strict_1.default.equal(pkg.version, version_info_1.VERSION);
});
(0, node_test_1.default)('INSTANT arrives in 8.0.12', () => {
    strict_1.default.equal((0, version_1.parseVersion)('8.0.11').instant, false);
    strict_1.default.equal((0, version_1.parseVersion)('8.0.12').instant, true);
    strict_1.default.equal((0, version_1.parseVersion)('8.0.40').instant, true);
    strict_1.default.equal((0, version_1.parseVersion)('5.7.44').instant, false);
    strict_1.default.equal((0, version_1.parseVersion)('5.6.51').instant, false);
});
(0, node_test_1.default)('version gates for the later INSTANT features', () => {
    strict_1.default.equal((0, version_1.parseVersion)('8.0.27').instantAddAnywhere, false);
    strict_1.default.equal((0, version_1.parseVersion)('8.0.29').instantAddAnywhere, true);
    strict_1.default.equal((0, version_1.parseVersion)('8.0.28').instantDropColumn, false);
    strict_1.default.equal((0, version_1.parseVersion)('8.0.29').instantDropColumn, true);
    strict_1.default.equal((0, version_1.parseVersion)('8.0.27').instantRenameColumn, false);
    strict_1.default.equal((0, version_1.parseVersion)('8.0.28').instantRenameColumn, true);
    strict_1.default.equal((0, version_1.parseVersion)('5.7.44').instantRenameTable, false);
    strict_1.default.equal((0, version_1.parseVersion)('8.0.1').instantRenameTable, true);
});
(0, node_test_1.default)('MariaDB is detected from its version string', () => {
    const caps = (0, version_1.parseVersion)('10.11.6-MariaDB-0+deb12u1');
    strict_1.default.equal(caps.flavor, 'mariadb');
    strict_1.default.equal(caps.instant, true);
    strict_1.default.match((0, version_1.versionLabel)(caps), /MariaDB/);
    const prefixed = (0, version_1.parseVersion)('5.5.5-10.6.12-MariaDB');
    strict_1.default.equal(prefixed.version.minor, 6);
});
(0, node_test_1.default)('Percona keeps the MySQL rules', () => {
    const caps = (0, version_1.parseVersion)('8.0.35-27', 'Percona Server');
    strict_1.default.equal(caps.flavor, 'percona');
    strict_1.default.equal(caps.instant, true);
});
