/** The referee engine (מנוע השופט): orchestrates one ask end to end -
 *  system prompt + owner corrections, rulebook/user file parts, then the
 *  model chain over the key pool with stall watchdog, URL/inline fallback
 *  and streaming. Key pool lives in ./keyPool, file handling in
 *  ./fileParts, prompts in ./refereePrompts. */
import { db } from '../../../lib/firebase/firestore';
import { countPdfPages } from '../rulebook/pdfRendering';
import { classifyFailure, errorText } from './retryPolicy';
import { runModelChain, type AttemptReport } from './modelChain';
import { buildHistory, toInteractionInput, type HistoryMessage as ChatHistoryMessage, type LegacyPart } from './conversation';
import { activeSeason, buildQuestionText } from './requestPlan';
import { describeRequestFile, imageLabel, pdfLabel, textRulebookLabel } from './filePlan';
import { runModel } from './modelRunner';
import { RulebookIncompleteError } from '../rulebook/completeness';
import { translateFor } from '../../../locales/index.ts';
import { ASK_ABORTED, failureResult } from './askContract';
import { ensureKeysLoaded, getAllApiKeys, keyHealthFor, randomStart } from './keyPool';
import { appendImagePart, appendPdfPart, fetchBlob, getInlineBlob, resolveR2Url, type RequestFile, type UserFile } from './fileParts';

// --- Configuration ---
const MODEL_MAX_OUTPUT_TOKENS = 65536;

type RulebookFile = { name: string; url: string };
type ModelChainEntry = { name: string; kind: 'interactions' | 'generateContent'; config: Record<string, unknown> };

// thinking_summaries streams short thought events while the model thinks.
// Without them the connection sits silent for 10-40s, and phone networks
// and proxies drop idle connections (measured: an idle stream was cut at
// ~11s), which showed up as "network error" and a wasted attempt. The
// summaries are not shown in the answer (only text deltas are collected).
const LIVE_EVENTS = (() => { try { return localStorage.getItem('referee_page_urls') !== '0'; } catch { return false; } })();
const SUMMARIES = LIVE_EVENTS ? { thinking_summaries: 'auto' } : {};
const INTERACTION_CONFIG = { max_output_tokens: MODEL_MAX_OUTPUT_TOKENS, thinking_level: 'high', ...SUMMARIES };
// The owner's primary models run with medium thinking (his AI Studio
// config). The Interactions API only accepts the snake_case field name.
const PRIMARY_INTERACTION_CONFIG = { max_output_tokens: MODEL_MAX_OUTPUT_TOKENS, thinking_level: 'medium', ...SUMMARIES };
// Primary model runs with low thinking (Yuval's call 2026-12-03: fast
// answers over deep reasoning) and no tools/grounding.
const LOW_THINKING_INTERACTION_CONFIG = { max_output_tokens: MODEL_MAX_OUTPUT_TOKENS, thinking_level: 'low', ...SUMMARIES };
const MODEL_CHAIN: ModelChainEntry[] = [
  // Gemini 3.8 Flash reads the rule book PDF directly (no page-image
  // pipeline); it has a free tier, so the key pool works.
  { name: 'gemini-3.8-flash', kind: 'interactions', config: LOW_THINKING_INTERACTION_CONFIG },
  { name: 'gemini-3.6-flash', kind: 'interactions', config: INTERACTION_CONFIG },
  { name: 'gemini-3.7-flash', kind: 'interactions', config: PRIMARY_INTERACTION_CONFIG },
  { name: 'gemini-3.5-flash', kind: 'interactions', config: INTERACTION_CONFIG },
  // gemini-3.1-pro-preview removed: it has no free tier (every free key
  // answers 429 "limit: 0"), so it only added failed requests.
  { name: 'gemini-3.5-flash-lite', kind: 'generateContent', config: { thinkingConfig: { thinkingLevel: 'HIGH' }, mediaResolution: 'MEDIA_RESOLUTION_HIGH' } },
];

/** Session flag: false once Google failed to fetch the rule book page URLs.
 *  URL mode:
 *  on by default; ?fast=0 turns it off in a browser. */
let pageUrlsWork = (() => { try { return localStorage.getItem('referee_page_urls') !== '0'; } catch { return false; } })();
/** Errors that mean Google could not fetch a URL part (not overload/quota). */
function isUrlFetchError(error: unknown): boolean {
  const lower = errorText(error).toLowerCase();
  return /url_retrieval|retriev|fetch the (file|url|content)|unsupported (uri|url)|invalid (uri|url)|file_uri|cannot access|could not access/.test(lower);
}

/** Stall watchdog for one attempt: no stream event at all within this long. */
const STALL_FIRST_EVENT_MS = 75_000;
const STALL_BETWEEN_EVENTS_MS = 45_000;

