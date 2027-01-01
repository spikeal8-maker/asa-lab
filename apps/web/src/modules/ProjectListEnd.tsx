import { useEffect, useRef } from 'react';

/** A reachable, announced end of the list. Re-observe after each page so a
 * short page also fills a large viewport. Never retry a failure on scroll. */
export function ProjectListEnd({
  loading,
  error,
  onNext,
}: {
  loading: boolean;
  error?: string | undefined;
  onNext: () => void;
}) {
  const marker = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = marker.current;
    if (!node || loading || error) return;
    if (typeof IntersectionObserver !== 'undefined') {
      let active = true;
      const observer = new IntersectionObserver(
        (entries) => {
          if (active && entries.some((entry) => entry.isIntersecting)) {
            active = false;
            observer.disconnect();
            onNext();
          }
        },
        { rootMargin: '0px 0px 400px' },
      );
      observer.observe(node);
      return () => {
        active = false;
        observer.disconnect();
      };
    }
    const check = () => {
      if (node.getBoundingClientRect().top <= window.innerHeight + 400) onNext();
    };
    check();
    window.addEventListener('scroll', check, { passive: true });
    window.addEventListener('resize', check);
    return () => {
      window.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
    };
  }, [loading, error, onNext]);
  return (
    <div ref={marker} className="project-list-end" role={error ? 'alert' : 'status'}>
      {error ? (
        <>
          {error}{' '}
          <button type="button" className="btn-secondary" onClick={onNext}>
            Повторить
          </button>
        </>
      ) : loading ? (
        'Загрузка…'
      ) : null}
    </div>
  );
}
