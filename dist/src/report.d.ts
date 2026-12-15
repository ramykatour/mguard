import { Report } from './check';
export interface RenderOptions {
    color: boolean;
    cwd: string;
}
export declare function renderText(report: Report, options: RenderOptions): string;
export declare function renderJson(report: Report): string;
