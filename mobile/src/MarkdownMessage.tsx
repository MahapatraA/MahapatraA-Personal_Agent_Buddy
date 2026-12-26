import React from 'react';
import { StyleSheet, Text as NativeText } from 'react-native';
import { Text } from './ui';
import { parseMarkdown } from './markdown';
import { palette } from './ux';

export function MarkdownMessage({ content }: { content: string }) {
  const lines = parseMarkdown(content);
  return <Text selectable style={styles.body}>{lines.map((line, index) =>
    <NativeText key={index} style={line.kind === 'heading' ? styles.heading : undefined}>
      {line.prefix}{line.spans.map((span, i) => <NativeText key={i} style={span.kind === 'plain' ? undefined : styles[span.kind]}>{span.text}</NativeText>)}
      {index < lines.length - 1 ? '\n' : ''}
    </NativeText>
  )}</Text>;
}

const styles = StyleSheet.create({
  body: { color: palette.ink, fontSize: 16, lineHeight: 24 },
  heading: { fontWeight: '700', fontSize: 18 },
  bold: { fontWeight: '700' },
  italic: { fontStyle: 'italic' },
  code: { fontFamily: 'monospace', backgroundColor: palette.background }
});
