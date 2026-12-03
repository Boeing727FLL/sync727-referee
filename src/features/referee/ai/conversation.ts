export type HistoryMessage = { role: 'user' | 'model'; text: string; files?: unknown[] };
export type LegacyPart = { text?: string; inlineData?: { data: string; mimeType?: string }; fileData?: { fileUri: string; mimeType?: string } };
type LegacyMessage = { role: 'user' | 'model'; parts: LegacyPart[] };
export type InteractionPart =
  | { type: 'text'; text: string }
  | { type: 'image'; data?: string; uri?: string; mime_type?: string; resolution?: 'high' | 'ultra_high' }
  | { type: 'document'; data?: string; uri?: string; mime_type?: string };
export type InteractionStep = { type: 'user_input' | 'model_output'; content: InteractionPart[] };

const HISTORICAL_IMAGE_NOTE = '\n[הערת מערכת: המשתמש צירף תמונה בהודעה זו. התמונה ההיא כבר לא מוצגת לך, ולכן אל תשליך מהתשובה שלך עליה לתמונות עתידיות שיועלו].';

export function buildHistory(history: HistoryMessage[]): LegacyMessage[] {
  const contents: LegacyMessage[] = [];
  for (const message of history) {
    const role = message.role === 'user' ? 'user' : 'model';
    if (!contents.length && role === 'model') continue;
    const text = (message.text || ' ') + (role === 'user' && message.files?.length ? HISTORICAL_IMAGE_NOTE : '');
    const previous = contents[contents.length - 1];
    if (previous?.role === role) previous.parts.push({ text: `\n\n${text}` });
    else contents.push({ role, parts: [{ text }] });
  }
  return contents;
}

export type InteractionInputOptions = {
  /** Send parts that carry both bytes and a public URL by URL: the model fetches
   *  the file itself, so the phone doesn't upload the rule book pages. */
  preferUri?: boolean;
};

export function toInteractionParts(part: LegacyPart, options: InteractionInputOptions = {}): InteractionPart[] {
  // PDFs and other non-image files go as document parts; images keep the
  // ultra_high resolution hint. A part carrying both bytes and a public URL
  // goes by URL in preferUri mode so the phone uploads only a link.
  const inlineMime = part.inlineData?.mimeType || 'image/jpeg';
  const fileMime = part.fileData?.mimeType || 'image/jpeg';
  const isDocument = (mime: string) => !mime.startsWith('image/');
  if (options.preferUri && part.fileData) {
    return [isDocument(fileMime)
      ? { type: 'document', uri: part.fileData.fileUri, mime_type: fileMime }
      : { type: 'image', uri: part.fileData.fileUri, mime_type: fileMime, resolution: 'ultra_high' }];
  }
  if (part.inlineData) {
    return [isDocument(inlineMime)
      ? { type: 'document', data: part.inlineData.data, mime_type: inlineMime }
      : { type: 'image', data: part.inlineData.data, mime_type: inlineMime, resolution: 'ultra_high' }];
  }
  if (part.fileData) {
    return [isDocument(fileMime)
      ? { type: 'document', uri: part.fileData.fileUri, mime_type: fileMime }
      : { type: 'image', uri: part.fileData.fileUri, mime_type: fileMime, resolution: 'ultra_high' }];
  }
  const text = (part.text ?? '').trim();
  return text ? [{ type: 'text', text: part.text ?? '' }] : [];
}

export function toInteractionInput(messages: LegacyMessage[], options: InteractionInputOptions = {}): InteractionStep[] {
  return messages.map(message => ({ type: message.role === 'model' ? 'model_output' : 'user_input', content: message.parts.flatMap(part => toInteractionParts(part, options)) }));
}

export function stepsToContents(steps: InteractionStep[]): LegacyMessage[] {
  return steps.map(step => ({
    role: step.type === 'model_output' ? 'model' : 'user',
    parts: step.content.map(part => {
      if (part.type === 'text') return { text: part.text };
      const mimeType = part.mime_type || (part.type === 'document' ? 'application/pdf' : 'image/jpeg');
      return part.uri && !part.data
        ? { fileData: { fileUri: part.uri, mimeType } }
        : { inlineData: { data: part.data || '', mimeType } };
    }),
  }));
}

