// D7 (5 dec. 2026): satori 0.29 → 0.64. Versiunile noi adaugă padding-ul la lățimea cartelei
// (1080 + 2×70): eticheta din dreapta sus ieșea din imagine, iar subsolul dispărea. Cartela are
// acum boxSizing 'border-box' (verificat vizual pe „anunt" și „countdown", vechi vs nou).
const test = require('node:test');
const assert = require('node:assert');
const S = require('../api/social-image');

test('cartela socială: 1080×1080 cu border-box, pe toate șabloanele', () => {
  const sabloane = Object.keys(S.TEMPLATES);
  assert.ok(sabloane.length >= 5);
  for (const t of sabloane) {
    const st = S.buildCard({ template: t, title: 'Titlu', subtitle: 'Subtitlu', badge: 'EN 2027' }).props.style;
    assert.strictEqual(st.boxSizing, 'border-box', t);
    assert.strictEqual(st.width, 1080, t);
    assert.strictEqual(st.height, 1080, t);
  }
});
