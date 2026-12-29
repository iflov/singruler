import './globals.css';

import type { ReactNode } from 'react';

import { Navigation } from '../components/Navigation';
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
            <Navigation />
            {children}
          </main>
        </Providers>
      </body>
    </html>
  );
}
