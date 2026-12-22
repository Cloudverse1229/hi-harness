import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { act, Children, createElement, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import { chatInlineImagePath } from '@hi-harness/client-sdk';
import { createImageViewport } from '../dist/features/chat/image-viewport.js';

test('chat renders scoped images in order, loads visible ones and previews cached bytes', async (t) => {
  const viewport = createImageViewport();
  viewport.innerViewRef.current = {};
  const imageScope = { conversationId: 'chat', viewport };
  const path = chatInlineImagePath('chat', 'reply', 0);
  const calls = [];
  const transport = {
    async fetchBinaryBase64(url, { signal }) {
      calls.push({ url, signal });
      return { status: 200, headers: { 'content-type': 'image/png' }, bodyBase64: 'YWJj' };
    },
  };

  // Mount the chat, Markdown, viewport and SDK code with native host views represented in JS.
  const output = [];
  let image, press, dismiss, copyCode;
  globalThis.chatHost = {
    session: { transport, epoch: 1 },
    copied: [],
    View({ children, ref }) {
      useImperativeHandle(
        ref,
        () => ({
          measureLayout(_, report) {
            report(0, 800, 340, 208);
          },
        }),
        [],
      );
      if (ref) output.push('[frame]');
      return children;
    },
    Text({ children }) {
      output.push(
        Children.toArray(children)
          .map((child) => child.props?.children ?? child)
          .join(''),
      );
      return null;
    },
    Pressable({ children, onPress, accessibilityLabel }) {
      if (accessibilityLabel === 'chat.sheet.copyText') copyCode = onPress;
      else press = onPress;
      return children;
    },
    Image(props) {
      image = props;
      return null;
    },
    Modal({ children, onRequestClose }) {
      dismiss = onRequestClose;
      return children;
    },
  };
  const mocks = {
    'react-native': `export const {View,Text,Pressable,Image,Modal}=globalThis.chatHost,
      ScrollView=View,StyleSheet={create:v=>v},ActivityIndicator=()=>null,Linking={}`,
    'react-native-safe-area-context': 'export const SafeAreaProvider=({children})=>children',
    'expo-clipboard':
      'export async function setStringAsync(text) { globalThis.chatHost.copied.push(text) }',
    'expo-file-system': 'export const File = class {}, Paths = {}',
    'expo-sharing': 'export {}',
    '../../session/connection-manager': 'export const useConnection=()=>globalThis.chatHost',
    '../../ui': `export const AppBar=()=>null,IconButton=AppBar,Screen=({children})=>children,
      HaiAvatar=AppBar,MobileIcon=AppBar,StatusLabel=AppBar,AppBottomSheet=AppBar,
      Button=AppBar,TextField=AppBar`,
    './Icon': 'export const MobileIcon=()=>null',
  };
  const hooks = registerHooks({
    resolve(id, ctx, next) {
      if (!ctx.parentURL?.includes('/mobile/dist/')) return next(id, ctx);
      const mock = id.endsWith('/theme/theme')
        ? 'export const useTheme=()=>({theme:{colors:{},typography:{},spacing:{}}})'
        : id.endsWith('/i18n/locale')
          ? 'export const useLocale=()=>({t:key=>key})'
          : mocks[id];
      if (mock)
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(mock) };
      return next(id.startsWith('.') && !id.endsWith('.js') ? id + '.js' : id, ctx);
    },
  });
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  globalThis.window = { HTMLIFrameElement: class {}, document: {} };
  const root = createRoot({
    nodeType: 1,
    tagName: 'DIV',
    addEventListener() {},
    ownerDocument: { addEventListener() {} },
  });
  t.after(async () => {
    await act(async () => root.unmount());
    hooks.deregister();
    delete globalThis.chatHost;
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });
  const { AssistantMessage, StreamingAssistantBlock } = await import(
    '../dist/features/chat/MessageItem.js'
  );
  const renderBlock = (component, props) => {
    output.length = 0;
    copyCode = undefined;
    return act(async () =>
      root.render(createElement(component, { assistantName: 'Agent', ...props })),
    );
  };
  const render = (text, attachments = []) =>
    renderBlock(AssistantMessage, {
      imageScope,
      message: { id: 'reply', role: 'assistant', text, attachments },
    });
  const stream = (streamingText) =>
    renderBlock(StreamingAssistantBlock, { status: 'running', streamingText });
  const scroll = (top) => act(async () => viewport.scroll({ top, height: 400 }));

  await stream('![pending](/Users/me/private');
  assert.deepEqual(output, ['Agent', 'pending']);

  await t.test('shorter and mismatched fences stay inside a tilde block with CRLF', async () => {
    await render(['~~~~text', '~~~', '````', '~~~~md', '~~~~', 'After'].join('\r\n'));
    assert.deepEqual(output, ['Agent', 'text', '~~~\n````\n~~~~md', 'After']);
  });

  await t.test('streaming and copying preserve literal Markdown image examples', async (t) => {
    const example = ['```md', `![example](${path})`].join('\n');
    const partial = ['```text', example].join('\n');
    const complete = [partial, '````', 'After'].join('\n');

    await stream(partial);
    assert.deepEqual(output, ['Agent', 'text', example]);
    await stream(complete);
    assert.deepEqual(output, ['Agent', 'text', example, 'After']);

    t.mock.timers.enable({ apis: ['setTimeout'] });
    await act(async () => copyCode());
    assert.deepEqual(globalThis.chatHost.copied, [example]);

    await render(complete);
    assert.deepEqual(output, ['Agent', 'text', example, 'After']);
  });

  await render(
    `Before\n![diagram](${path})\nAfter\n\n![web](https://example.org/image.png)\n\n\`\`\`\n![code](${path})\n\`\`\``,
    [{ attachmentId: 'document', kind: 'file', name: 'notes.pdf' }],
  );
  assert.deepEqual(output, [
    'Agent',
    'Before',
    '[frame]',
    'After',
    'web',
    'code',
    `![code](${path})`,
    'notes.pdf',
  ]);
  await scroll(0);
  assert.equal(calls.length, 0);
  await scroll(700);
  assert.equal(calls[0].url, path);
  assert.equal(image.source.uri, 'data:image/png;base64,YWJj');
  await act(async () => image.onLoad());
  await act(async () => press());
  assert.equal(image.accessibilityLabel, 'diagram');
  assert.equal(image.source.uri, 'data:image/png;base64,YWJj');
  await act(async () => dismiss());
  await scroll(0);
  assert.equal(calls[0].signal.aborted, true);
  await scroll(700);
  assert.equal(calls.length, 1);

  transport.fetchBinaryBase64 = async () => ({ status: 404, headers: {} });
  await render(`![missing](${chatInlineImagePath('chat', 'reply', 1)})`);
  assert.ok(output.includes('missing · chat.imageUnavailable'));
  assert.ok(output.includes('common.retry'));
});
