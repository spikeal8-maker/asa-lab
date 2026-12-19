// The block emits ordinary GPIO operations. The electrical solver, not the
// sketch, determines which segments conduct and how bright they are.
export function scanDigitsFunctions(scan: string, show: string): string {
  const glyphs = [
    'abcdef',
    'bc',
    'abdeg',
    'abcdg',
    'bcfg',
    'acdfg',
    'acdefg',
    'abc',
    'abcdefg',
    'abcdfg',
  ];
  const segments = [...'abcdefg'].map((name, index) => {
    const off = glyphs.flatMap((glyph, n) => (glyph.includes(name) ? [] : ['digit != ' + n]));
    return '  digitalWrite(' + (index + 2) + ', ' + off.join(' && ') + ');';
  });
  return `void ${show}(int selector, int digit)
{
${segments.join('\n')}
  digitalWrite(selector, HIGH);
  delay(2);
  digitalWrite(selector, LOW);
}
void ${scan}(int number)
{
  for (int p = 10; p <= 13; p++) { digitalWrite(p, LOW); }
  ${show}(13, number / 1000);
  ${show}(12, number / 100 % 10);
  ${show}(11, number / 10 % 10);
  ${show}(10, number % 10);
}`;
}
