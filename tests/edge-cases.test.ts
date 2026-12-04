import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from 'obsidian-test-mocks/obsidian';
import KanbanDraftVaultPlugin from '../src/main';
import { captureContext } from '../src/capture';
import { boardLimit, captureDraft, findDrafts, normalizeSettings, retain, type DraftSettings } from '../src/model';
import { bindPro, resetPro } from '../src/pro';
import manifest from '../manifest.json';

afterEach(() => {
	resetPro();
	document.body.empty();
});

function makePlugin() {
	const app = App.createConfigured__({});
	return new KanbanDraftVaultPlugin(app as never, manifest as never);
}

describe('defensive edge cases', () => {
	it('normalizes CRLF line endings and UTF-8 BOM without creating duplicate versions', () => {
		let state: DraftSettings = { drafts: [], limits: {} };
		state = captureDraft(state, { id: 'd1', board: '\uFEFFProjects\\Board A.md', lane: 'Todo', text: '\uFEFFLine 1\r\nLine 2\rLine 3', at: 1000 }, true);
		expect(state.drafts[0]).toMatchObject({
			board: 'Projects/Board A.md',
			text: 'Line 1\nLine 2\nLine 3',
			versions: [],
		});
		const same = captureDraft(state, { id: 'd1', board: 'Projects/Board A.md', lane: 'Todo', text: 'Line 1\nLine 2\nLine 3', at: 2000 }, true);
		expect(same).toBe(state);
	});

	it('normalizes Windows board paths and strips unsafe or blank limit keys', () => {
		const rawLimits: Record<string, unknown> = {
			'': { drafts: 5, days: 5, versions: 5 },
			'   ': { drafts: 5, days: 5, versions: 5 },
			constructor: { drafts: 5, days: 5, versions: 5 },
			prototype: { drafts: 5, days: 5, versions: 5 },
			'Work\\Sprint\\Board.md': { drafts: 12, days: 14, versions: 3 },
		};
		const normalized = normalizeSettings({
			drafts: [
				{ id: '1', board: 'Work\\Sprint\\Board.md', lane: '  ', text: '\uFEFFHello\r\nWorld', updatedAt: Number.NaN, versions: [{ text: '\uFEFFOld\r\nText', capturedAt: 500 }] },
			],
			limits: rawLimits,
		});
		expect(Object.keys(normalized.limits)).toEqual(['Work/Sprint/Board.md']);
		expect(boardLimit(normalized, 'Work\\Sprint\\Board.md')).toEqual({ drafts: 12, days: 14, versions: 3 });
		expect(normalized.drafts[0]).toMatchObject({
			board: 'Work/Sprint/Board.md',
			lane: 'Unknown lane',
			text: 'Hello\nWorld',
			updatedAt: 0,
			versions: [{ text: 'Old\nText', capturedAt: 500 }],
		});
	});

	it('guards NaN timestamps in captureDraft and retain', () => {
		const captured = captureDraft({ drafts: [], limits: {} }, { id: 'nan-ts', board: 'Board A.md', lane: 'Todo', text: 'Safe text', at: Number.NaN }, true);
		expect(Number.isFinite(captured.drafts[0]!.updatedAt)).toBe(true);
		const retained = retain(captured, Number.NaN, true);
		expect(retained.drafts).toHaveLength(1);
	});

	it('guards negative clock skew during version snapshotting', () => {
		let state: DraftSettings = { drafts: [], limits: {} };
		state = captureDraft(state, { id: 'skew', board: 'Board A.md', lane: 'Todo', text: 'First draft', at: 10_000 }, true);
		state = captureDraft(state, { id: 'skew', board: 'Board A.md', lane: 'Todo', text: 'First draft extended', at: 12_000 }, true);
		// Simulate clock jumping backwards before the previous version timestamp
		state = captureDraft(state, { id: 'skew', board: 'Board A.md', lane: 'Todo', text: 'First draft extended more', at: 5_000 }, true);
		expect(state.drafts[0]!.versions.map((v) => v.text)).toContain('First draft extended');
	});

	it('handles nullish query in findDrafts and null DOM or blank board in captureContext', () => {
		const state = captureDraft({ drafts: [], limits: {} }, { id: 'q1', board: 'Board A.md', lane: 'Todo', text: 'Alpha', at: 1000 }, false);
		expect(findDrafts(state, undefined as unknown as string, true)).toHaveLength(1);
		expect(captureContext(null, 'Board A.md')).toBeNull();
		const lane = document.body.createDiv({ cls: 'kanban-plugin__lane' });
		const form = lane.createDiv({ cls: 'kanban-plugin__item-form' });
		expect(captureContext(form, '   ')).toBeNull();
		expect(captureContext(form, 'Folder\\Board.md')).toEqual({ board: 'Folder/Board.md', lane: 'Unknown lane' });
	});

	it('guards lifecycle after onunload and skips redundant disk writes on unknown dismiss', async () => {
		bindPro({ isPro: () => true, onChange: () => () => {} } as never);
		const p = makePlugin();
		const saveSpy = vi.spyOn(p, 'saveData');
		const listener = vi.fn();
		p.onChange(listener);

		expect(await p.dismiss('does-not-exist')).toBe(true);
		expect(saveSpy).not.toHaveBeenCalled();

		p.onunload();
		expect(p.pro).toBeNull();
		p.capture({ id: 'after-unload', board: 'Board A.md', lane: 'Todo', text: 'Ignored', at: Date.now() });
		expect(p.settings.drafts).toEqual([]);
		expect(listener).not.toHaveBeenCalled();
	});
});
