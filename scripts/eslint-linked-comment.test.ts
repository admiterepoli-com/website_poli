import { resolve } from 'node:path';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

const RULE = 'comments/linked-comment';
const site = new ESLint({ cwd: resolve('.') });
const functions = new ESLint({ cwd: resolve('functions') });

async function unlinkedCommentLines(code: string, filePath = 'src/lib/example.ts', eslint = site) {
  const results = await eslint.lintText(code, { filePath: resolve(filePath) });
  const fatal = results.flatMap(({ messages }) => messages).find((message) => message.fatal);
  if (fatal) throw new Error(`ESLint could not lint ${filePath}: ${fatal.message}`);
  return results.flatMap(({ messages }) =>
    messages.filter(({ ruleId }) => ruleId === RULE).map(({ line }) => line),
  );
}

describe('linked-comment', () => {
  it.each([
    ['a line comment', '// Adds one.\nexport const a = 1;\n'],
    ['a trailing comment', 'export const a = 1; // one\n'],
    ['a JSDoc block', '/** The first value. */\nexport const a = 1;\n'],
    ['a multi-line JSDoc block', '/**\n * The first value.\n */\nexport const a = 1;\n'],
    ['a directive name in the middle of a sentence', '// Not for eslint-disable.\nexport const a = 1;\n'],
    ['a bare URL scheme', '// Strips https:// from it.\nexport const a = 1;\n'],
    ['the ADR folder without a file', '// See docs/adr/.\nexport const a = 1;\n'],
  ])('rejects %s without a link', async (_name, code) => {
    expect(await unlinkedCommentLines(code)).toEqual([1]);
  });

  it.each([
    ['a line comment with a URL', '// Limit: https://docs.stripe.com/api\nexport const a = 1;\n'],
    [
      'a JSDoc block with a URL',
      '/**\n * Limit.\n * @see https://docs.stripe.com/api\n */\nexport const a = 1;\n',
    ],
    ['an ADR path', '// See docs/adr/0003-prices-by-lookup-key.md\nexport const a = 1;\n'],
    ['consecutive lines with the link on the last', '// Limit,\n// from\n// https://docs.stripe.com/api\n'],
    ['consecutive lines with Windows line endings', '// Limit,\r\n// https://docs.stripe.com/api\r\n'],
    ['an eslint directive', '// eslint-disable-next-line no-console\nconsole.log(1);\n'],
    ['a block eslint directive', '/* eslint-disable no-console */\nconsole.log(1);\n'],
    ['a TypeScript directive', '// @ts-expect-error\nexport const a: string = 1;\n'],
    ['a reference directive', '/// <reference types="node" />\nexport const a = 1;\n'],
    ['a Vitest directive', '/** @vitest-environment node */\nexport const a = 1;\n'],
    ['a Prettier directive', '// prettier-ignore\nexport const a = 1;\n'],
    ['a shebang', '#!/usr/bin/env node\nexport const a = 1;\n'],
    ['comment markers inside a string', "export const a = '// not a comment';\n"],
  ])('accepts %s', async (_name, code) => {
    expect(await unlinkedCommentLines(code)).toEqual([]);
  });

  it('reports consecutive unlinked lines once, and separate comments one by one', async () => {
    const code = '// One\n// comment.\nexport const a = 1;\n\n// Another.\n\n// A third.\n';
    expect(await unlinkedCommentLines(code)).toEqual([1, 5, 7]);
  });

  it('does not let a link or a directive cover a neighbouring comment', async () => {
    expect(await unlinkedCommentLines('// https://docs.stripe.com/api\n\n// Adds one.\n')).toEqual([3]);
    expect(await unlinkedCommentLines('// Adds one.\n// prettier-ignore\nexport const a = 1;\n')).toEqual([
      1,
    ]);
  });

  it('does not group a trailing comment with a line comment on the next line', async () => {
    expect(
      await unlinkedCommentLines('export const a = 1; // https://docs.stripe.com/api\n// Adds one.\n'),
    ).toEqual([2]);
    expect(
      await unlinkedCommentLines('export const a = 1; // Adds one.\n// https://docs.stripe.com/api\n'),
    ).toEqual([1]);
  });

  it('checks every kind of comment in an Astro file', async () => {
    const code = [
      '---',
      '// frontmatter',
      '---',
      '<!-- markup -->',
      '<!-- prettier-ignore -->',
      '<!-- https://docs.astro.build -->',
      '<div>{/* expression */}</div>',
      '<script>',
      '  // script',
      '  console.log(1);',
      '</script>',
      '',
    ].join('\n');
    const lines = await unlinkedCommentLines(code, 'src/components/Example.astro');
    expect(lines.sort((a, b) => a - b)).toEqual([2, 4, 7, 9]);
  });

  it('rejects a bare URL scheme right before the Astro HTML comment end', async () => {
    expect(await unlinkedCommentLines('<!-- https://-->\n', 'src/components/Example.astro')).toEqual([1]);
  });

  it('tells the author how to fix the cause', async () => {
    const [result] = await site.lintText('// Adds one.\n', { filePath: resolve('src/lib/example.ts') });
    expect(result?.messages[0]?.message).toBe(
      'Comment without a source link. If it says what the code does, rename or refactor until the code says it. If it says how the code behaves, write a test. If it records an outside constraint, link its source (a URL or `docs/adr/…`).',
    );
  });
});

describe('the ESLint configs', () => {
  const UNLINKED = '/** The plan. */\nexport interface Plan {\n  id: string;\n}\n';

  it('apply the rule to the shared type declarations', async () => {
    expect(await unlinkedCommentLines(UNLINKED, 'shared/checkout.d.ts')).toEqual([1]);
  });

  it('apply the rule to the Cloud Functions', async () => {
    expect(await unlinkedCommentLines(UNLINKED, 'functions/src/plan.ts', functions)).toEqual([1]);
  });

  it.each([
    ['src/lib/example.ts', UNLINKED, 1],
    ['src/components/Example.astro', `---\n${UNLINKED}---\n`, 2],
  ])('still lint %s after the Cloud Functions config has loaded', async (filePath, code, line) => {
    await functions.lintText(UNLINKED, { filePath: resolve('functions/src/plan.ts') });
    expect(await unlinkedCommentLines(code, filePath)).toEqual([line]);
  });

  it('fail the test when ESLint cannot parse the code', async () => {
    await expect(unlinkedCommentLines('export const = 1;\n')).rejects.toThrow('Parsing error');
  });
});
