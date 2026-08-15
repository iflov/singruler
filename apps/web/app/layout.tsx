import './globals.css';

import Link from 'next/link';
import type { ReactNode } from 'react';

import { Providers } from './providers';

export const metadata = {
  description: 'SingRuler vocal trend dashboard',
  title: 'SingRuler',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="ko">
      <body>
        <Providers>
          <main className="shell">
            <nav className="nav">
              <Link href="/">SingRuler</Link>
              <div className="navLinks">
                <Link href="/login">로그인</Link>
                <Link href="/sessions">세션</Link>
                <Link href="/trends">추세</Link>
              </div>
            </nav>
            {children}
          </main>
        </Providers>
      </body>
    </html>
  );
}
