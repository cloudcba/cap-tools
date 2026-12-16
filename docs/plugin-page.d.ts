/** Read-only declaration of the public Cap Tools page bridge, SDK v1. */
export type CapToolsInput = Record<string, unknown>;
export type CapToolsPrefs = Record<string, string | number | boolean>;
export type CapToolsAppearance = Readonly<{theme: 'light' | 'dark'; locale: string}>;
export type CapToolsInfo = Readonly<{
  id: string;
  version: string;
  name: string;
  commands: ReadonlyArray<Readonly<{id: string; title: string}>>;
}>;
export type CapToolsRun = Readonly<{
  id: string;
  command: string;
  status: string;
  started: string;
  result: CapToolsInput | null;
  error?: string | null;
  managedFile?: string;
}>;
export type CapToolsRuntimeStatus =
  | Readonly<{ok: true; version?: string; managed?: boolean}>
  | Readonly<{ok: false; error: string; code?: string; managed?: boolean}>;
export type CapToolsModelMessage = Readonly<{role: 'user' | 'assistant'; content: string}>;
export type CapToolsModelResult = Readonly<{status: 'ok'; text: string} | {status: 'cancelled'}>;

interface CapToolsCommonPage {
  appearance?(): Promise<CapToolsAppearance>;
  onAppearanceChanged?(listener: (appearance: CapToolsAppearance) => void): () => void;
  info(): Promise<CapToolsInfo>;
  prefs(): Promise<CapToolsPrefs>;
  records(): Promise<ReadonlyArray<CapToolsRun>>;
  status(): Promise<CapToolsRuntimeStatus>;
}
export interface CapToolsInstalledPage extends CapToolsCommonPage {
  readonly preview?: false;
  choose(kind: 'file' | 'directory'): Promise<string | null>;
  start(command: string, input: CapToolsInput): Promise<string>;
  result(runId: string): Promise<(CapToolsRun & Readonly<{progress: number | null}>) | null>;
  cancel(runId: string): Promise<boolean>;
  reveal(runId: string): Promise<void>;
  prefs(): Promise<CapToolsPrefs>;
  prefs(value: CapToolsPrefs): Promise<CapToolsPrefs>;
  artifactText?(runId: string, type: string, version: number): Promise<string>;
  /** Requires the configured model bridge, active page and per-request confirmation. */
  modelChat?(messages: ReadonlyArray<CapToolsModelMessage>): Promise<CapToolsModelResult>;
}
export interface CapToolsDraftPage extends CapToolsCommonPage {
  readonly preview: true;
  // Draft previews are read-only. Runtime stubs reject and are intentionally
  // excluded from the callable draft surface.
}
export type CapToolsPage = CapToolsInstalledPage | CapToolsDraftPage;
declare global {
  interface Window {
    readonly capTools?: CapToolsPage;
  }
}
