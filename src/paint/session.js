// @ts-check
// An open painting and its file: as a notebook's session (autosave, taking in what a sync wrote), with
// a painting's file.
import { EditorSession } from '../editor/session.js';
import { Changed } from '../core/errors.js';
import { withFileLock } from '../core/storage.js';
import { PaintDocument } from './document.js';

class Retry extends Error {}

export class PaintSession extends EditorSession {
  async save() {
    clearTimeout(this.timer);
    this.timer = 0;
    const doc = /** @type {PaintDocument} */ (/** @type {any} */ (this.doc));
    if (this.closed || !doc.path) return;
    if (this.busy() || this.saving) { this.timer = window.setTimeout(() => this.save(), 400); return; }
    if (!doc.modified) return;
    this.saving = true;
    try {
      await withFileLock(async () => {
        if (this.busy()) throw new Retry();
        if (await doc.stale()) await doc._absorb();   // never write over what something else put in the file
        const snap = await doc.snapshot();
        doc.sign = await this.vfs.write(/** @type {string} */ (doc.path), await PaintDocument.encode(snap), { expect: this.refused >= 3 ? null : doc.sign, cover: snap.cover, id: doc.id });
        doc.savedRev = snap.rev;
        this.refused = 0;
      });
      doc.emit('state');
      this.onSaved?.();
    } catch (e) {
      if (e instanceof Changed) { this.refused++; this.timer = window.setTimeout(() => this.save(), 100); }
      else if (e instanceof Retry) this.timer = window.setTimeout(() => this.save(), 400);
      else this.onError?.(e);
    } finally { this.saving = false; }
    if (!this.closed && doc.modified && !this.timer) this.schedule(400);
  }
}
