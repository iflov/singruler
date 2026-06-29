'use client';

import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';

import { useAuth } from '../../lib/auth';

export function LoginClient() {
  const router = useRouter();
  const { login, status, user } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(email, password);
      router.push('/trends');
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : '로그인 실패');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card">
      <h1>로그인</h1>
      {status === 'authenticated' && user !== null ? (
        <p className="muted">현재 로그인: {user.email}</p>
      ) : null}
      <form className="form" onSubmit={handleSubmit}>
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
            type="password"
            value={password}
          />
        </label>
        {error !== null ? <p className="error">{error}</p> : null}
        <button className="button" disabled={submitting} type="submit">
          {submitting ? '로그인 중...' : '로그인'}
        </button>
        <p className="muted">Google 로그인 버튼은 Week3 OAuth 슬라이스에서 추가합니다.</p>
      </form>
    </section>
  );
}
