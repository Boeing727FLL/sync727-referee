/**
 * Entry flow state machine: intro -> chat.
 *
 * The page used to track this with five booleans (showIntro, chatStarted,
 * showDisclaimer, pendingEnterChat, typewriterReady) whose combinations
 * could contradict (e.g. intro and disclaimer both visible). The stage
 * plus two flags here are the single source of truth.
 */

export type EntryStage =
  /** The intro takeover is up; the chat sits behind it, not started. */
  | 'intro'
  /** The chat is live and the typewriter may run. */
  | 'chat';

export interface EntryState {
  stage: EntryStage;
  /** Arrived via ?enter=chat: the URL still needs cleaning on confirm. */
  pendingEnterChat: boolean;
  /** The chat is open, so the typewriter may run. */
  typewriterReady: boolean;
}

/** First paint: ?enter=chat + saved session lands directly in the chat. */
export function initialEntryState(autoEnter: boolean): EntryState {
  return autoEnter
    ? { stage: 'chat', pendingEnterChat: false, typewriterReady: true }
    : { stage: 'intro', pendingEnterChat: false, typewriterReady: false };
}

/**
 * The intro CTA: a live session goes straight to the chat; everyone else is
 * routed to the login page (navigation is the caller's side effect).
 */
export function introContinue(state: EntryState, sessionAlive: boolean): { next: EntryState; navigateToLogin: boolean } {
  if (state.stage !== 'intro') return { next: state, navigateToLogin: false };
  if (!sessionAlive) return { next: state, navigateToLogin: true };
  return { next: { stage: 'chat', pendingEnterChat: false, typewriterReady: true }, navigateToLogin: false };
}

/** The landing walked intro -> login itself and mounts the
 *  chat directly live (embedded same-page flow): no intro,
 *  typewriter allowed from the first frame. */
export function enteredChatState(): EntryState {
  return { stage: 'chat', pendingEnterChat: false, typewriterReady: true };
}

/** Sign-out / kick / account deletion: everything back to a fresh intro. */
export function exitToIntro(): EntryState {
  return { stage: 'intro', pendingEnterChat: false, typewriterReady: false };
}

/** ?enter=chat arriving while mounted with a live session. */
export function enterFromUrl(state: EntryState): EntryState {
  return { ...state, stage: 'chat', pendingEnterChat: false, typewriterReady: true };
}

// ---- Derived view booleans (what the render tree reads) --------------------

export const showIntro = (s: EntryState) => s.stage === 'intro';
export const chatStarted = (s: EntryState) => s.stage !== 'intro';
