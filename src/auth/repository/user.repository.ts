import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';

import { User } from '../entities/user.entity';
import { isPostgresUniqueViolation } from './typeorm-error.util';

const USERS_EMAIL_UNIQUE = 'users_email_unique';

@Injectable()
export class UserRepository {
  constructor(
    @InjectRepository(User)
    private readonly users: Repository<User>,
  ) {}

  findByEmail(email: string): Promise<User | null> {
    return this.users.findOne({ where: { email } });
  }

  findById(id: string): Promise<User | null> {
    return this.users.findOne({ where: { id } });
  }

  createWithPasswordHash(email: string, passwordHash: string | null): User {
    return this.users.create({
      email,
      passwordHash,
    });
  }

  save(user: User): Promise<User> {
    return this.users.save(user);
  }

  async findOrCreateOAuthUserByEmail(email: string): Promise<{ isNewUser: boolean; user: User }> {
    const existingUser = await this.findByEmail(email);

    if (existingUser !== null) {
      return { isNewUser: false, user: existingUser };
    }

    try {
      return {
        isNewUser: true,
        user: await this.save(this.createWithPasswordHash(email, null)),
      };
    } catch (error) {
      if (!isPostgresUniqueViolation(error, USERS_EMAIL_UNIQUE)) {
        throw error;
      }

      const racedUser = await this.findByEmail(email);

      if (racedUser === null) {
        throw error;
      }

      return { isNewUser: false, user: racedUser };
    }
  }
}
