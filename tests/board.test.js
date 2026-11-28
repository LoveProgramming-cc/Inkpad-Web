// Big whiteboards: what is kept between saves must never change what is saved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Document } from '../src/core/document.js';
import { Stroke, SaveCtx, itemId } from '../src/core/items.js';
import { BoardOverview } from '../src/core/overview.js';

function board(n) {
  const doc = new Document({ board: true });
  const ink = [];
  for (let k = 0; k < n; k++) {
    const x = (k % 80) * 24, y = Math.floor(k / 80) * 18;
    ink.push(new Stroke('fountain', [0.2, 0.3, 0.4], 2, Array.from({ length: 18 }, (_, i) => [x + i * 0.8, y + (i % 4), 0.3 + (i % 7) * 0.07])));
  }
  doc.addItems(doc.pages[0], ink);
  return doc;
}

/** The page as written without anything kept from before. */
function fresh(page) {
  const ctx = new SaveCtx();
  const items = page.items.map(it => ({ ...it.toData(ctx), id: itemId(it) }));
  return JSON.stringify({ items, gone: [...page.gone].sort() });
}

test('a big board saves its strokes once, and again only when they change', async () => {
  const doc = board(600);
  const page = doc.pages[0];
  assert.equal((await doc.snapshot()).pages[page.id], fresh(page));
  const tape = new Stroke('tape', [0.9, 0.8, 0.1], 12, [[0, 0, 0.5], [40, 0, 0.5]]);
  doc.addItems(page, [tape]);
  await doc.snapshot();
  tape.open = true;
  page.rev += 1;
  const s = page.items[3];
  s.color[0] = 1;   // changed in place
  s.pts.push([500, 500, 0.5]);
  s.updateBbox();
  doc.removeItems(page, [page.items[7]]);
  assert.equal((await doc.snapshot()).pages[page.id], fresh(page));
  // Read back, the strokes keep what the file says of them.
  const back = await Document.load(await Document.encode(await doc.snapshot()));
  assert.equal((await back.snapshot()).pages[back.pages[0].id], fresh(back.pages[0]));
});

test('the navigator takes in strokes as they come and counts the board again after erasing', () => {
  const doc = board(600);
  const page = doc.pages[0];
  const kept = new BoardOverview();
  doc.listen((kind, ...a) => kept.changed(kind, ...a));
  kept.refresh(page);
  for (let k = 1; k <= 30; k++) {
    const x = k * 300;
    doc.addItems(page, [new Stroke('ball', [0, 0, 0], 2, [[x, x, 0.5], [x + 50, x + 9, 0.5]])]);
    kept.refresh(page);
    const full = new BoardOverview();
    full.refresh(page);
    assert.ok(kept.cell >= full.cell / 2 && kept.cell <= full.cell * 2);
    // the stroke just written is on the map
    const [x0, y0] = page.items.at(-1).bbox;
    const cx = Math.floor((x0 + 1 - kept.origin[0]) / kept.cell), cy = Math.floor((y0 + 1 - kept.origin[1]) / kept.cell);
    assert.ok(kept.cells.has((cx + 1048576) * 2097152 + (cy + 1048576)));
  }
  doc.removeItems(page, page.items.slice(600));
  kept.refresh(page);
  const full = new BoardOverview();
  full.refresh(page);
  assert.deepEqual([...kept.cells].sort(), [...full.cells].sort());
  assert.equal(kept.cell, full.cell);
});
