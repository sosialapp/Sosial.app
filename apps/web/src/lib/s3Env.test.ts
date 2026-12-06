import { describe, expect, it } from 'vitest';
import { presign } from './r2Sign';
import { parseListParts, s3Target } from './s3Env';

const keys = { S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' };

describe('storage settings', () => {
  it('is off until an endpoint and both keys are set', () => {
    expect(s3Target({})).toBeNull();
    expect(s3Target({ S3_ENDPOINT: 'https://s3.example.com' })).toBeNull();
    expect(s3Target({ ...keys })).toBeNull();
    expect(s3Target({ S3_ENDPOINT: 'ftp://x', ...keys })).toBeNull();
  });

  it('reads Supabase Storage’s S3 endpoint, path included', () => {
    const t = s3Target({ S3_ENDPOINT: 'https://abc.supabase.co/storage/v1/s3/', S3_REGION: 'eu-central-1', ...keys })!;
    expect(t).toMatchObject({ protocol: 'https:', host: 'abc.supabase.co', basePath: '/storage/v1/s3', bucket: 'sosial-media', region: 'eu-central-1' });
  });

  it('keeps a port and plain http (MinIO on a private network)', () => {
    const t = s3Target({ S3_ENDPOINT: 'http://minio:9000', S3_BUCKET: 'media', ...keys })!;
    expect(t).toMatchObject({ protocol: 'http:', host: 'minio:9000', basePath: '', bucket: 'media', region: 'auto' });
  });

  it('still understands the older R2 settings', () => {
    const t = s3Target({ R2_ACCOUNT_ID: 'acct', R2_ACCESS_KEY_ID: 'a', R2_SECRET_ACCESS_KEY: 'b', R2_BUCKET: 'old' })!;
    expect(t).toMatchObject({ host: 'acct.r2.cloudflarestorage.com', bucket: 'old', accessKeyId: 'a', secretAccessKey: 'b', region: 'auto' });
  });

  it('signs URLs for the endpoint it was given', () => {
    const t = s3Target({ S3_ENDPOINT: 'http://minio:9000', ...keys })!;
    const url = presign({ method: 'GET', protocol: t.protocol, host: t.host, path: `${t.basePath}/${t.bucket}/a b.png`, accessKeyId: 'k', secretAccessKey: 's', region: t.region, expires: 60 });
    expect(url.startsWith('http://minio:9000/sosial-media/a%20b.png?')).toBe(true);
  });
});

describe('ListParts replies', () => {
  it('reads part numbers and ETags, quotes kept', () => {
    const xml = `<?xml version="1.0"?><ListPartsResult><IsTruncated>true</IsTruncated><NextPartNumberMarker>2</NextPartNumberMarker>
      <Part><PartNumber>1</PartNumber><LastModified>x</LastModified><ETag>&quot;aaa&quot;</ETag><Size>8</Size></Part>
      <Part><PartNumber>2</PartNumber><ETag>"bbb"</ETag><Size>8</Size></Part></ListPartsResult>`;
    expect(parseListParts(xml)).toEqual({ parts: [{ partNumber: 1, etag: '"aaa"' }, { partNumber: 2, etag: '"bbb"' }], next: 2 });
  });

  it('stops when the reply is not truncated', () => {
    expect(parseListParts('<ListPartsResult><IsTruncated>false</IsTruncated><NextPartNumberMarker>9</NextPartNumberMarker></ListPartsResult>')).toEqual({ parts: [], next: null });
  });
});
