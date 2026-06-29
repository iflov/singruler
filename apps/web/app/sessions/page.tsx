import { Suspense } from 'react';

import { SessionsClient } from './SessionsClient';

export default function SessionsPage() {
  return (
    <Suspense fallback={<div className="placeholder">세션을 불러오는 중...</div>}>
      <SessionsClient />
    </Suspense>
  );
}
