import Link from 'next/link';

export default function HomePage() {
  return (
    <section className="card">
      <p className="muted">SingRuler portfolio MVP</p>
      <h1>녹음을 객관 지표와 근거 있는 연습 피드백으로</h1>
      <p>
        직접 녹음한 음원을 업로드하면 pYIN 기반 지표와 약점 변화를 분석하고, 발성 KB
        출처가 붙은 피드백을 확인할 수 있습니다.
      </p>
      <div className="navLinks">
        <Link className="button" href="/login">
          회원가입 또는 로그인
        </Link>
        <Link className="button buttonSecondary" href="/sessions">
          분석 세션 보기
        </Link>
      </div>
    </section>
  );
}
