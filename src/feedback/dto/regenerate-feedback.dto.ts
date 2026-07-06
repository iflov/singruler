import { IsBoolean, IsOptional } from 'class-validator';

export class RegenerateFeedbackDto {
  @IsBoolean()
  @IsOptional()
  force?: boolean;
}
