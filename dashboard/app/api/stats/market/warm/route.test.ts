import { expect, it, jest } from '@jest/globals';

const workflow = 'vladbrincoveanu/ImmoAgent/.github/workflows/warm-dashboard.yml@refs/heads/main';
const claims = { workflow_ref: workflow, repository_id: '1014914884' };
const mockVerify = jest.fn(async () => ({ payload: claims }));
const mockReport = jest.fn(async () => {});
jest.mock('jose', () => ({ createRemoteJWKSet: () => ({}), jwtVerify: mockVerify }));
jest.mock('@/lib/mongodb', () => ({ getDb: () => ({}) }));
jest.mock('@/lib/market-report', () => ({ warmMarketReport: mockReport }));
const mockRankings = jest.fn(async () => {});
jest.mock('@/lib/ranked-purchases', () => ({ warmRankings: mockRankings }));

import { POST } from './route';

it('only warms for the main workflow and returns neither a report nor a session', async () => {
  const url = 'https://immo-wien.xyz/api/stats/market/warm';
  const warm = (query = '') => POST(new Request(url + query, { method: 'POST', headers: { authorization: 'Bearer test' } }));
  mockVerify.mockRejectedValueOnce(new Error('Invalid signature'))
    .mockResolvedValueOnce({ payload: { ...claims, repository_id: '1' } })
    .mockResolvedValueOnce({ payload: { ...claims, workflow_ref: workflow.replace('main', 'topic') } });
  for (let i = 0; i < 3; i++) expect((await warm()).status).toBe(401);
  expect(mockReport).not.toHaveBeenCalled();

  const response = await warm();
  expect(mockVerify).toHaveBeenCalledWith('test', expect.anything(), expect.objectContaining({
    audience: url, issuer: 'https://token.actions.githubusercontent.com', requiredClaims: ['exp'],
  }));
  expect(mockReport).toHaveBeenCalledTimes(1);
  expect(mockRankings).not.toHaveBeenCalled();
  expect(response.status).toBe(204);
  expect(response.body).toBeNull();
  expect(response.headers.has('set-cookie')).toBe(false);

  expect((await warm('?ranking')).status).toBe(204);
  expect(mockRankings).toHaveBeenCalledTimes(1);
  expect(mockReport).toHaveBeenCalledTimes(1);
});
