import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type FC } from 'react';
import { ActionIcon, Alert, Anchor, Badge, Group, Loader, Paper, Text, Tooltip, Transition } from '@mantine/core';
import { FileText, Send, X } from 'lucide-react';
import { Icon } from './icon/Icon';
import type { Options as ReactMarkdownOptions } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { getAssistantEnabled, streamChat, type KbSource } from '../../services/assistantService';
import { AutoMateLogo } from './AutoMateLogo';
import classes from './AssistantWidget.module.css';

const ReactMarkdown = lazy(() => import('react-markdown')) as FC<ReactMarkdownOptions>;
const REMARK_PLUGINS = [remarkGfm];
// A help article could get the model to write ![](https://elsewhere/?chat=…) or a link like it, sending the conversation
// to that address. So answers never load images, and only links to DFRNT's own sites stay links; any other link
// shows as its text.
const DISALLOWED = ['img'];
const trusted = (href?: string) => {
  try {
    const url = new URL(href ?? '');
    return url.protocol === 'https:' && !url.username && url.hostname.endsWith('.deliverdifferent.com');
  } catch {
    return false;
  }
};
const MARKDOWN_COMPONENTS: ReactMarkdownOptions['components'] = {
  a: ({ href, children }) =>
    trusted(href) ? (
      <Anchor href={href} target="_blank" rel="noopener noreferrer" inherit>
        {children}
      </Anchor>
    ) : (
      <>{children}</>
    ),
};

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  sources?: KbSource[];
}

const MAX_CHARS = 2000;

// What the status line says while the server works. Add a label for each of this app's tools.
const STATUS_LABELS: Record<string, string> = {
  searching_kb: 'Searching help articles…',
  thinking: 'Thinking…',
  search_knowledge_base: 'Reading help articles…',
  get_article: 'Reading help articles…',
};

const statusLabel = (key?: string | null) => (key && STATUS_LABELS[key]) || 'Working…';

const SUGGESTIONS = [
  'How do I build a run from jobs?',
  'How do I set up a recurring route?',
  'How does bulk import work?',
  'How do I print labels for a run?',
];

