'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

import { apiFetch } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import type { SessionResponse } from '../../lib/types';

export function SessionsClient() {
  const searchParams = useSearchParams();
  const selectedId = searchParams.get('id');
  const { status, user } = useAuth();
  const { data, error, isLoading } = useQuery({
    enabled: status === 'authenticated' && user !== null,
    queryFn: () => apiFetch<SessionResponse[]>('/v1/sessions'),
    queryKey: ['sessions', user?.id],
  });
  const selected = data?.find((session) => session.id === selectedId) ?? null;

  if (status === 'loading' || isLoading) {
    return <div className="placeholder">세션을 불러오는 중...</div>;
  }

  if (status === 'unauthenticated') {
    return <div className="placeholder">로그인이 필요합니다.</div>;
  }

  if (error instanceof Error) {
    return <div className="placeholder error">{error.message}</div>;
  }

  return (
    <section className="grid">
      <div className="card">
        <h1>세션 목록</h1>
        {data === undefined || data.length === 0 ? (
          <p className="muted">아직 분석된 세션이 없습니다.</p>
        ) : (
          <ul className="sessionList">
            {data.map((session) => (
              <li key={session.id}>
                <Link href={`/sessions?id=${session.id}`}>
                  {new Date(session.createdAt).toLocaleString()} · {session.status}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="card">
        <h2>세션 상세</h2>
        {selected === null ? (
          <p className="muted">왼쪽 목록에서 세션을 선택하세요.</p>
        ) : (
          <dl>
            <dt>세션 ID</dt>
            <dd>{selected.id}</dd>
            <dt>분석 버전</dt>
            <dd>{selected.metric?.analyzerVersion ?? '-'}</dd>
            <dt>Pitch stability</dt>
            <dd>{selected.metric?.pitchStabilityCents ?? '-'}</dd>
            <dt>Dynamic range</dt>
            <dd>{selected.metric?.dynamicRangeSt ?? '-'}</dd>
          </dl>
        )}
      </div>
    </section>
  );
}
