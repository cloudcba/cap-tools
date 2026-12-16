import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const chrome = process.env.CAP_TOOLS_CHROME;
const run = promisify(execFile);

test('message author styling does not select emphasis in nested chat content', async () => {
  const stylesheet = await readFile(new URL('../renderer/chat-extra.css', import.meta.url), 'utf8');
  assert.doesNotMatch(stylesheet, /\.chat-stage \.chat-message\s+strong\s*\{/);
  assert.match(stylesheet, /\.chat-message>strong,\.chat-stage \.chat-message-head>strong\{font-size:var\(--font-size-caption\)/);
});

test('chat emphasis keeps the surrounding type size and color in the actual CSS cascade', {
  skip: !chrome && 'Set CAP_TOOLS_CHROME to a Chromium executable to exercise computed styles.',
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'cap-chat-typography-'));
  try {
    const index = await readFile(new URL('../renderer/index.html', import.meta.url), 'utf8');
    const stylesheets = [...index.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)]
      .map(([, href]) => new URL(href, new URL('../renderer/', import.meta.url)));
    const styles = await Promise.all(stylesheets.map(url => readFile(url, 'utf8')));
    const path = join(dir, 'chat.html');
    await writeFile(path, `<!doctype html><meta charset="utf-8"><style>${styles.join('\n')}</style>
      <main class="chat-stage chat-workspace">
        <article class="chat-message user"><div class="chat-message-head"><strong id="user">你</strong></div></article>
        <article class="chat-message assistant"><strong id="author">助手</strong>
          <div class="chat-text chat-md">
            <h2 class="chat-md-heading" id="heading">标题</h2>
            <p class="chat-md-paragraph" id="body">正文 <strong id="bold">强调</strong></p>
            <table class="chat-md-table"><tr><td id="cell">表格 <strong id="cell-bold">强调</strong></td></tr></table>
            <pre class="chat-md-scroll" id="code">console.log("中文");</pre>
          </div>
        </article>
      </main>
      <script>
        const s = id => getComputedStyle(document.getElementById(id));
        const size = id => parseFloat(s(id).fontSize);
        const emphasized = (bold, parent) => size(bold) === size(parent)
          && s(bold).color === s(parent).color && Number(s(bold).fontWeight) > Number(s(parent).fontWeight);
        const data = {
          size: size('body'),
          bodyEmphasis: emphasized('bold', 'body'),
          tableEmphasis: emphasized('cell-bold', 'cell'),
          compactLabels: size('user') === size('author') && size('author') < size('body'),
          readableLeading: parseFloat(s('body').lineHeight) > size('body') * 1.6,
          headingHierarchy: size('heading') > size('body'),
          systemFont: s('body').fontFamily.includes('Microsoft YaHei') && s('body').fontFamily.includes('PingFang SC'),
          monospace: s('code').fontFamily.includes('monospace'),
        };
        document.body.textContent = 'CAP_TEST:' + JSON.stringify(data);
      </script>`);
    for (const theme of ['light', 'dark']) {
      const { stdout } = await run(chrome, [
        '--headless', '--no-sandbox', '--disable-gpu', '--no-first-run',
        `--user-data-dir=${join(dir, theme)}`, ...(theme === 'dark' ? ['--force-dark-mode'] : []),
        '--dump-dom', pathToFileURL(path).href,
      ], { timeout: 20_000 });
      const result = /CAP_TEST:(\{[^<]+\})/.exec(stdout);
      assert.ok(result, `Chromium did not return style results for ${theme}`);
      assert.deepEqual(JSON.parse(result[1]), {
        size: 15, bodyEmphasis: true, tableEmphasis: true, compactLabels: true, readableLeading: true,
        headingHierarchy: true, systemFont: true, monospace: true,
      });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
