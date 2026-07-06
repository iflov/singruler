import type { Repository } from 'typeorm';

import type { User } from '../entities/user.entity';
import { UserRepository } from './user.repository';

function uniqueViolation(constraint: string): Error & {
  driverError: { code: string; constraint: string };
} {
  return Object.assign(new Error('unique violation'), {
    driverError: {
      code: '23505',
      constraint,
    },
  });
}

class FakeUserTypeOrmRepository {
  private readonly rows: User[] = [];
  private nextSaveFailure: { error: Error; racedUser: User } | null = null;

  create(value: Partial<User>): User {
    return value as User;
  }

  findOne(args: { where: Partial<Pick<User, 'email' | 'id'>> }): Promise<User | null> {
    const row =
      args.where.email === undefined
        ? this.rows.find((user) => user.id === args.where.id)
        : this.rows.find((user) => user.email === args.where.email);

    return Promise.resolve(row ?? null);
  }

  save(value: User): Promise<User> {
    if (this.nextSaveFailure !== null) {
      const { error, racedUser } = this.nextSaveFailure;
      this.nextSaveFailure = null;
      this.rows.push(racedUser);
      return Promise.reject(error);
    }

    const user = {
      ...value,
      createdAt: value.createdAt ?? new Date('2026-06-29T00:00:00.000Z'),
      id: value.id ?? `user-${this.rows.length + 1}`,
      updatedAt: value.updatedAt ?? new Date('2026-06-29T00:00:00.000Z'),
    } as User;

    this.rows.push(user);
    return Promise.resolve(user);
  }

  failNextSave(error: Error, racedUser: User): void {
    this.nextSaveFailure = { error, racedUser };
  }
}

describe('UserRepository', () => {
  it('recovers OAuth user creation only for the expected email unique race', async () => {
    const users = new FakeUserTypeOrmRepository();
    const repository = new UserRepository(users as unknown as Repository<User>);
    const racedUser = {
      createdAt: new Date('2026-06-29T00:00:00.000Z'),
      email: 'google@example.com',
      id: 'user-raced',
      passwordHash: null,
      updatedAt: new Date('2026-06-29T00:00:00.000Z'),
    } satisfies User;

    users.failNextSave(uniqueViolation('users_email_unique'), racedUser);

    await expect(repository.findOrCreateOAuthUserByEmail('google@example.com')).resolves.toEqual({
      isNewUser: false,
      user: racedUser,
    });
  });

  it('does not mask non-email persistence failures during OAuth user creation', async () => {
    const users = new FakeUserTypeOrmRepository();
    const repository = new UserRepository(users as unknown as Repository<User>);
    const error = uniqueViolation('some_other_unique_constraint');

    users.failNextSave(error, {
      createdAt: new Date('2026-06-29T00:00:00.000Z'),
      email: 'google@example.com',
      id: 'user-existing',
      passwordHash: null,
      updatedAt: new Date('2026-06-29T00:00:00.000Z'),
    } satisfies User);

    await expect(repository.findOrCreateOAuthUserByEmail('google@example.com')).rejects.toBe(error);
  });
});
