import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';

import { listFiles } from './list-files.ts';

type Sources = Readonly<Record<string, string>>;
type AllowedDuplicates = Readonly<Record<string, readonly string[]>>;

const SITE_DIRS = ['src', 'shared', 'scripts', 'tests'];
const FUNCTIONS_DIRS = ['functions/src'];

const ALLOWED_IN_SITE: AllowedDuplicates = {
  bindPlanPicker: ['src/lib/firebase/plans.ts', 'src/scripts/profile/plan.ts'],
  selectAnswer: ['src/lib/exam/render.ts', 'src/lib/exam/state.ts'],
  serve: ['scripts/seo-report.ts', 'scripts/visual.ts'],
  sha: ['scripts/seo-report.ts', 'scripts/seo-snapshot.ts'],
  showError: ['src/lib/firebase/modal.ts', 'src/scripts/contact-form.ts', 'src/scripts/pdf-viewer.ts'],
  switchTab: ['src/lib/exam/render.ts', 'src/lib/exam/state.ts'],
};

function topLevelFunctionNames(file: string, source: string): Set<string> {
  const { statements } = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
  const names = statements.flatMap((statement) => {
    if (ts.isFunctionDeclaration(statement)) return statement.name ? [statement.name.text] : [];
    if (!ts.isVariableStatement(statement)) return [];
    return statement.declarationList.declarations.flatMap(({ name, initializer }) =>
      ts.isIdentifier(name) && initializer && ts.isArrowFunction(initializer) ? [name.text] : [],
    );
  });
  return new Set(names);
}

function findDuplicateFunctions(sources: Sources): Map<string, string[]> {
  const filesByName = new Map<string, string[]>();
  for (const [file, source] of Object.entries(sources)) {
    for (const name of topLevelFunctionNames(file, source)) {
      const isScriptEntryPoint = name === 'main' && file.startsWith('scripts/');
      if (!isScriptEntryPoint) filesByName.set(name, [...(filesByName.get(name) ?? []), file]);
    }
  }
  return new Map([...filesByName].filter(([, files]) => files.length > 1));
}

function duplicateFunctionProblems(sources: Sources, allowed: AllowedDuplicates = {}): string[] {
  const duplicates = findDuplicateFunctions(sources);

  const newDuplicates = [...duplicates].flatMap(([name, files]) => {
    const allowedFiles = files.filter((file) => allowed[name]?.includes(file));
    const [original, ...copies] = [...allowedFiles, ...files.filter((file) => !allowedFiles.includes(file))];
    return copies
      .filter((file) => !allowedFiles.includes(file))
      .map(
        (file) =>
          `\`${name}\` is declared in both \`${original}\` and \`${file}\`. If they do the same thing, move it to a shared module and import it from both. If they do different things, give them names that say how they differ.`,
      );
  });
  const outdatedEntries = Object.entries(allowed).flatMap(([name, files]) =>
    files
      .filter((file) => !duplicates.get(name)?.includes(file))
      .map((file) => `\`${name}\` in \`${file}\` is no longer a duplicate. Remove it from the allowed list.`),
  );
  return [...newDuplicates, ...outdatedEntries];
}

function readSources(dirs: readonly string[]): Sources {
  const files = dirs
    .flatMap((dir) => listFiles(dir).map((file) => join(dir, file)))
    .filter((file) => file.endsWith('.ts'))
    .sort();
  return Object.fromEntries(files.map((file) => [file, readFileSync(file, 'utf8')]));
}

describe('functions declared in two files', () => {
  it('has none in the site, scripts and tests outside the allowed list', () => {
    expect(duplicateFunctionProblems(readSources(SITE_DIRS), ALLOWED_IN_SITE)).toEqual([]);
  });

  it('has none in the Cloud Functions', () => {
    expect(duplicateFunctionProblems(readSources(FUNCTIONS_DIRS))).toEqual([]);
  });
});

describe('duplicateFunctionProblems', () => {
  const ORIGINAL = 'export function readKey(): string { return "a"; }';

  it.each([
    'function readKey() {}',
    'export async function readKey() {}',
    'const readKey = () => "a";',
    'export const readKey = async (): Promise<string> => "a";',
  ])('fails on a second file with %s', (copy) => {
    expect(duplicateFunctionProblems({ 'src/a.ts': ORIGINAL, 'tests/b.ts': copy })).toEqual([
      '`readKey` is declared in both `src/a.ts` and `tests/b.ts`. If they do the same thing, move it to a shared module and import it from both. If they do different things, give them names that say how they differ.',
    ]);
  });

  it.each([
    "import { readKey } from '../src/a'; readKey();",
    'function other() { function readKey() {} readKey(); }',
    'const readKey = "a";',
  ])('passes on a second file with %s', (source) => {
    expect(duplicateFunctionProblems({ 'src/a.ts': ORIGINAL, 'tests/b.ts': source })).toEqual([]);
  });

  it('allows a main function in every script, but not elsewhere', () => {
    const main = 'function main() {}';
    expect(duplicateFunctionProblems({ 'scripts/a.ts': main, 'scripts/b.ts': main })).toEqual([]);
    expect(duplicateFunctionProblems({ 'src/a.ts': main, 'src/b.ts': main })).toHaveLength(1);
  });

  it('allows only the listed files, and asks to remove entries that are no longer needed', () => {
    const allowed = { readKey: ['src/a.ts', 'src/b.ts'] };
    const listed = { 'src/a.ts': ORIGINAL, 'src/b.ts': ORIGINAL };

    expect(duplicateFunctionProblems(listed, allowed)).toEqual([]);
    expect(duplicateFunctionProblems({ ...listed, 'src/c.ts': ORIGINAL }, allowed)).toEqual([
      expect.stringContaining('both `src/a.ts` and `src/c.ts`'),
    ]);
    expect(duplicateFunctionProblems({ 'src/a.ts': ORIGINAL }, allowed)).toEqual([
      '`readKey` in `src/a.ts` is no longer a duplicate. Remove it from the allowed list.',
      '`readKey` in `src/b.ts` is no longer a duplicate. Remove it from the allowed list.',
    ]);
  });
});
