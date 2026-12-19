import { Fragment, useState, type ReactNode } from 'react';
import { Linking, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { useTheme } from '../theme/theme';
import { useLocale } from '../i18n/locale';
import { MobileIcon } from './Icon';

type MarkdownBlock =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'code'; language: string; code: string }
  | { type: 'blockquote'; lines: string[] }
  | { type: 'list'; ordered: boolean; items: string[] }
  | { type: 'table'; headers: string[]; rows: string[][] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

export function parseMarkdownBlocks(source: string): MarkdownBlock[] {
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  const blocks: MarkdownBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = /^(`{3,}|~{3,})/.exec(trimmed)?.[0];
    if (fence) {
      const language = trimmed.slice(fence.length).trim();
      const closingFence = new RegExp(`^\\s*${fence[0]}{${fence.length},}\\s*$`);
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !closingFence.test(lines[i] ?? '')) {
        codeLines.push(lines[i] ?? '');
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', language, code: codeLines.join('\n') });
      continue;
    }

    // Horizontal rule
    if (/^([-*_])\1{2,}$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,3})\s+(.*)$/.exec(trimmed);
    if (headingMatch) {
      const level = Math.min(3, (headingMatch[1] ?? '#').length) as 1 | 2 | 3;
      blocks.push({ type: 'heading', level, text: (headingMatch[2] ?? '').trim() });
      i++;
      continue;
    }

    // Blockquote
    if (trimmed.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trim().startsWith('>')) {
        quoteLines.push((lines[i] ?? '').trim().replace(/^>\s?/, ''));
        i++;
      }
      blocks.push({ type: 'blockquote', lines: quoteLines });
      continue;
    }

    // Table (header | ... + separator | --- |)
    if (
      trimmed.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1] ?? '')
    ) {
      const splitRow = (row: string) =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((cell) => cell.trim());
      const headers = splitRow(trimmed);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && (lines[i] ?? '').includes('|') && (lines[i] ?? '').trim()) {
        rows.push(splitRow(lines[i] ?? ''));
        i++;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    // Unordered list
    if (/^[-*+]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^[-*+]\s+/, ''));
        i++;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? '').trim())) {
        items.push((lines[i] ?? '').trim().replace(/^\d+\.\s+/, ''));
        i++;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (join contiguous plain lines)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length) {
      const next = (lines[i] ?? '').trim();
      if (
        !next ||
        next.startsWith('```') ||
        next.startsWith('~~~') ||
        next.startsWith('>') ||
        /^#{1,3}\s+/.test(next) ||
        /^[-*+]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        /^([-*_])\1{2,}$/.test(next)
      ) {
        break;
      }
      paraLines.push(lines[i] ?? '');
      i++;
    }
    blocks.push({ type: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

type InlineToken =
  | { kind: 'text'; value: string }
  | { kind: 'bold'; value: string }
  | { kind: 'italic'; value: string }
  | { kind: 'code'; value: string }
  | { kind: 'link'; label: string; url: string };

function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\))/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'text', value: text.slice(lastIndex, match.index) });
    }
    const raw = match[0];
    if (raw.startsWith('`') && raw.endsWith('`')) {
      tokens.push({ kind: 'code', value: raw.slice(1, -1) });
    } else if (raw.startsWith('**') && raw.endsWith('**')) {
      tokens.push({ kind: 'bold', value: raw.slice(2, -2) });
    } else if (raw.startsWith('*') && raw.endsWith('*')) {
      tokens.push({ kind: 'italic', value: raw.slice(1, -1) });
    } else if (match[2] && match[3]) {
      tokens.push({ kind: 'link', label: match[2], url: match[3] });
    } else {
      tokens.push({ kind: 'text', value: raw });
    }
    lastIndex = pattern.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push({ kind: 'text', value: text.slice(lastIndex) });
  }
  return tokens;
}

