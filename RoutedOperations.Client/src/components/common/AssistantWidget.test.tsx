import { fireEvent, screen, waitFor } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it, vi } from 'vitest';
import { server } from '../../test/server';
import { renderWithProviders } from '../../test/renderWithProviders';
import AssistantWidget from './AssistantWidget';

const enabled = http.get('/api/assistant/status', () => HttpResponse.json({ enabled: true }));

const sse = (...events: object[]) =>
  new HttpResponse(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'Content-Type': 'text/event-stream' },
  });

async function ask(question: string) {
  fireEvent.click(await screen.findByRole('button', { name: 'Open Auto-mate assistant' }));
  fireEvent.change(await screen.findByRole('textbox', { name: 'Your question' }), { target: { value: question } });
  fireEvent.click(screen.getByRole('button', { name: 'Send' }));
}

describe('AssistantWidget', () => {
  it('stays hidden when the assistant is switched off', async () => {
    server.use(http.get('/api/assistant/status', () => HttpResponse.json({ enabled: false })));
    renderWithProviders(<AssistantWidget />);

    await waitFor(() => expect(screen.queryByRole('button', { name: 'Open Auto-mate assistant' })).not.toBeInTheDocument());
  });

  it('shows the brand Auto-mate logo on a surface launcher', async () => {
    server.use(enabled);
    renderWithProviders(<AssistantWidget />);

    const launcher = await screen.findByRole('button', { name: 'Open Auto-mate assistant' });
    expect(launcher).toHaveAttribute('data-variant', 'default');
    expect(launcher.querySelector('img')).toHaveAttribute('width', '44');
    expect(launcher.querySelector('svg')).toBeNull();
  });

  it('streams the answer and shows cited articles as badges', async () => {
    let body: unknown;
    let headers: Headers | undefined;
    server.use(
      enabled,
      http.post('/api/assistant/messages', async ({ request }) => {
        body = await request.json();
        headers = request.headers;
        return sse(
          { type: 'text_delta', text: 'Use your company email. ' },
          { type: 'text_delta', text: 'See Signing up for an account.' },
          { type: 'done', sources: [{ articleId: 'a1', title: 'Signing up for an account', isFaq: false }] },
        );
      }),
    );
    renderWithProviders(<AssistantWidget pageContext="Step 2 of 3: Contact details" />);

    await ask('Which email should I use?');

    // Retry as a unit: the Suspense fallback span is replaced by the rendered markdown, so a found node can detach.
    await waitFor(() =>
      expect(screen.getByText('Use your company email. See Signing up for an account.')).toBeInTheDocument(),
    );
    expect(await screen.findByText('Signing up for an account', { selector: '.mantine-Badge-label' })).toBeInTheDocument();
    expect(body).toEqual({
      messages: [{ role: 'user', content: 'Which email should I use?' }],
      pageContext: 'Step 2 of 3: Contact details',
    });
    // The server rejects a POST without this header (CSRF check).
    expect(headers?.get('X-Requested-With')).toBe('XMLHttpRequest');
  });

  it('sends a suggested question when one is clicked', async () => {
    let body: { messages: { content: string }[] } | undefined;
    server.use(
      enabled,
      http.post('/api/assistant/messages', async ({ request }) => {
        body = (await request.json()) as typeof body;
        return sse({ type: 'text_delta', text: 'No, you can add one later.' }, { type: 'done' });
      }),
    );
    renderWithProviders(<AssistantWidget />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open Auto-mate assistant' }));
    fireEvent.click(await screen.findByRole('button', { name: 'How does bulk import work?' }));

    expect(await screen.findByText('No, you can add one later.')).toBeInTheDocument();
    expect(body?.messages[0].content).toBe('How does bulk import work?');
  });

  it('shows no badges when the answer cites nothing', async () => {
    server.use(enabled, http.post('/api/assistant/messages', () => sse({ type: 'text_delta', text: 'Yes.' }, { type: 'done' })));
    renderWithProviders(<AssistantWidget />);

    await ask('Can I sign up today?');

    expect(await screen.findByText('Yes.')).toBeInTheDocument();
    expect(document.querySelector('.mantine-Badge-root')).toBeNull();
  });

  it('says what Auto-mate is doing until the answer starts, then clears it', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const frame = (e: object) => new TextEncoder().encode(`data: ${JSON.stringify(e)}

`);
    server.use(
      enabled,
      http.post('/api/assistant/messages', () =>
        new HttpResponse(
          new ReadableStream({
            async start(controller) {
              controller.enqueue(frame({ type: 'status', text: 'searching_kb' }));
              await gate;
              controller.enqueue(frame({ type: 'text_delta', text: 'Use your work email.' }));
              controller.enqueue(frame({ type: 'done' }));
              controller.close();
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    );
    renderWithProviders(<AssistantWidget />);

    await ask('Which email?');

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Searching help articles…'));
    release();
    expect(await screen.findByText('Use your work email.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  });

  it('never loads an image the answer asks for', async () => {
    server.use(
      enabled,
      http.post('/api/assistant/messages', () =>
        sse({ type: 'text_delta', text: 'Done. ![x](https://evil.example/?chat=secret)' }, { type: 'done' }),
      ),
    );
    renderWithProviders(<AssistantWidget />);

    await ask('Hello');

    expect(await screen.findByText(/Done\./)).toBeInTheDocument();
    expect(document.querySelector('img[src*="evil.example"]')).toBeNull();
  });

  it('keeps links to DFRNT sites and shows any other link as plain text', async () => {
    server.use(
      enabled,
      http.post('/api/assistant/messages', () =>
        sse(
          { type: 'text_delta', text: 'See [the guide](https://dfrntcrm.urgent.deliverdifferent.com/help/a1) ' },
          { type: 'text_delta', text: 'or [this page](https://evil.example/?chat=secret).' },
          { type: 'done' },
        ),
      ),
    );
    renderWithProviders(<AssistantWidget />);

    await ask('Hello');

    expect(await screen.findByRole('link', { name: 'the guide' })).toHaveAttribute(
      'href',
      'https://dfrntcrm.urgent.deliverdifferent.com/help/a1',
    );
    expect(screen.getByText(/or this page\./)).toBeInTheDocument();
    expect(document.querySelector('a[href*="evil.example"]')).toBeNull();
  });

  it('shows the server reason when a turn is refused', async () => {
    server.use(
      enabled,
      http.post('/api/assistant/messages', () => HttpResponse.json({ error: 'The assistant is busy right now.' }, { status: 429 })),
    );
    renderWithProviders(<AssistantWidget />);

    await ask('Hello');

    expect(await screen.findByRole('alert')).toHaveTextContent('The assistant is busy right now.');
  });

  it('shows an error when the connection drops mid-answer', async () => {
    const frame = (e: object) => new TextEncoder().encode(`data: ${JSON.stringify(e)}\n\n`);
    server.use(
      enabled,
      http.post('/api/assistant/messages', () =>
        new HttpResponse(
          new ReadableStream({
            start(controller) {
              controller.enqueue(frame({ type: 'text_delta', text: 'Half an ans' }));
              controller.error(new Error('network drop'));
            },
          }),
          { headers: { 'Content-Type': 'text/event-stream' } },
        ),
      ),
    );
    renderWithProviders(<AssistantWidget />);

    await ask('Hello');

    expect(await screen.findByRole('alert')).toHaveTextContent('The connection was lost');
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument();
  });

  it('keeps the chat on screen when scrollIntoView returns a promise, as newer Chrome does', async () => {
    const scroll = vi.spyOn(window.HTMLElement.prototype, 'scrollIntoView').mockImplementation(() => Promise.resolve());
    try {
      server.use(enabled, http.post('/api/assistant/messages', () => sse({ type: 'text_delta', text: 'First answer.' }, { type: 'done' })));
      renderWithProviders(<AssistantWidget />);

      await ask('Hello');

      expect(await screen.findByText('First answer.')).toBeInTheDocument();
      expect(screen.getByRole('dialog', { name: 'Auto-mate assistant' })).toBeInTheDocument();
    } finally {
      scroll.mockRestore();
    }
  });
});
