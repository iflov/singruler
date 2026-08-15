'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';

import { useAuth } from '../../lib/auth';

export function LoginClient() {
  const router = useRouter();
  const { login, register, status, user } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'register') {
        await register(email, password);
      } else {
        await login(email, password);
      }
      router.push('/sessions');
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : '로그인 실패');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card">
      <div className="tabList" role="tablist">
        <button
          aria-selected={mode === 'login'}
          className={mode === 'login' ? 'button' : 'button buttonSecondary'}
          onClick={() => setMode('login')}
          role="tab"
          type="button"
        >
          로그인
        </button>
        <button
          aria-selected={mode === 'register'}
          className={mode === 'register' ? 'button' : 'button buttonSecondary'}
          onClick={() => setMode('register')}
          role="tab"
          type="button"
        >
          회원가입
        </button>
      </div>
      <h1>{mode === 'register' ? '회원가입' : '로그인'}</h1>
      {status === 'authenticated' && user !== null ? (
        <p className="muted">현재 로그인: {user.email}</p>
      ) : null}
      <form className="form" onSubmit={(event) => void handleSubmit(event)}>
        <label>
          이메일
          <input
            className="input"
            onChange={(event) => setEmail(event.target.value)}
            required
            type="email"
            value={email}
          />
        </label>
        <label>
          비밀번호
          <input
            className="input"
            onChange={(event) => setPassword(event.target.value)}
            required
            minLength={8}
            type="password"
            value={password}
          />
        </label>
        {error !== null ? <p className="error">{error}</p> : null}
        <button className="button" disabled={submitting} type="submit">
          {submitting
            ? mode === 'register'
              ? '가입 중...'
              : '로그인 중...'
            : mode === 'register'
              ? '가입하고 시작하기'
              : '로그인'}
        </button>
      </form>
    </section>
  );
}
