import { ValidationPipe } from '@nestjs/common';

import { CreateUploadUrlDto } from './create-upload-url.dto';

const pipe = new ValidationPipe({
  forbidNonWhitelisted: true,
  transform: true,
  whitelist: true,
});

function parse(fields: Record<string, unknown>): Promise<CreateUploadUrlDto> {
  return pipe.transform(
    { contentType: 'audio/wav', filename: 'take.wav', ...fields },
    { metatype: CreateUploadUrlDto, type: 'body' },
  ) as Promise<CreateUploadUrlDto>;
}

describe('upload metadata validation', () => {
  it('trims before validating the limit and normalizes whitespace-only values to null', async () => {
    const songTitle = '한'.repeat(100);
    await expect(parse({ memo: '\t ', songTitle: ` ${songTitle} ` })).resolves.toMatchObject({
      memo: null,
      songTitle,
    });
  });

  it('accepts 100 supplementary Unicode characters', async () => {
    const songTitle = '🎵'.repeat(100);
    await expect(parse({ songTitle })).resolves.toMatchObject({ songTitle });
  });

  it.each([
    { songTitle: '한'.repeat(101) },
    { songTitle: '✈️'.repeat(51) },
    { memo: '한'.repeat(201) },
    { memo: 'foo\0bar' },
    { songTitle: 23 },
  ])('rejects metadata that cannot fit the column or is not text', async (fields) => {
    await expect(parse(fields)).rejects.toMatchObject({ status: 400 });
  });
});
