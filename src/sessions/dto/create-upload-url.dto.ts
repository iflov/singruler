import { IsString, Matches, MaxLength } from 'class-validator';

export class CreateUploadUrlDto {
  @IsString()
  @MaxLength(255)
  @Matches(/\S/, { message: 'filename must not be blank' })
  filename!: string;

  @IsString()
  @MaxLength(128)
  @Matches(/^audio\/[a-z0-9.+-]+$/i, { message: 'contentType must be an audio media type' })
  contentType!: string;
}
