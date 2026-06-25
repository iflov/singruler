import { PasswordService } from './password.service';

describe('PasswordService', () => {
  let service: PasswordService;

  beforeEach(() => {
    service = new PasswordService();
  });

  it('hashes with argon2id and never returns the plain password', async () => {
    const hash = await service.hash('correct-horse-battery-staple');

    expect(hash).not.toBe('correct-horse-battery-staple');
    expect(hash).toContain('$argon2id$');
  });

  it('verifies matching and non-matching passwords', async () => {
    const hash = await service.hash('correct-horse-battery-staple');

    await expect(service.verify(hash, 'correct-horse-battery-staple')).resolves.toBe(true);
    await expect(service.verify(hash, 'wrong-password')).resolves.toBe(false);
  });
});
