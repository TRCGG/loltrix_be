import { beforeEach, expect, jest, test } from '@jest/globals';

const getConfig = jest.fn<(key: string) => Promise<string | null>>();
jest.unstable_mockModule('../services/systemConfig.service.js', () => ({
  systemConfigService: { getConfig },
}));

const { readCronConfig } = await import('../jobs/cronConfig.js');

beforeEach(() => {
  getConfig.mockReset();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

test('system_config 값을 쓴다', async () => {
  getConfig.mockResolvedValue(' 0 6 * * * ');

  await expect(readCronConfig('K', '0 5 * * *', 't')).resolves.toBe('0 6 * * *');
  expect(getConfig).toHaveBeenCalledWith('K');
});

test.each([
  ['행이 없으면', async () => null],
  ['값이 잘못되면', async () => 'every minute'],
  [
    'DB를 못 읽으면',
    async () => {
      throw new Error('db down');
    },
  ],
])('%s 기본값으로 돈다', async (_label, impl) => {
  getConfig.mockImplementation(impl);

  await expect(readCronConfig('K', '0 5 * * *', 't')).resolves.toBe('0 5 * * *');
});
