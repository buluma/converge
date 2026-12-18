import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, expect, it, vi } from 'vitest';
import { ChatInterface } from '../chat-client';
let locale = 'en';
vi.mock('@/src/components/I18nProvider', () => ({ useI18n: () => ({ t: (key: string) => `${locale}:${key}` }) }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); locale = 'en'; });
it('renders a deterministic welcome during SSR', () => {
  expect(renderToString(<ChatInterface />)).toContain('en:chat.welcomeTitle');
  expect(renderToString(<ChatInterface />)).not.toMatch(/\d{1,2}:\d{2}:\d{2}/);
});
it('preserves messages when the locale changes', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: { content: 'answer' } }) }));
  const view = render(<ChatInterface />);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'keep my question' } });
  fireEvent.submit(screen.getByRole('textbox').closest('form')!);
  await waitFor(() => expect(screen.getByText('answer')).toBeInTheDocument());
  locale = 'fr'; view.rerender(<ChatInterface />);
  expect(screen.getByText('keep my question')).toBeInTheDocument();
  expect(screen.getByText('answer')).toBeInTheDocument();
  expect(screen.getByText(/fr:chat.welcomeTitle/)).toBeInTheDocument();
});

it('sends only the question, renders safe Markdown and links tickets outside code', async () => {
  Element.prototype.scrollIntoView = vi.fn();
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: { content: '**Check** #123 and `#99` ![tracker](https://example.com/image)' } }) });
  vi.stubGlobal('fetch', fetcher);
  render(<ChatInterface />);
  const editor = screen.getByRole('textbox');
  expect(editor.tagName).toBe('TEXTAREA');
  fireEvent.change(editor, { target: { value: 'my question' } });
  fireEvent.keyDown(editor, { key: 'Enter', shiftKey: true });
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(await screen.findByRole('link', { name: '#123' })).toHaveAttribute('href', '/issues/123');
  expect(screen.getByText('Check').tagName).toBe('STRONG');
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByRole('link', { name: '#99' })).toBeNull();
  expect(JSON.parse(fetcher.mock.calls[0][1].body).messages).toEqual([{ role: 'user', content: 'my question' }]);
});

it('keeps a proposal executing until the server acknowledges it and sends only the decision', async () => {
  const message = {
    id: 'proposal', role: 'assistant' as const, content: 'Review the change', actionState: 'pending',
    details: { actions: [{ id: 'c', name: 'add_comment', arguments: { comment: 'body' }, ticket: { label: '#42' }, changes: [{ field: 'comment', after: 'body' }] }] }
  };
  let finish!: (response: Response) => void;
  const fetcher = vi.fn().mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));
  vi.stubGlobal('fetch', fetcher);
  render(<ChatInterface initialMessages={[message]} />);
  fireEvent.click(screen.getByRole('button', { name: 'en:chat.confirm' }));
  expect(screen.getByText('en:chat.executing')).toBeInTheDocument();
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ id: 'proposal', decision: 'confirm' });
  finish(Response.json({ message: { ...message, actionState: 'failed' } }));
  expect(await screen.findByText('en:chat.failed')).toBeInTheDocument();
  expect(screen.queryByText('en:chat.succeeded')).toBeNull();
});

it('stops a streaming request and restores the question', async () => {
  vi.stubGlobal('fetch', vi.fn((_path, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('aborted')));
  })));
  render(<ChatInterface />);
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: 'stop this' } });
  fireEvent.keyDown(editor, { key: 'Enter' });
  fireEvent.click(screen.getByRole('button', { name: 'en:chat.stop' }));
  await waitFor(() => expect(editor).toHaveValue('stop this'));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('submits a typed ticket number unchanged unless an option was explicitly chosen', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ tickets: [{ redmineIssueId: 1234, subject: 'Different ticket' }] }))
    .mockResolvedValueOnce(Response.json({ message: { content: 'sent' } }));
  vi.stubGlobal('fetch', fetcher);
  render(<ChatInterface />);
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: 'Investigate #123' } });
  await screen.findByRole('option');
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(await screen.findByText('sent')).toBeInTheDocument();
  expect(JSON.parse(fetcher.mock.calls[1][1].body).messages[0].content).toBe('Investigate #123');
});

it('expires visible approval controls without a reload', async () => {
  render(<ChatInterface initialMessages={[{ id: 'p', role: 'assistant', content: 'Review', actionState: 'pending',
    expiresAt: new Date(Date.now()+200).toISOString(), details: { actions: [] } }]} />);
  expect(screen.getByText('en:chat.confirm')).toBeInTheDocument();
  expect(await screen.findByText('en:chat.expired')).toBeInTheDocument();
  expect(screen.queryByText('en:chat.confirm')).toBeNull();
});

it('removes a failed question from the conversation and puts it back in the editor', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: 'AI service unavailable' }) }));
  const { container } = render(<ChatInterface />);
  const editor = screen.getByRole('textbox');
  fireEvent.change(editor, { target: { value: 'lost question' } });
  fireEvent.keyDown(editor, { key: 'Enter' });
  expect(await screen.findByRole('alert')).toHaveTextContent('AI service unavailable');
  expect(editor).toHaveValue('lost question');
  expect(container.querySelector('.assistant-feed')).not.toHaveTextContent('lost question');
});

it('regenerates an answer in place without repeating the question', async () => {
  const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ message: { id: 'b', content: 'second answer' } }) });
  vi.stubGlobal('fetch', fetcher);
  render(<ChatInterface initialThread="t" initialMessages={[
    { id: 'q', role: 'user', content: 'the question' }, { id: 'a', role: 'assistant', content: 'first answer' },
  ]} />);
  fireEvent.click(screen.getByRole('button', { name: 'en:chat.regenerate' }));
  expect(await screen.findByText('second answer')).toBeInTheDocument();
  expect(screen.queryByText('first answer')).toBeNull();
  expect(screen.getAllByText('the question')).toHaveLength(1);
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ thread: 't', regenerate: true, messages: [{ role: 'user', content: 'the question' }] });
});
