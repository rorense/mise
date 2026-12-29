import { AppDialog, type AppDialogContent } from '@/components/AppDialog';
import { Button, Screen, SegmentedControl, TextField } from '@/components/ui';
import { describeAiUnavailable, getAiCredentials } from '@/lib/aiConfig';
import { importFromManualText, importFromUrl } from '@/lib/import/pipeline';
import {
  clearSavedImportDraft,
  loadSavedImportDraft,
  saveImportDraftForLater,
  setImportDraft,
} from '@/lib/importDraftStore';
import type { AiProvider } from '@/lib/secrets';
import { useKeyboardSafeScroll } from '@/lib/ui/keyboardSafe';
import { space } from '@/theme/tokens';
import type { Recipe } from '@/types/recipe';
import NetInfo from '@react-native-community/netinfo';
import * as Clipboard from 'expo-clipboard';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';

type ImportTab = 'url' | 'paste';

export default function ImportScreen() {
  const router = useRouter();
  const { scrollRef, scrollFocusedInputIntoView } = useKeyboardSafeScroll();
  const [url, setUrl] = useState('');
  const [batchText, setBatchText] = useState('');
  const [tab, setTab] = useState<ImportTab>('url');
  const [busy, setBusy] = useState(false);
  const [dialog, setDialog] = useState<AppDialogContent | null>(null);

  useEffect(() => {
    (async () => {
      const clip = await Clipboard.getStringAsync();
      if (clip && /^https?:\/\//i.test(clip)) {
        setUrl(clip);
      }
    })();
  }, []);

  const isMounted = useRef(true);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  // An import still on disk here was never saved: the app closed first, or it
  // finished after this screen was left.
  useEffect(() => {
    (async () => {
      const saved = await loadSavedImportDraft();
      if (!saved) return;
      setDialog({
        title: 'Unsaved import found',
        message: `"${saved.title}" was imported but never saved. Edits you made to it are not included.`,
        actions: [
          { label: 'Discard', onPress: clearSavedImportDraft },
          {
            label: 'Open',
            variant: 'primary',
            onPress: () => {
              setImportDraft(saved);
              router.replace('/recipe/form');
            },
          },
        ],
      });
    })();
  }, [router]);

  const getAiConfig = async () => {
    const state = await NetInfo.fetch();
    if (!state.isConnected) {
      setDialog({
        title: 'Offline',
        message: 'Connect to Wi-Fi to import recipes.',
      });
      return null;
    }
    const credentials = await getAiCredentials();
    if (!credentials.ok) {
      setDialog(describeAiUnavailable(credentials.reason, credentials.provider));
      return null;
    }
    return { provider: credentials.provider, key: credentials.apiKey };
  };

  const importFailed = (e: unknown) => {
    setDialog({
      title: 'Import failed',
      message: e instanceof Error ? e.message : 'Unknown error',
      actions: [
        { label: 'OK' },
        {
          label: 'Manual entry',
          variant: 'primary',
          onPress: () => router.replace('/recipe/form'),
        },
      ],
    });
  };

  const runImport = async (
    extract: (ai: { provider: AiProvider; key: string }) => Promise<Omit<Recipe, 'cookLogs'>>
  ) => {
    setBusy(true);
    try {
      const ai = await getAiConfig();
      if (!ai) return;
      const draft = await extract(ai);
      // Opening the form now would land on top of whatever the user moved on to.
      if (!isMounted.current) {
        await saveImportDraftForLater(draft);
        return;
      }
      setImportDraft(draft);
      router.replace('/recipe/form');
    } catch (e) {
      importFailed(e);
    } finally {
      setBusy(false);
    }
  };

  const runUrlImport = async () => {
    const trimmedUrl = url.trim();
    try {
      new URL(trimmedUrl);
    } catch {
      setDialog({
        title: 'Invalid URL',
        message: 'Please enter a full URL including https://',
      });
      return;
    }
    await runImport((ai) => importFromUrl(trimmedUrl, ai.provider, ai.key));
  };

  const runPasteImport = () =>
    runImport((ai) => importFromManualText(batchText.trim(), ai.provider, ai.key));

  return (
    <Screen scroll scrollRef={scrollRef} header={{ title: 'Import', back: true }}>
      <SegmentedControl
        value={tab}
        onChange={setTab}
        accessibilityLabel="Import source"
        options={[
          {
            value: 'url',
            label: 'Web page',
            icon: 'link-outline',
            accessibilityLabel: 'Import from a web page',
          },
          {
            value: 'paste',
            label: 'Paste text',
            icon: 'clipboard-outline',
            accessibilityLabel: 'Import by pasting text',
          },
        ]}
      />

      {tab === 'paste' ? (
        <TextField
          accessibilityLabel="Recipe text to import"
          hint="Paste a full recipe block — notes, article text, a caption, or a copied page — and AI will split it into ingredients and steps."
          multiline
          value={batchText}
          onChangeText={setBatchText}
          onFocus={scrollFocusedInputIntoView}
          placeholder="Paste recipe text…"
        />
      ) : (
        <TextField
          accessibilityLabel="Recipe URL"
          icon="link-outline"
          value={url}
          onChangeText={setUrl}
          onFocus={scrollFocusedInputIntoView}
          placeholder="https://…"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
        />
      )}

      <Button
        label="Extract recipe"
        size="lg"
        fullWidth
        icon="sparkles-outline"
        loading={busy}
        disabled={!(tab === 'url' ? url : batchText).trim()}
        accessibilityLabel={
          busy
            ? 'Importing recipe'
            : tab === 'url'
              ? 'Import from this URL'
              : 'Import pasted text'
        }
        onPress={tab === 'url' ? runUrlImport : runPasteImport}
      />

      <Button
        label="Enter manually instead"
        variant="ghost"
        fullWidth
        accessibilityLabel="Enter a recipe manually instead"
        onPress={() => router.replace('/recipe/form')}
        style={{ marginTop: space.xs }}
      />

      <AppDialog
        visible={dialog !== null}
        title={dialog?.title ?? ''}
        message={dialog?.message ?? ''}
        actions={dialog?.actions}
        onClose={() => setDialog(null)}
      />
    </Screen>
  );
}
