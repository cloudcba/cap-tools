import type {CapToolsPage} from '../../docs/plugin-page.js';

export async function runExample(api: CapToolsPage | undefined = window.capTools) {
  if (!api) return '';
  const context = await api.info();
  const initialIndent = (await api.prefs()).indent;
  const stamp = (await api.appearance?.())?.theme;
  const stop = api.onAppearanceChanged?.(appearance => {
    document.documentElement.dataset.theme = appearance.theme;
  });
  try {
    if (api.preview) {
      // @ts-expect-error A draft must not offer live execution.
      await api.start('format', {});
      return context.name;
    }
    const history = await api.records();
    const latest = history[0]?.id;
    if (latest) await api.cancel(latest);
    await api.prefs({indent: initialIndent === 4 ? 4 : 2});
    const id = await api.start('format', {text: '{}', indent: 2});
    const done = await api.result(id);
    if (done?.managedFile) await api.reveal(id);
    const formatted = done?.result?.formatted;
    return typeof formatted === 'string' ? formatted : stamp ?? '';
  } finally {
    stop?.();
  }
}

export async function chooseFile(api: CapToolsPage) {
  if (api.preview) return null;
  const file = await api.choose('file');
  // @ts-expect-error The picker does not accept arbitrary route names.
  await api.choose('save');
  return file;
}
