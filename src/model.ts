export interface Version { text: string; capturedAt: number }
export interface Draft {
	id: string;
	board: string;
	lane: string;
	text: string;
	updatedAt: number;
	versions: Version[];
}
export interface BoardLimit { drafts: number; days: number; versions: number }
export interface DraftSettings { drafts: Draft[]; limits: Record<string, BoardLimit> }
export interface Capture { id: string; board: string; lane: string; text: string; at: number }
export const DEFAULT_LIMIT: BoardLimit = { drafts: 100, days: 30, versions: 10 };
export const DAY_MS = 86400000;

const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function normalizeBoardPath(board: string): string {
	return board.replace(/^\uFEFF/, '').replace(/\\/g, '/').trim();
}
export function normalizeText(text: string): string {
	return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}
function object(value: unknown): Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function bounded(value: unknown, fallback: number, max: number): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.min(max, Math.round(value))) : fallback;
}
export function normalizeLimit(value: unknown): BoardLimit {
	const v = object(value);
	return { drafts: bounded(v.drafts, 100, 500), days: bounded(v.days, 30, 3650), versions: bounded(v.versions, 10, 50) };
}
export function normalizeSettings(value: unknown): DraftSettings {
	const v = object(value);
	const seen = new Set<string>();
	const drafts: Draft[] = [];
	for (const raw of Array.isArray(v.drafts) ? v.drafts : []) {
		const d = object(raw);
		const board = typeof d.board === 'string' ? normalizeBoardPath(d.board) : '';
		const text = typeof d.text === 'string' ? normalizeText(d.text) : '';
		if (typeof d.id !== 'string' || !d.id || seen.has(d.id) || !board || !text.trim()) continue;
		seen.add(d.id);
		const versions: Version[] = [];
		for (const entry of Array.isArray(d.versions) ? d.versions : []) {
			const h = object(entry);
			const versionText = typeof h.text === 'string' ? normalizeText(h.text) : '';
			if (versionText.trim() && typeof h.capturedAt === 'number' && Number.isFinite(h.capturedAt)) versions.push({ text: versionText, capturedAt: h.capturedAt });
		}
		const lane = typeof d.lane === 'string' && d.lane.trim() ? d.lane.trim() : 'Unknown lane';
		drafts.push({ id: d.id, board, lane, text, updatedAt: typeof d.updatedAt === 'number' && Number.isFinite(d.updatedAt) ? d.updatedAt : 0, versions: versions.slice(0, 50) });
	}
	const limits: Record<string, BoardLimit> = {};
	for (const [rawPath, limit] of Object.entries(object(v.limits))) {
		const path = normalizeBoardPath(rawPath);
		if (!path || UNSAFE_KEYS.has(path)) continue;
		limits[path] = normalizeLimit(limit);
	}
	return { drafts, limits };
}
export function boardLimit(settings: DraftSettings, path: string): BoardLimit {
	const normalized = normalizeBoardPath(path);
	return Object.prototype.hasOwnProperty.call(settings.limits, normalized) ? settings.limits[normalized]! : DEFAULT_LIMIT;
}
export function retain(settings: DraftSettings, now: number, pro: boolean): DraftSettings {
	if (!pro) return settings;
	const safeNow = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
	const counts = new Map<string, number>();
	const drafts = [...settings.drafts].sort((a, b) => b.updatedAt - a.updatedAt).filter((d) => {
		const limit = boardLimit(settings, d.board);
		const count = counts.get(d.board) ?? 0;
		if (d.updatedAt < safeNow - limit.days * DAY_MS || count >= limit.drafts) return false;
		counts.set(d.board, count + 1);
		return true;
	}).map((d) => ({ ...d, versions: d.versions.filter((h) => h.capturedAt >= safeNow - boardLimit(settings, d.board).days * DAY_MS).slice(0, boardLimit(settings, d.board).versions) }));
	return { ...settings, drafts };
}
export const BURST_MS = 5000;
/** Adds the previous text as a version. One typing burst at the end of the text keeps its longest text as one version, not one version for each keystroke. */
function snapshot(old: Draft): Version[] {
	const previous: Version = { text: old.text, capturedAt: old.updatedAt };
	const newest = old.versions[0];
	if (newest && old.updatedAt >= newest.capturedAt && old.updatedAt - newest.capturedAt < BURST_MS) {
		if (newest.text.startsWith(old.text)) return old.versions;
		if (old.text.startsWith(newest.text)) return [previous, ...old.versions.slice(1)];
	}
	return [previous, ...old.versions];
}
export function captureDraft(settings: DraftSettings, input: Capture, pro: boolean): DraftSettings {
	const board = typeof input.board === 'string' ? normalizeBoardPath(input.board) : '';
	const text = typeof input.text === 'string' ? normalizeText(input.text) : '';
	if (!text.trim() || !input.id || !board) return settings;
	const at = typeof input.at === 'number' && Number.isFinite(input.at) ? input.at : Date.now();
	const lane = typeof input.lane === 'string' && input.lane.trim() ? input.lane.trim() : 'Unknown lane';
	const old = settings.drafts.find((d) => d.id === input.id);
	if (old && (old.board !== board || old.text === text)) return settings;
	const versions = old ? (pro ? snapshot(old).slice(0, boardLimit(settings, board).versions) : old.versions) : [];
	const draft: Draft = { id: input.id, board, lane: old?.lane ?? lane, text, updatedAt: at, versions };
	return retain({ ...settings, drafts: [draft, ...settings.drafts.filter((d) => d.id !== input.id)] }, at, pro);
}
export function dismissDraft(settings: DraftSettings, id: string): DraftSettings {
	return { ...settings, drafts: settings.drafts.filter((d) => d.id !== id) };
}
export function findDrafts(settings: DraftSettings, query: string, pro: boolean): Draft[] {
	const needle = pro && typeof query === 'string' ? query.trim().toLocaleLowerCase() : '';
	return settings.drafts.filter((d) => !needle || `${d.board}\n${d.lane}\n${d.text}`.toLocaleLowerCase().includes(needle)).sort((a, b) => b.updatedAt - a.updatedAt);
}
