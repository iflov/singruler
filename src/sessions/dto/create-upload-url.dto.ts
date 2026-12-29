import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength, NotContains } from 'class-validator';

function trimOptionalText({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() || null : value;
}

export class CreateUploadUrlDto {
  @IsString()
  @MaxLength(255)
  @Matches(/\S/, { message: 'filename must not be blank' })
  filename!: string;

  @IsString()
  @MaxLength(128)
  @Matches(/^audio\/[a-z0-9.+-]+$/i, { message: 'contentType must be an audio media type' })
  contentType!: string;

  // Count Unicode code points, as PostgreSQL varchar does, including variation selectors.
  @Transform(trimOptionalText)
  @IsOptional()
  @IsString()
  @Matches(/^[\s\S]{0,100}$/u, { message: 'songTitle must be at most 100 characters' })
  @NotContains('\0')
  songTitle?: string | null;

  @Transform(trimOptionalText)
  @IsOptional()
  @IsString()
  @Matches(/^[\s\S]{0,200}$/u, { message: 'memo must be at most 200 characters' })
  @NotContains('\0')
  memo?: string | null;
}