/** Last attempts (model, outcome, duration - never a key), readable from the
 *  console as window.__refereeAttempts to diagnose slow answers on a device. */
function recordAttempt(report: AttemptReport): void {
  try {
    const host = globalThis as unknown as { __refereeAttempts?: Array<AttemptReport & { at: string }> };
    const list = host.__refereeAttempts ?? (host.__refereeAttempts = []);
    list.push({ ...report, at: new Date().toISOString() });
    if (list.length > 40) list.splice(0, list.length - 40);
  } catch { /* diagnostics only */ }
}


// --- Referee corrections ---
let REFEREE_CORRECTIONS: string | null = null;

async function getRefereeCorrections(): Promise<string> {
  if (REFEREE_CORRECTIONS !== null) return REFEREE_CORRECTIONS;
  try {
    const { doc, getDoc } = await import('firebase/firestore');
    const docSnap = await getDoc(doc(db, "app_config", "corrections"));
    REFEREE_CORRECTIONS = docSnap.exists() ? String(docSnap.data().text || '') : '';
  } catch (err) {
    console.error("Error fetching referee corrections:", err);
    REFEREE_CORRECTIONS = '';
  }
  return REFEREE_CORRECTIONS;
}

export function invalidateCorrectionsCache(): void {
  REFEREE_CORRECTIONS = null;
}

