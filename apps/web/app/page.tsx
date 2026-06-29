import Link from 'next/link';

export default function HomePage() {
  return (
    <section className="card">
      <p className="muted">Week 2 preview</p>
      <h1>내 코인노래방 녹음 지표 추세</h1>
      <p>분석된 세션 목록과 pYIN 기반 지표 추세를 확인합니다.</p>
      <div className="navLinks">
        <Link className="button" href="/login">
          로그인
        </Link>
        <Link className="button buttonSecondary" href="/trends">
          추세 보기
        </Link>
      </div>
    </section>
  );
}
