import React from 'react';
import {
  ActivityIndicator, Platform, Pressable, ScrollView as NativeScrollView, StyleSheet,
  Switch as NativeSwitch, Text as NativeText, TextInput as NativeInput, View,
  type ScrollViewProps, type SwitchProps, type TextProps, type TextInputProps
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { palette } from './ux';

export function Text({ style, ...props }: TextProps) {
  return <NativeText {...props} style={[styles.text, style]} />;
}

export function TextInput({ style, accessibilityLabel, placeholder, editable, ...props }: TextInputProps) {
  return <NativeInput {...props} placeholder={placeholder} accessibilityLabel={accessibilityLabel ?? placeholder}
    placeholderTextColor={palette.muted} selectionColor={palette.primary} editable={editable}
    style={[styles.input, style, editable === false && styles.disabled]} />;
}

export function Switch(props: SwitchProps) {
  return <NativeSwitch trackColor={{ false: palette.border, true: palette.primary }} ios_backgroundColor={palette.border} {...props} />;
}

export function Button({ title, onPress, disabled = false, accessibilityLabel, tone = 'secondary' }: {
  title: string; onPress: () => void; disabled?: boolean; accessibilityLabel?: string; tone?: 'primary' | 'secondary' | 'danger';
}) {
  return <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title}
    accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, tone === 'primary' && styles.primary, tone === 'danger' && styles.danger,
      pressed && styles.pressed, disabled && styles.disabled]}>
    <Text style={[styles.buttonText, tone === 'primary' && styles.primaryText, tone === 'danger' && styles.dangerText,
      disabled && styles.disabledText]}>{title}</Text>
  </Pressable>;
}

export function Notice({ text, success = false }: { text: string; success?: boolean }) {
  if (!text) return null;
  return <View style={[styles.notice, success && styles.success]}>
    <Text accessibilityRole={success ? 'text' : 'alert'} accessibilityLiveRegion="polite"
      style={success ? styles.successText : styles.dangerText}>{text}</Text>
  </View>;
}

export function Busy({ visible, label = 'Loading…' }: { visible: boolean; label?: string }) {
  return visible ? <View style={styles.busy} accessibilityLiveRegion="polite">
    <ActivityIndicator color={palette.primary} accessibilityLabel={label} />
    <Text style={styles.muted}>{label}</Text>
  </View> : null;
}

export function PageScroll({ contentContainerStyle, allEdges = false, ...props }: ScrollViewProps & { allEdges?: boolean }) {
  return <SafeAreaView style={styles.page} edges={allEdges ? ['top', 'bottom', 'left', 'right'] : ['bottom', 'left', 'right']}>
    <NativeScrollView {...props} style={[styles.page, props.style]} contentContainerStyle={[styles.pageContent, contentContainerStyle]}
      keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets={Platform.OS === 'ios'} />
  </SafeAreaView>;
}

export function NavRow({ title, detail, onPress }: { title: string; detail: string; onPress: () => void }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityHint={detail} onPress={onPress}
    style={({ pressed }) => [styles.navRow, pressed && styles.pressed]}>
    <View style={styles.navText}><Text style={styles.navTitle}>{title}</Text><Text style={styles.muted}>{detail}</Text></View>
    <Text style={styles.chevron} accessible={false}>›</Text>
  </Pressable>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: palette.background },
  pageContent: { padding: 16, gap: 12, paddingBottom: 24 },
  text: { color: palette.ink, fontSize: 15, lineHeight: 22 },
  muted: { color: palette.muted, fontSize: 14 },
  input: { backgroundColor: palette.surface, borderColor: palette.border, borderWidth: 1, color: palette.ink,
    paddingHorizontal: 12, paddingVertical: 12, fontSize: 16, borderRadius: 12, minHeight: 48 },
  button: { minHeight: 48, borderRadius: 12, backgroundColor: palette.surface, borderWidth: 1, borderColor: palette.border,
    paddingHorizontal: 14, paddingVertical: 10, alignItems: 'center', justifyContent: 'center', flexShrink: 1 },
  primary: { backgroundColor: palette.primary, borderColor: palette.primary },
  danger: { backgroundColor: palette.dangerSoft, borderColor: palette.danger },
  pressed: { opacity: 0.75 },
  disabled: { backgroundColor: palette.disabled, borderColor: palette.border },
  buttonText: { fontWeight: '600', textAlign: 'center', color: palette.ink, fontSize: 15 },
  primaryText: { color: palette.surface },
  dangerText: { color: palette.danger },
  disabledText: { color: palette.muted },
  notice: { padding: 12, borderRadius: 12, backgroundColor: palette.dangerSoft, borderColor: palette.danger, borderWidth: 1 },
  success: { backgroundColor: palette.primarySoft, borderColor: palette.primary },
  successText: { color: palette.primaryPressed },
  busy: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  navRow: { flexDirection: 'row', gap: 12, minHeight: 68, padding: 14, backgroundColor: palette.surface,
    borderRadius: 14, borderColor: palette.border, borderWidth: 1, alignItems: 'center' },
  navText: { flex: 1, gap: 2 },
  navTitle: { fontWeight: '700', fontSize: 17 },
  chevron: { fontSize: 25, lineHeight: 32, color: palette.primary }
});
