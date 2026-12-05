// Audit R4.3 (D7, 5 dec. 2026): mathjs 15 + lista albă de construcții și funcții, verificată
// pe arborele expresiei, înainte de orice evaluare (răspunsurile elevilor, calculatorul modelului).
const test = require('node:test');
const assert = require('node:assert');
const M = require('../api/_lib/mathcheck');

test('calculele obișnuite merg ca înainte', () => {
  assert.strictEqual(M.evaluateExpr('sqrt(16) + 2^3').result, '12');
  assert.strictEqual(M.evaluateExpr('combinations(5, 2)').result, '10');
  assert.strictEqual(M.evaluateExpr('det([[1, 2], [3, 4]])').result, '-2');
  assert.strictEqual(M.evaluateExpr('log(8, 2)').result, '3');
  assert.strictEqual(M.evaluateExpr('3!').result, '6');
  assert.strictEqual(M.evaluateExpr('1/4').exact, '1/4');
  assert.strictEqual(M.exprEquivalent('x^2 - 1', '(x - 1)(x + 1)'), true);
  assert.strictEqual(M.exprEquivalent('2x + 2', '2(x + 1)'), true);
  // calculatorul modelului (tools.js): simplificare și derivată, cu textul verificat
  assert.match(M.evaluateExpr('simplify("2x+3x-1")').result, /5\s*\*\s*x\s*-\s*1/);
  assert.match(M.evaluateExpr('derivative("x^2+3x", "x")').result, /2\s*\*\s*x\s*\+\s*3/);
});

test('construcțiile periculoase sau scumpe sunt refuzate înainte de evaluare', () => {
  const refuzate = [
    'import({}, {override: true})', 'evaluate("1+1")', 'parse("2")', 'createUnit("x")',
    'a.constructor', 'x = 5', 'f(x) = x^2', 'zeros(1000, 1000)',
    'combinations(100000000, 50000000)', '"abc"', 'true ? 1 : 2', 'cos(1); sin(1)', 'x > 2',
    '{a: 1}', 'range(1, 1e9)', 'map([1, 2], sqrt)',
    'simplify("evaluate(\\"1\\")")', 'simplify(1 + 1)', 'derivative("x^2", "x.constructor")', 'simplify("a.b")',
  ];
  // „1:100000000" nu e aici: în notația românească „:" e împărțire (normalizarea o face 1/100000000)
  for (const e of refuzate) {
    const r = M.evaluateExpr(e);
    assert.ok(r.error, `trebuia refuzată: ${e} → ${JSON.stringify(r)}`);
  }
  assert.strictEqual(M.exprEquivalent('a.constructor', 'b'), null);
});