// --- Core AI logic ---
export const RefereeEngine = {
  /**
   * Ask the virtual referee. Result contract: see ai/askContract.ts -
   * resolves ASK_ABORTED when aborted, otherwise user-visible text
   * (answers and honest Hebrew failure messages alike); never rejects for
   * expected failures.
   */
  async askRulebook(
    question: string,
    history: ChatHistoryMessage[],
    rulebookFiles: RulebookFile[] = [],
    seasonName: string = "SUBMERGED",
    userFiles?: UserFile[],
    onChunk?: (text: string) => void,
    language: string = 'he',
    signal?: AbortSignal,
    onStreamReset?: () => void
  ) {
    try {
      console.log("Processing FLL Query directly on the client-side...");
      const [{ GoogleGenAI }, { buildSystemPrompt, addCorrections, COGNITIVE_PROMPT, ANSWER_PROMPT }] = await Promise.all([
        import('@google/genai'),
        import('./refereePrompts'),
      ]);

      const allFiles: RequestFile[] = [
        ...(rulebookFiles || []).map(file => ({ url: file.url, key: file.name, isRulebook: true })),
        ...(userFiles || []).map(file => ({ ...file, isRulebook: false })),
      ];
      const contents = buildHistory(history);
      const currentParts: LegacyPart[] = [];

      let activeSystemPrompt = buildSystemPrompt(language, activeSeason(seasonName));

      // Owner corrections override every other instruction.
      const correctionsText = (await getRefereeCorrections()).trim();
      if (correctionsText) activeSystemPrompt = addCorrections(activeSystemPrompt, correctionsText);

      await ensureKeysLoaded();

      let globalFileIndex = 1;

      // Label every file so the model can separate rules, updates and user photos.
      const pagePrefixText = (fileName: string, isUserPhoto: boolean, pageIndex?: number) =>
        imageLabel(globalFileIndex++, fileName, isUserPhoto, pageIndex);
      const pdfPrefixText = (fileName: string, isUserPhoto: boolean) =>
        pdfLabel(globalFileIndex++, fileName, isUserPhoto);

      let attachedRulebookFiles = 0;
      if (allFiles.length) {
        currentParts.push({ text: `Below are all the rulebook documents and user photos loaded into your context.
They are structured in sequence:
1. RULEBOOK DOCUMENTS (official rules of FLL, as PDF files)
2. USER PHOTO (the photo of the field/robot that you must judge)

VERY IMPORTANT INSTRUCTION FOR IDENTIFICATION:
- Official rulebook documents are prefixed with '--- RULEBOOK FILE ... ---' (or '--- RULEBOOK PAGE ... ---' for single images). Do NOT judge these as the user's query! Use them ONLY as a dictionary of rules.
- The actual user's photo to be judged is prefixed with '--- USER PHOTO ... ---'. It shows a robot or the field state that the user is asking about. You MUST look at the USER PHOTO to identify which mission or game state the user is asking about!
\n\n` });
        
        for (const file of allFiles) {
          if (signal?.aborted) return ASK_ABORTED;
          const { fileName, isPdf, isText, isUserPhoto, isR2Rulebook } = describeRequestFile(file);

          if (isPdf) {
            // PDFs go to the model as the PDF itself (Gemini 4 Hydrogen reads
            // PDFs natively): no page-image rendering, no per-page downloads.
            if (isR2Rulebook) {
              const fetched = await fetchBlob(file.url, signal);
              if (signal?.aborted) return ASK_ABORTED;
              if (!fetched) throw new RulebookIncompleteError({ file: fileName, code: 'source-fetch', detail: 'The source PDF could not be fetched.' });
              try {
                const pageCount = await countPdfPages(fetched.data);
                if (!Number.isInteger(pageCount) || pageCount < 1) throw new Error(`Invalid page count ${pageCount}`);
                console.log(`Attaching ${fileName} as a PDF document (${pageCount} pages)...`);
              } catch (error) {
                throw new RulebookIncompleteError({ file: fileName, code: 'invalid-pdf', detail: error instanceof Error ? error.message : String(error) });
              }
              await appendPdfPart(currentParts, pdfPrefixText(fileName, isUserPhoto), fetched.data, resolveR2Url(file.url));
              attachedRulebookFiles++;
            } else {
              const pdfBlob = await getInlineBlob(file, signal) || (await fetchBlob(file.url, signal))?.data;
              if (signal?.aborted) return ASK_ABORTED;

              if (pdfBlob) {
                const publicUrl = file.url && /^https?:\/\//.test(file.url) ? resolveR2Url(file.url) : undefined;
                await appendPdfPart(currentParts, pdfPrefixText(fileName, isUserPhoto), pdfBlob, publicUrl);
                console.log(`Attached PDF document directly: ${fileName}`);
                if (file.isRulebook) attachedRulebookFiles++;
              }
            }
          } else if (isText) {
            const textBlob = await getInlineBlob(file, signal) || (await fetchBlob(file.url, signal))?.data;
            if (signal?.aborted) return ASK_ABORTED;
            if (!textBlob) throw new RulebookIncompleteError({ file: fileName, code: 'source-fetch', detail: 'The text rulebook could not be fetched.' });
            const text = await textBlob.text();
            if (!text.trim()) throw new RulebookIncompleteError({ file: fileName, code: 'empty-text', detail: 'The text rulebook is empty.' });
            currentParts.push({ text: textRulebookLabel(fileName, text) });
            if (file.isRulebook) attachedRulebookFiles++;
          } else {
            let mimeType = 'image/jpeg';
            let blobToUpload: Blob | File | null = null;

            if (file.actualFile) {
              mimeType = file.actualFile.type || mimeType;
              blobToUpload = file.actualFile;
            } else if (file.base64) {
              mimeType = file.base64.split(';base64,')[0].split(':')[1] || mimeType;
            } else if (file.url && file.url.startsWith('data:')) {
              mimeType = file.url.split(';base64,')[0].split(':')[1];
            }

            const inlineBlob = await getInlineBlob(file, signal);
            if (signal?.aborted) return ASK_ABORTED;
            if (inlineBlob) {
              blobToUpload = inlineBlob;
            } else if (file.url) {
              const fetched = await fetchBlob(file.url, signal);
              if (signal?.aborted) return ASK_ABORTED;
              if (fetched) {
                mimeType = fetched.mimeType;
                blobToUpload = fetched.data;
              }
            }

            if (blobToUpload) {
              await appendImagePart(currentParts, pagePrefixText(fileName, isUserPhoto), blobToUpload, mimeType);
              if (file.isRulebook) attachedRulebookFiles++;
            }
          }
        }
        currentParts.push({ text: "\n--- END OF FILES ---\n\n" });
      }

      const hasUserFiles = Boolean(userFiles?.length);
      const expectedRulebook = (rulebookFiles || []).length;
      if (expectedRulebook > 0 && attachedRulebookFiles === 0 && !hasUserFiles) {
        return translateFor(language, 'chat.rulebookPagesFailed');
      }
      const modifiedQuestion = buildQuestionText(question, hasUserFiles, COGNITIVE_PROMPT + ANSWER_PROMPT);

      currentParts.push({ text: modifiedQuestion });

      if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
        contents[contents.length - 1].parts.push(...currentParts);
      } else {
        contents.push({
          role: 'user',
          parts: currentParts
        });
      }

      // The rule book PDF goes by public URL (Google fetches it; the phone
      // uploads a link instead of the whole document). The inline copy is
      // the fallback if Google can't fetch the link.
      const inlineInput = toInteractionInput(contents);
      const urlInput = toInteractionInput(contents, { preferUri: true });
      const hasUrlParts = JSON.stringify(urlInput) !== JSON.stringify(inlineInput);
      const effectiveChain = MODEL_CHAIN;

      const callModel = (client: any, model: ModelChainEntry, input: Parameters<typeof runModel>[0]['input'], stream: boolean, onText: ((text: string) => void) | undefined, attemptSignal: AbortSignal, onActivity: () => void) =>
        runModel({ client, model, input, systemInstruction: activeSystemPrompt, stream, signal: attemptSignal, onText, onActivity });


      let responseText = '';
      const allKeys = await getAllApiKeys();
      // True once any attempt has streamed final-answer chunks into the UI.
      let streamedBubbleLive = false;

      // One call per question: the answer streams straight from the first
      // request (the old draft -> critique -> final passes tripled the
      // requests per question). Keys start at a random pool position.
      const outcome = await runModelChain({
        models: effectiveChain,
        keys: allKeys,
        health: keyHealthFor(allKeys),
        modelId: entry => entry.name,
        rotationIndex: randomStart(allKeys.length),
        signal,
        onAttempt: recordAttempt,
        attempt: async (key, modelEntry) => {
          const client = new GoogleGenAI({ apiKey: key });
          // A retried attempt restarts the answer from zero: the caller
          // drops the partial bubble the failed attempt streamed, so a
          // stale half-finished think block is never concatenated into
          // the fresh answer.
          let attemptStreamed = false;
          // Stall watchdog: a request that sends nothing at all (not even
          // thinking events) for too long is dropped and the chain moves
          // on, instead of hanging the question. The user's Stop still
          // aborts through the parent signal.
          const attemptController = new AbortController();
          const onParentAbort = () => attemptController.abort();
          signal?.addEventListener('abort', onParentAbort, { once: true });
          let stalled = false;
          let watchdog: ReturnType<typeof setTimeout> | undefined;
          const arm = (ms: number) => {
            clearTimeout(watchdog);
            watchdog = setTimeout(() => { stalled = true; attemptController.abort(); }, ms);
          };
          arm(STALL_FIRST_EVENT_MS);
          let answer: string;
          const onText = (chunk: string) => {
            if (!attemptStreamed) {
              attemptStreamed = true;
              if (streamedBubbleLive) onStreamReset?.();
            }
            streamedBubbleLive = true;
            onChunk?.(chunk);
          };
          const onActivity = () => arm(STALL_BETWEEN_EVENTS_MS);
          try {
            if (hasUrlParts && pageUrlsWork) {
              try {
                answer = await callModel(client, modelEntry, urlInput, true, onText, attemptController.signal, onActivity);
              } catch (error) {
                if (!(isUrlFetchError(error) || classifyFailure(error).kind === 'request') || signal?.aborted || stalled) throw error;
                // Google couldn't fetch the page links: send the bytes for
                // the rest of this session.
                console.warn('[referee] page URLs rejected, falling back to inline pages:', errorText(error).slice(0, 200));
                pageUrlsWork = false;
                arm(STALL_FIRST_EVENT_MS);
                answer = await callModel(client, modelEntry, inlineInput, true, onText, attemptController.signal, onActivity);
              }
            } else {
              answer = await callModel(client, modelEntry, inlineInput, true, onText, attemptController.signal, onActivity);
            }
          } catch (error) {
            if (stalled && !signal?.aborted) throw new Error('504 stream stalled');
            throw error;
          } finally {
            clearTimeout(watchdog);
            signal?.removeEventListener('abort', onParentAbort);
          }
          if (stalled && !signal?.aborted) throw new Error('504 stream stalled');
          if (!answer.trim()) throw new Error('503 empty model answer');
          responseText = answer;
          return true;
        },
      });

      // An abort landing mid-stream unwinds the stream early with partial
      // text; the contract still resolves ASK_ABORTED so the partial answer
      // is never counted or logged.
      if (signal?.aborted || outcome.status === 'aborted') return ASK_ABORTED;
      if (!responseText) {
        throw new Error(outcome.status === 'exhausted' && outcome.lastFailureKind === 'quota' ? '429 RESOURCE_EXHAUSTED: all keys cooling down' : 'All models and API keys were exhausted without a successful answer.');
      }

      return responseText;

    } catch (error: unknown) {
      if (signal?.aborted) return ASK_ABORTED;
      if (error instanceof RulebookIncompleteError) {
        console.error('Active rulebook completeness check failed:', error.diagnostic);
        return failureResult(translateFor(language, 'chat.rulebookIncomplete'));
      }
      const errMsg = errorText(error);
      const is429 = errMsg.includes("429") || errMsg.includes("Too Many Requests") || errMsg.includes("quota");
      if (is429) {
        console.warn("[referee] quota exceeded on every key/model:", errMsg.substring(0, 300));
        return failureResult(translateFor(language, 'chat.serviceBusy'));
      }
      console.error("[referee] ask failed:", errMsg.substring(0, 500), error);
      return failureResult(translateFor(language, 'chat.serviceTemporaryFailure'));
    }
  }
};
