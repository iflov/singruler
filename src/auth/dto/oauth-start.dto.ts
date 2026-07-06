import { IsOptional, IsUrl } from 'class-validator';

export class OAuthStartDto {
  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true, require_tld: false })
  returnTo?: string;
}
