import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LoginClient } from './LoginClient';

const mocks = vi.hoisted(() => ({
  login: vi.fn(),
  push: vi.fn(),
  register: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: mocks.push }),
}));

vi.mock('../../lib/auth', () => ({
  useAuth: () => ({
    login: mocks.login,
    register: mocks.register,
    status: 'unauthenticated',
    user: null,
  }),
}));

describe('LoginClient', () => {
  beforeEach(() => {
    mocks.login.mockReset().mockResolvedValue(undefined);
    mocks.push.mockReset();
    mocks.register.mockReset().mockResolvedValue(undefined);
  });

  it('switches to registration, creates the account, and opens sessions', async () => {
    render(<LoginClient />);

    screen.getByRole('tab', { name: '회원가입' }).click();
    fireEvent.change(screen.getByLabelText('이메일'), {
      target: { value: 'new@example.com' },
    });
    fireEvent.change(screen.getByLabelText('비밀번호'), {
      target: { value: 'password-1234' },
    });
    screen.getByRole('button', { name: '가입하고 시작하기' }).click();

    await waitFor(() =>
      expect(mocks.register).toHaveBeenCalledWith('new@example.com', 'password-1234'),
    );
    expect(mocks.login).not.toHaveBeenCalled();
    expect(mocks.push).toHaveBeenCalledWith('/sessions');
  });
});
