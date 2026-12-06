import assert from 'node:assert/strict';
import { fullCameraCards } from '../../packages/project-service-host/browser/next/z30-on-camera-data.js';
import { withSeed } from './measure-seed.mjs';
import { projectPrimarySequenceV2 } from '@vera/contracts/authoring-v2';
await withSeed(({ saved, report }) => {
  const byId = new Map(Object.entries(report.allRows).map(([key, id]) => [id, key]));
  const projection = projectPrimarySequenceV2(saved.document);
  const rows = projection.rows.map(row => ({ key: byId.get(row.blockId) ?? null, blockId: row.blockId,
    camera: row.cards.filter(card => card.kind === 'on_camera').map(card => ({ slotId: card.slotId,
      compact: card.compact, framing: card.framing ?? 'wide', startTokenIndex: card.startTokenIndex,
      endTokenIndexExclusive: card.endTokenIndexExclusive })) }));
  for (const row of rows) {
    const stored = saved.document.activeDraft.blocks.find(block => block.id === row.blockId);
    assert.deepEqual(fullCameraCards(stored), row.camera.filter(card => !card.compact)
      .map(({ compact: _compact, ...card }) => card), row.key + ' full saved projection parity');
  }
  console.log('Z30 canonical saved occurrences: ' + JSON.stringify({ revision: saved.revision, rows }));
  const card = (key, framing) => {
    const row = rows.find(r => r.key === key); assert.ok(row, key + ' saved row');
    const matching = row.camera.filter(c => !c.compact && c.framing === framing); assert.equal(matching.length, 1, key + ' unique full ' + framing);
    assert.ok(matching[0].slotId && matching[0].endTokenIndexExclusive > matching[0].startTokenIndex, key + ' retained passage');
    const stored = saved.document.activeDraft.blocks.find(b => b.id === row.blockId);
    assert.ok(stored.primaryVisualSequence.slots.some(s => s.id === matching[0].slotId && s.payload?.kind === 'on_camera'), key + ' actual saved slot');
    return matching[0];
  };
  assert.equal(card('nrq30','tight').startTokenIndex,0);
  assert.equal(card('s03','wide').startTokenIndex,0);
  assert.ok(card('s02','wide').startTokenIndex > 0, 'first OC after still is full');
  assert.ok(rows.find(r => r.key === 'nrq30').camera.some(c => c.compact && c.framing === 'tight'), 'canonical compact return exists but is Z35-owned');
});
