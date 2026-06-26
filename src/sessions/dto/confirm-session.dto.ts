import { IsUUID } from 'class-validator';

export class ConfirmSessionDto {
  @IsUUID('4')
  sessionId!: string;
}
