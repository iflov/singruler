import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { GcsStorageProvider } from './gcs-storage.provider';
import { STORAGE } from './storage.port';

@Module({
  exports: [STORAGE],
  providers: [
    {
      inject: [ConfigService],
      provide: STORAGE,
      useFactory: (configService: ConfigService) => {
        const provider = configService.get<string>('STORAGE_PROVIDER') ?? 'gcs';

        if (provider !== 'gcs') {
          throw new Error(`Unsupported storage provider: ${provider}`);
        }

        return new GcsStorageProvider(configService);
      },
    },
  ],
})
export class StorageModule {}
