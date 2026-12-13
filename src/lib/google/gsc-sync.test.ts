import { describe, it, expect } from 'vitest';
import { gscSyncWindow, toGscQueryRecords, GSC_SYNC_DAYS } from './gsc-sync';

describe('gsc sync window', () => {
  it('covers the last 28 days ending today', () => {
    expect(GSC_SYNC_DAYS).toBe(28);
    expect(gscSyncWindow(new Date('2026-12-14T06:00:00Z'))).toEqual({ start: '2026-11-16', end: '2026-12-14' });
  });
  it('crosses a year boundary', () => {
    expect(gscSyncWindow(new Date('2027-01-10T06:00:00Z'))).toEqual({ start: '2026-12-13', end: '2027-01-10' });
  });
});

describe('gsc query records', () => {
  it('maps query and page dimensions and stamps the window', () => {
    const records = toGscQueryRecords(
      'site-1',
      [
        { keys: ['appliance repair englewood', 'https://example.com/'], clicks: 0, impressions: 161, ctr: 0, position: 46 },
        { keys: ['dryer repair'], clicks: 2, impressions: 40, ctr: 0.05, position: 8.2 },
      ],
      { start: '2026-11-16', end: '2026-12-14' },
      '2026-12-14T06:00:00.000Z'
    );
    expect(records[0]).toEqual({
      site_id: 'site-1',
      query: 'appliance repair englewood',
      page_url: 'https://example.com/',
      clicks: 0,
      impressions: 161,
      ctr: 0,
      position: 46,
      date_range_start: '2026-11-16',
      date_range_end: '2026-12-14',
      fetched_at: '2026-12-14T06:00:00.000Z',
    });
    expect(records[1].page_url).toBeNull();
  });
});
