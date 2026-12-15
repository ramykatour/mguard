import { Caps } from './types';
/**
 * Turn SELECT VERSION() output into the capability flags the classifier uses.
 * The version gates come from the MySQL 8.0 manual, "Online DDL Operations":
 * INSTANT appeared in 8.0.12, INSTANT DROP COLUMN and INSTANT ADD COLUMN in any
 * position in 8.0.29, INSTANT RENAME COLUMN in 8.0.28.
 */
export declare function parseVersion(raw: string, comment?: string): Caps;
export declare function versionLabel(caps: Caps): string;
