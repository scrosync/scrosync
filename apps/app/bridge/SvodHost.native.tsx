import { useEffect, useRef, useSyncExternalStore } from 'react';
import { AppState, Modal, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import WebView, { type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview';
import bundle from '@stream-sync/adapters/bundle';
import { PROVIDERS, SvodItemSchema } from '@stream-sync/adapters';
import * as z from 'zod';
import { Button, Row, Txt, useTheme } from '@/components/ui';
import { TransportError, WATCHDOG_MS, pageScript, type BridgeMessage } from './protocol';
import { host, type Job } from './transport.native';

const LOGIN_PATH = /\/(login|signin|sign-in|auth)\b/i;

/** Mounted once at the root. Renders at most one hidden runner and the interactive login modal. */
export function SvodHost() {
  const { job, login } = useSyncExternalStore(host.subscribe, host.snapshot);
  return (
    <>
      {job ? <HiddenRunner key={job.id} job={job} /> : null}
      {login ? <LoginModal provider={login.provider} onDone={login.done} /> : null}
    </>
  );
}

function HiddenRunner({ job }: { job: Job }) {
  const config = PROVIDERS[job.req.provider]!;
  const ref = useRef<WebView<object>>(null);
  const started = useRef(false);
  const fail = (message: string, kind: TransportError['kind']) => host.settle(job.id, { error: new TransportError(message, kind) });
  const onHost = (url: string) => {
    try {
      return config.hosts.includes(new URL(url).hostname);
    } catch {
      return false;
    }
  };

  useEffect(() => {
    const timer = setTimeout(() => fail('45 s watchdog', 'timeout'), WATCHDOG_MS);
    const sub = AppState.addEventListener('change', (s) => s !== 'active' && fail('app left the foreground', 'backgrounded'));
    return () => {
      clearTimeout(timer);
      sub.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.id]);

  const onLoadEnd = (url: string) => {
    if (started.current) return;
    if (!onHost(url) || LOGIN_PATH.test(new URL(url).pathname)) return fail('redirected to sign-in', 'signed_out');
    started.current = true;
    ref.current?.injectJavaScript(pageScript(bundle, job.id, job.req, 'window.ReactNativeWebView.postMessage(JSON.stringify(m));'));
  };

  const onMessage = (e: WebViewMessageEvent) => {
    if (!onHost(e.nativeEvent.url)) return;
    let m: BridgeMessage;
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.invocationId !== job.id) return;
    if (m.type === 'chunk') {
      const items = z.array(SvodItemSchema).safeParse(m.items);
      if (items.success) job.onChunk(items.data);
      else fail('malformed chunk from page', 'page');
    } else if (m.type === 'done') host.settle(job.id, { result: m.result });
    else fail(m.message, m.security ? 'security' : 'page');
  };

  return (
    <View style={styles.hidden} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <WebView<object>
        ref={ref}
        source={{ uri: config.startUrl }}
        // Genuine platform defaults: no userAgent override, no header changes (invariant 6).
        onLoadEnd={(e: { nativeEvent: { url: string } }) => onLoadEnd(e.nativeEvent.url)}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={(r: WebViewNavigation) => onHost(r.url) || r.url === 'about:blank'}
        mediaPlaybackRequiresUserAction
        allowsInlineMediaPlayback={false}
        setSupportMultipleWindows={false}
        javaScriptCanOpenWindowsAutomatically={false}
      />
    </View>
  );
}

function LoginModal({ provider, onDone }: { provider: string; onDone: () => void }) {
  const config = PROVIDERS[provider]!;
  const t = useTheme();
  return (
    <Modal visible animationType="slide" onRequestClose={onDone}>
      <SafeAreaView style={{ flex: 1, backgroundColor: t.bg }}>
        <Row style={{ paddingHorizontal: 16, paddingVertical: 10, justifyContent: 'space-between', flexWrap: 'nowrap', borderBottomWidth: StyleSheet.hairlineWidth, borderColor: t.border }}>
          <Txt variant="sub" style={{ flex: 1 }}>Sign in to {config.name}, pick your profile, then tap Done. StreamSync never sees your password.</Txt>
          <Button label="Done" size="sm" onPress={onDone} />
        </Row>
        <WebView<object> source={{ uri: config.loginUrl }} style={{ flex: 1 }} setSupportMultipleWindows={false} />
      </SafeAreaView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  // Invariant 2: 1x1 px, opacity 0.01, no touches.
  hidden: { position: 'absolute', top: 0, left: 0, width: 1, height: 1, opacity: 0.01 },
});
