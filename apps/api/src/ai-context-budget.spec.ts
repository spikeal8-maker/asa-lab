import { expect, it } from 'vitest';
import { fitGeneration, mergeGenerationLimits } from './ai-context-budget.js';
const preference = {
  id: 'local',
  eligible: true,
  order: 0,
  contextTokens: 4096,
  responseTokens: 800,
};
const context = [
  { role: 'user', content: 'Оставь кота. ' + 'Длинный рассказ. '.repeat(600) },
  { role: 'assistant', content: 'Версия 2. ' + 'test '.repeat(800) },
  { role: 'user', content: 'А цвет?' },
  { role: 'assistant', content: 'Рыжий.' },
  { role: 'user', content: 'Добавь мяч.' },
] as const;
it('compacts old exchanges, preserving recent turns, latest input and source history', () => {
  const r = fitGeneration({ preference, context, instructions: 'System' })!;
  expect(r.context.slice(-3)).toEqual(context.slice(-3));
  expect(r.context[0]?.content).toContain('Оставь кота');
  expect(r.context[1]?.content).toContain('Версия 2');
  expect(r.maxOutputTokens).toBe(800);
  expect(context[0].content.length).toBeGreaterThan(4096);
  expect(Buffer.byteLength(JSON.stringify(r.context)) + 800 + 256).toBeLessThan(4096);
});
it('respects physical limits and protects tools and the latest input', () => {
  expect(
    fitGeneration({ preference, context, instructions: '', contextMax: 3000, outputMax: 512 }),
  ).toMatchObject({ contextTokens: 3000, maxOutputTokens: 512 });
  expect(
    fitGeneration({ preference, context, instructions: '', results: ['x'.repeat(4096)] }),
  ).toBeNull();
  expect(
    fitGeneration({
      preference,
      context: [{ role: 'user', content: 'x'.repeat(4096) }],
      instructions: '',
    }),
  ).toBeNull();
  expect(fitGeneration({ context, instructions: '' })?.context).toBe(context);
});

it('applies the strictest ceiling per field and keeps provider defaults when unset', () => {
  expect(mergeGenerationLimits(undefined, undefined)).toEqual({});
  expect(mergeGenerationLimits({ responseTokens: 1200 }, undefined)).toEqual({
    responseTokens: 1200,
  });
  expect(mergeGenerationLimits({ contextTokens: 65536, responseTokens: 100 }, preference)).toEqual({
    contextTokens: 4096,
    responseTokens: 100,
  });
  const request = fitGeneration({
    preference: mergeGenerationLimits({ responseTokens: 32768 }, { contextTokens: 8192 }),
    context,
    instructions: 'System',
    contextMax: 4096,
  });
  expect(request?.maxOutputTokens).toBe(1024);
  expect(request?.context.at(-1)).toEqual(context.at(-1));
});