/** Auto-mate help chat. Hidden unless the server reports it's switched on. */
export default function AssistantWidget({ pageContext }: { pageContext?: string }) {
  const [enabled, setEnabled] = useState(false);
  const [opened, setOpened] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const mounted = useRef(true);

  useEffect(() => {
    let live = true;
    mounted.current = true;
    void getAssistantEnabled().then((on) => live && setEnabled(on));
    return () => {
      live = false;
      mounted.current = false;
      abort.current?.abort();
    };
  }, []);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [messages]);
  useEffect(() => {
    if (opened) input.current?.focus();
  }, [opened]);

  if (!enabled) return null;

  const send = async (text: string) => {
    const question = text.trim();
    if (!question || busy) return;

    const history: ChatMessage[] = [...messages, { role: 'user', content: question }];
    setMessages([...history, { role: 'assistant', content: '' }]);
    setDraft('');
    setError(null);
    setBusy(true);

    const controller = new AbortController();
    abort.current = controller;
    const update = (patch: (last: ChatMessage) => ChatMessage) =>
      setMessages((current) => [...current.slice(0, -1), patch(current[current.length - 1])]);

    try {
      for await (const evt of streamChat(
        { messages: history.map(({ role, content }) => ({ role, content })), pageContext },
        controller.signal,
      )) {
        if (evt.type === 'text_delta' && evt.text) {
          setStatus(null);
          update((last) => ({ ...last, content: last.content + evt.text }));
        } else if (evt.type === 'reset') update((last) => ({ ...last, content: '' }));
        else if (evt.type === 'status') setStatus(statusLabel(evt.text));
        else if (evt.type === 'tool_use') setStatus(statusLabel(evt.toolName));
        else if (evt.type === 'done' && evt.sources?.length) update((last) => ({ ...last, sources: evt.sources ?? undefined }));
        else if (evt.type === 'error') setError(evt.error ?? 'Something went wrong. Please try again.');
      }
    } catch {
      // A read failure mid-stream (network drop). Stay quiet if the user closed the widget or we unmounted.
      if (!controller.signal.aborted && mounted.current) setError('The connection was lost. Please try again.');
    } finally {
      // Drop an empty assistant bubble left by an error, so the conversation sent next time stays valid.
      if (mounted.current) {
        setMessages((current) => (current[current.length - 1]?.content ? current : current.slice(0, -1)));
        setStatus(null);
        setBusy(false);
      }
    }
  };

  // Closing the panel stops the answer being generated, so nothing keeps streaming (and costing) unseen.
  const close = () => {
    abort.current?.abort();
    setOpened(false);
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    void send(draft);
  };

  // Shown from the moment a question is sent until text streams, and again while a later tool call runs.
  const activity = busy ? (status ?? (messages[messages.length - 1]?.content ? null : 'Thinking…')) : null;

  return (
    <>
      {!opened && (
        <Tooltip label="Auto-mate assistant" position="left">
          <ActionIcon
            className={classes.launcher}
            onClick={() => setOpened(true)}
            aria-label="Open Auto-mate assistant"
            variant="default"
            radius="sm"
            size={56}
          >
            <AutoMateLogo size={44} />
          </ActionIcon>
        </Tooltip>
      )}

      <Transition mounted={opened} transition="slide-up" duration={200}>
        {(styles) => (
          <Paper
            className={classes.panel}
            style={styles}
            shadow="xl"
            radius="sm"
            role="dialog"
            aria-label="Auto-mate assistant"
            onKeyDown={(e) => e.key === 'Escape' && close()}
          >
            <Group className={classes.header} gap="xs" px="md" py="sm" wrap="nowrap">
              <AutoMateLogo size={22} />
              <Text fw={700} size="sm" style={{ flex: 1 }}>
                Auto-mate assistant
              </Text>
              <ActionIcon variant="subtle" color="gray" onClick={close} aria-label="Close assistant">
                <Icon lucide={X} size={18} />
              </ActionIcon>
            </Group>

            <div className={classes.viewport} aria-live="polite">
              {messages.length === 0 && (
                <>
                  <Text size="sm" c="dimmed">
                    Ask me how anything in Routed Operations works.
                  </Text>
                  <div className={classes.suggestions}>
                    {SUGGESTIONS.map((prompt) => (
                      <button key={prompt} type="button" className={classes.suggestion} onClick={() => void send(prompt)}>
                        {prompt}
                      </button>
                    ))}
                  </div>
                </>
              )}

              {messages.map((message, index) =>
                message.role === 'user' ? (
                  <div key={index} className={`${classes.msg} ${classes.user}`}>
                    {message.content}
                  </div>
                ) : (
                  message.content && (
                    <div key={index} className={`${classes.msg} ${classes.assistant}`}>
                      <div className={classes.markdown}>
                        <Suspense fallback={<span style={{ whiteSpace: 'pre-wrap' }}>{message.content}</span>}>
                          <ReactMarkdown remarkPlugins={REMARK_PLUGINS} disallowedElements={DISALLOWED} components={MARKDOWN_COMPONENTS}>
                            {message.content}
                          </ReactMarkdown>
                        </Suspense>
                      </div>
                      <SourceBadges sources={message.sources} />
                    </div>
                  )
                ),
              )}

              {activity && (
                <Group gap={6} role="status">
                  <Loader size="xs" type="dots" />
                  <Text size="xs" c="dimmed">
                    {activity}
                  </Text>
                </Group>
              )}
              {error && (
                <Alert color="red" role="alert" p="xs">
                  {error}
                </Alert>
              )}
              <div ref={bottom} />
            </div>

            <form className={classes.composer} onSubmit={submit}>
              <textarea
                ref={input}
                className={classes.input}
                aria-label="Your question"
                placeholder="Ask Auto-mate…"
                rows={1}
                maxLength={MAX_CHARS}
                value={draft}
                onChange={(e) => {
                  setDraft(e.currentTarget.value);
                  e.currentTarget.style.height = 'auto';
                  e.currentTarget.style.height = `${e.currentTarget.scrollHeight}px`;
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send(draft);
                  }
                }}
              />
              <button type="submit" className={classes.send} aria-label="Send" disabled={busy || !draft.trim()}>
                <Icon lucide={Send} size={16} />
              </button>
            </form>
            <Text size="xs" c="dimmed" px="md" pb="xs" mt={-6}>
              Don't enter passwords or other secrets here.
            </Text>
          </Paper>
        )}
      </Transition>
    </>
  );
}

function SourceBadges({ sources }: { sources?: KbSource[] }) {
  if (!sources?.length) return null;

  return (
    <Group gap={6} mt={6} role="list" aria-label="Sources">
      {sources.map((source) => (
        <Badge
          key={source.articleId}
          role="listitem"
          variant="outline"
          color="gray"
          size="sm"
          tt="none"
          leftSection={<Icon lucide={FileText} size={12} />}
        >
          {source.title}
        </Badge>
      ))}
    </Group>
  );
}
