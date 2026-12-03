/**
 * AiNoticeSheet - a bottom sheet that slides up once per visit after the
 * intro, says the AI can make mistakes, and slides back down on tap.
 * No gate, no checkbox. Only transform/opacity animate (cheap on weak phones).
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLanguage } from '../../../hooks/useLanguage';

const SEEN_KEY = 'ai_notice_seen';
const seen = () => { try { return sessionStorage.getItem(SEEN_KEY) === '1'; } catch { return false; } };
const markSeen = () => { try { sessionStorage.setItem(SEEN_KEY, '1'); } catch { /* storage blocked */ } };

type Phase = 'idle' | 'enter' | 'open' | 'leave';

export default function AiNoticeSheet({ active, delayMs = 900 }: { active: boolean; delayMs?: number }) {
  const { t, isRTL } = useLanguage();
  const [phase, setPhase] = useState<Phase>('idle');
  const timers = useRef<number[]>([]);
  const later = (fn: () => void, ms: number) => { timers.current.push(window.setTimeout(fn, ms)); };

  useEffect(() => {
    if (!active || seen()) return;
    markSeen();
    later(() => {
      setPhase('enter');
      // Two frames: the sheet must paint off-screen before it transitions in.
      requestAnimationFrame(() => requestAnimationFrame(() => setPhase('open')));
    }, delayMs);
    return () => { timers.current.forEach(clearTimeout); timers.current = []; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const close = useCallback(() => {
    setPhase(p => (p === 'open' || p === 'enter' ? 'leave' : p));
    later(() => setPhase('idle'), 560);
  }, []);

  if (phase === 'idle') return null;
  const shown = phase === 'open';
  return (
    <div className={`ai-notice ${shown ? 'is-open' : ''}`} dir={isRTL ? 'rtl' : 'ltr'} onClick={close} role="dialog" aria-label={t('aiNotice.title')}>
      <div className="ai-notice-scrim" />
      <div className="ai-notice-sheet">
        <div className="ai-notice-grab" aria-hidden />
        <h2 className="ai-notice-title">{t('aiNotice.title')}</h2>
        <p className="ai-notice-body">{t('disclaimerPopup.body')}</p>
        <div className="ai-notice-hint">{t('aiNotice.hint')}</div>
      </div>
    </div>
  );
}
