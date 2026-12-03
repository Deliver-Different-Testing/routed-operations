// Endpoint paths: change to the app's backend routes.
const STATUS_URL = '/api/assistant/status';
const CHAT_URL = '/api/assistant/messages';

// The server's CSRF check wants X-Requested-With on every state-changing request, and the session is the Hub cookie.
const SESSION_HEADERS = { 'X-Requested-With': 'XMLHttpRequest' };

export interface KbSource {
  articleId: string;
  title: string;
  isFaq: boolean;
}

export interface AiChatRequest {
  messages: { role: string; content: string }[];
  pageContext?: string | null;
}

export interface StreamEvent {
  type: 'text_delta' | 'reset' | 'tool_use' | 'status' | 'done' | 'error';
  text?: string | null;
  toolName?: string | null;
  error?: string | null;
  sources?: KbSource[] | null;
}

/** False when the chat is switched off or the status call fails, so the widget stays hidden. */
export async function getAssistantEnabled(): Promise<boolean> {
  try {
    const response = await fetch(STATUS_URL, { credentials: 'include', headers: SESSION_HEADERS });
    return response.ok && ((await response.json()) as { enabled?: boolean }).enabled === true;
  } catch {
    return false;
  }
}

/** The server's `{ error }` body when it failed before streaming; the rate limiter's own 429 has no body. */
async function readErrorReason(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { error?: unknown };
    return typeof body.error === 'string' && body.error ? body.error : null;
  } catch {
    return null;
  }
}

/** Posts one chat turn and yields the server-sent events until `done` or `error`. */
export async function* streamChat(request: AiChatRequest, signal: AbortSignal): AsyncGenerator<StreamEvent> {
  let response: Response;
  try {
    response = await fetch(CHAT_URL, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json', ...SESSION_HEADERS },
      body: JSON.stringify(request),
      signal,
    });
  } catch {
    if (signal.aborted) return;
    yield { type: 'error', error: "Couldn't reach the assistant. Check your connection and try again." };
    return;
  }

  if (!response.ok) {
    const fallback =
      response.status === 429 ? 'Too many questions in a row. Wait a moment, then try again.' : "Couldn't reach the assistant. Please try again.";
    yield { type: 'error', error: (await readErrorReason(response)) ?? fallback };
    return;
  }

  const reader = response.body?.getReader();
  if (!reader) {
    yield { type: 'error', error: "Couldn't reach the assistant. Please try again." };
    return;
  }

  const decoder = new TextDecoder();
  let buffer = '';

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data: ')) continue;

        let event: StreamEvent;
        try {
          event = JSON.parse(trimmed.slice(6)) as StreamEvent;
        } catch {
          continue;
        }

        yield event;
        if (event.type === 'done' || event.type === 'error') return;
      }
    }
  } finally {
    reader.releaseLock();
  }
}
