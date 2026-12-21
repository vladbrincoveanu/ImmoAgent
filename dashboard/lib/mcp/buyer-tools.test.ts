import { afterEach, expect, jest, test } from '@jest/globals';
import { report } from './buyer-tools';

afterEach(() => { jest.useRealTimers(); });

test('a stalled query returns advice after 20 seconds instead of holding the caller', async () => {
  jest.useFakeTimers();
  const result = report(new Promise(() => {}));
  await jest.advanceTimersByTimeAsync(20_000);
  expect(await result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('one or two districts') }] });
});

test('a finished query leaves no timer behind and a failed one hides its cause', async () => {
  jest.useFakeTimers();
  expect((await report(Promise.resolve({ n: 1 }))).structuredContent).toMatchObject({ n: 1 });
  expect(await report(Promise.reject(new Error('secret host')))).toEqual({
    isError: true, content: [{ type: 'text', text: 'Data temporarily unavailable.' }],
  });
  expect(jest.getTimerCount()).toBe(0);
});
