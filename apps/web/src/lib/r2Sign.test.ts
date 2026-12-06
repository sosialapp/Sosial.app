import { describe, expect, it } from 'vitest';
import { presign } from './r2Sign';

describe('presigned URLs (SigV4)', () => {
  it('matches Amazon’s published example for a presigned GET', () => {
    // docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
    const url = presign({
      method: 'GET',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      expires: 86400,
      date: new Date('2013-05-24T00:00:00Z'),
    });
    expect(url).toContain('X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404');
    expect(url.startsWith('https://examplebucket.s3.amazonaws.com/test.txt?')).toBe(true);
  });

  it('encodes keys and extra query values', () => {
    const url = presign({
      method: 'GET',
      host: 'acct.r2.cloudflarestorage.com',
      path: '/bucket/link-files/prod/ws/id/My File (1).pdf',
      query: { 'response-content-disposition': 'attachment; filename="My File (1).pdf"' },
      accessKeyId: 'k',
      secretAccessKey: 's',
      region: 'auto',
      expires: 3600,
      date: new Date('2026-12-05T00:00:00Z'),
    });
    expect(url).toContain('/bucket/link-files/prod/ws/id/My%20File%20%281%29.pdf?');
    expect(url).toContain('response-content-disposition=attachment%3B%20filename%3D%22My%20File%20%281%29.pdf%22');
  });
});