function CodeBlock({ language, code }: { language: string; code: string }) {
  const { theme, monoFamily } = useTheme();
  const { t } = useLocale();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <View
      style={[
        styles.codeBox,
        {
          backgroundColor: theme.colors.surfaceSubtle,
          borderColor: theme.colors.border,
        },
      ]}
    >
      <View style={[styles.codeHeader, { borderBottomColor: theme.colors.border }]}>
        <Text style={[styles.codeLang, { color: theme.colors.inkMuted, fontFamily: monoFamily }]}>
          {language || 'code'}
        </Text>
        <Pressable
          onPress={handleCopy}
          style={styles.copyCodeBtn}
          accessibilityRole="button"
          accessibilityLabel={t('chat.sheet.copyText')}
        >
          <MobileIcon
            name={copied ? 'check' : 'copy'}
            size={14}
            color={copied ? theme.colors.success : theme.colors.inkMuted}
          />
          {copied ? (
            <Text style={[styles.copiedLabel, { color: theme.colors.success }]}>
              {t('chat.copied')}
            </Text>
          ) : null}
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Text
          selectable
          style={[styles.codeText, { color: theme.colors.ink, fontFamily: monoFamily }]}
        >
          {code}
        </Text>
      </ScrollView>
    </View>
  );
}

export function MarkdownView({
  content,
  compact = false,
  renderImages,
}: {
  content: string;
  compact?: boolean;
  renderImages?: (text: string, renderText: (part: string) => ReactNode) => ReactNode;
}) {
  const { theme, editorialSerifFamily, monoFamily } = useTheme();
  const { language } = useLocale();

  const blocks = parseMarkdownBlocks(content);
  const useSerifHeading = language === 'en';

  const renderText = (text: string, baseColor: string, fontSize = 15, lineHeight = 23) => {
    const tokens = tokenizeInline(text);
    return (
      <Text selectable style={{ color: baseColor, fontSize, lineHeight }}>
        {tokens.map((tok, index) => {
          if (tok.kind === 'bold') {
            return (
              <Text key={index} style={{ fontWeight: '600', color: theme.colors.inkStrong }}>
                {tok.value}
              </Text>
            );
          }
          if (tok.kind === 'italic') {
            return (
              <Text key={index} style={{ fontStyle: 'italic' }}>
                {tok.value}
              </Text>
            );
          }
          if (tok.kind === 'code') {
            return (
              <Text
                key={index}
                style={{
                  fontFamily: monoFamily,
                  fontSize: Math.max(12, fontSize - 2),
                  backgroundColor: theme.colors.surfaceSubtle,
                  color: theme.colors.inkStrong,
                }}
              >
                {` ${tok.value} `}
              </Text>
            );
          }
          if (tok.kind === 'link') {
            return (
              <Text
                key={index}
                style={{ color: theme.colors.calloutBar, textDecorationLine: 'underline' }}
                onPress={() => {
                  void Linking.openURL(tok.url).catch(() => {});
                }}
              >
                {tok.label}
              </Text>
            );
          }
          return <Fragment key={index}>{tok.value}</Fragment>;
        })}
      </Text>
    );
  };

  // Keep image views outside native Text. Other Markdown consumers keep their own link policy.
  const withImages = (text: string, render: (part: string) => ReactNode) =>
    renderImages && text.includes('![') ? renderImages(text, render) : render(text);
  const renderInline = (text: string, color: string, size: number, height: number) =>
    withImages(text, (part) => renderText(part, color, size, height));

  return (
    <View style={[styles.container, compact && styles.compactContainer]}>
      {blocks.map((block, idx) => {
        if (block.type === 'heading') {
          const size = block.level === 1 ? 22 : block.level === 2 ? 18 : 16;
          return (
            <Fragment key={idx}>
              {withImages(block.text, (part) => (
                <Text
                  selectable
                  style={[
                    styles.heading,
                    {
                      fontSize: size,
                      lineHeight: size + 7,
                      color: theme.colors.inkStrong,
                      fontFamily:
                        useSerifHeading && block.level <= 2 ? editorialSerifFamily : undefined,
                      fontWeight: block.level === 1 ? '700' : '600',
                    },
                  ]}
                >
                  {part}
                </Text>
              ))}
            </Fragment>
          );
        }
        if (block.type === 'code') {
          return <CodeBlock key={idx} language={block.language} code={block.code} />;
        }
        if (block.type === 'blockquote') {
          return (
            <View
              key={idx}
              style={[styles.blockquote, { borderLeftColor: theme.colors.calloutBar }]}
            >
              {block.lines.map((qLine, qi) => (
                <View key={qi}>{renderInline(qLine, theme.colors.inkSecondary, 14, 21)}</View>
              ))}
            </View>
          );
        }
        if (block.type === 'list') {
          return (
            <View key={idx} style={styles.listWrap}>
              {block.items.map((item, li) => (
                <View key={li} style={styles.listRow}>
                  <Text style={[styles.listBullet, { color: theme.colors.inkMuted }]}>
                    {block.ordered ? `${li + 1}.` : '•'}
                  </Text>
                  <View style={styles.listItemBody}>
                    {renderInline(item, theme.colors.ink, 15, 23)}
                  </View>
                </View>
              ))}
            </View>
          );
        }
        if (block.type === 'table') {
          return (
            <ScrollView
              key={idx}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.tableScroll}
            >
              <View style={[styles.table, { borderColor: theme.colors.border }]}>
                <View
                  style={[
                    styles.tableRow,
                    {
                      backgroundColor: theme.colors.surfaceSubtle,
                      borderBottomColor: theme.colors.border,
                    },
                  ]}
                >
                  {block.headers.map((header, hi) => (
                    <View key={hi}>
                      {withImages(header, (part) => (
                        <Text style={[styles.tableHeaderCell, { color: theme.colors.inkStrong }]}>
                          {part}
                        </Text>
                      ))}
                    </View>
                  ))}
                </View>
                {block.rows.map((row, ri) => (
                  <View
                    key={ri}
                    style={[
                      styles.tableRow,
                      ri < block.rows.length - 1 && {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: theme.colors.border,
                      },
                    ]}
                  >
                    {row.map((cell, ci) => (
                      <View key={ci}>
                        {withImages(cell, (part) => (
                          <Text style={[styles.tableCell, { color: theme.colors.ink }]}>
                            {part}
                          </Text>
                        ))}
                      </View>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          );
        }
        if (block.type === 'hr') {
          return <View key={idx} style={[styles.hr, { backgroundColor: theme.colors.border }]} />;
        }
        return <View key={idx}>{renderInline(block.text, theme.colors.ink, 15, 23)}</View>;
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 10,
  },
  compactContainer: {
    gap: 6,
  },
  heading: {
    letterSpacing: -0.3,
    marginTop: 4,
  },
  blockquote: {
    borderLeftWidth: 2.5,
    paddingLeft: 12,
    paddingVertical: 2,
    gap: 4,
  },
  listWrap: {
    gap: 5,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  listBullet: {
    fontSize: 15,
    lineHeight: 23,
    minWidth: 16,
  },
  listItemBody: {
    flex: 1,
  },
  codeBox: {
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  codeLang: {
    fontSize: 11,
  },
  copyCodeBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  copiedLabel: {
    fontSize: 11,
    fontWeight: '600',
  },
  codeText: {
    fontSize: 12.5,
    lineHeight: 19,
    padding: 12,
  },
  tableScroll: {
    marginVertical: 2,
  },
  table: {
    borderWidth: 1,
    borderRadius: 10,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
  },
  tableHeaderCell: {
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 12,
    paddingVertical: 8,
    minWidth: 100,
  },
  tableCell: {
    fontSize: 13,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minWidth: 100,
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 6,
  },
});
