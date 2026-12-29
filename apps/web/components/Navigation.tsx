'use client';

import Link from 'next/link';

import { useAuth } from '../lib/auth';

export function Navigation() {
  const { status, logout } = useAuth();
  return (
    <nav className="nav">
      <Link href="/">SingRuler</Link>
      <div className="navLinks">
        {status === 'authenticated' ? (
          <button
            className="navButton"
            onClick={() => void logout().catch(() => undefined)}
            type="button"
          >
            로그아웃
          </button>
        ) : (
          <Link href="/login">로그인</Link>
        )}
        <Link href="/sessions">세션</Link>
        <Link href="/trends">추세</Link>
      </div>
    </nav>
  );
}
