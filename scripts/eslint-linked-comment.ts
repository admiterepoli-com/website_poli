import type { AST, ESLint, Rule } from 'eslint';

interface Comment {
  readonly type: string;
  readonly value: string;
  readonly range?: AST.Range | undefined;
  readonly loc?: AST.SourceLocation | null | undefined;
}

const SOURCE_LINK = /https?:\/\/[^\s/]|docs\/adr\/\w/;
const TOOL_DIRECTIVE = /^[\s*]*(?:eslint-|@ts-|@vitest-|prettier-ignore)|^\/\s*<reference\s/;
const LINE_BREAK_AND_INDENT = /^\r?\n[ \t]*$/;

function isCheckedComment({ type, value }: Comment): boolean {
  return type !== 'Shebang' && !TOOL_DIRECTIVE.test(value);
}

function startsItsLine([start]: AST.Range, source: string): boolean {
  const lineStart = source.lastIndexOf('\n', start - 1) + 1;
  return source.slice(lineStart, start).trim() === '';
}

function continuesLineComment(previous: Comment | undefined, next: Comment, source: string): boolean {
  if (previous?.type !== 'Line' || next.type !== 'Line' || !previous.range || !next.range) return false;
  return (
    startsItsLine(previous.range, source) &&
    LINE_BREAK_AND_INDENT.test(source.slice(previous.range[1], next.range[0]))
  );
}

function groupLineComments(comments: readonly Comment[], source: string): [Comment, ...Comment[]][] {
  const groups: [Comment, ...Comment[]][] = [];
  for (const comment of comments) {
    const group = groups.at(-1);
    if (group && continuesLineComment(group.at(-1), comment, source)) group.push(comment);
    else groups.push([comment]);
  }
  return groups;
}

const linkedComment: Rule.RuleModule = {
  meta: {
    type: 'suggestion',
    docs: { description: 'Require every comment to link its source' },
    messages: {
      unlinked:
        'Comment without a source link. If it says what the code does, rename or refactor until the code says it. If it says how the code behaves, write a test. If it records an outside constraint, link its source (a URL or `docs/adr/…`).',
    },
    schema: [],
  },
  create(context) {
    const reportUnlinked = (group: readonly [Comment, ...Comment[]]): void => {
      const [{ loc }] = group;
      if (loc && !group.some(({ value }) => SOURCE_LINK.test(value))) {
        context.report({ loc, messageId: 'unlinked' });
      }
    };

    return {
      Program() {
        const { sourceCode } = context;
        const comments = sourceCode.getAllComments().filter(isCheckedComment);
        groupLineComments(comments, sourceCode.text).forEach(reportUnlinked);
      },
      AstroHTMLComment(node: Rule.Node) {
        const value = context.sourceCode.getText(node).slice('<!--'.length, -'-->'.length);
        const comment = { type: 'AstroHTMLComment', value, loc: node.loc };
        if (isCheckedComment(comment)) reportUnlinked([comment]);
      },
    };
  },
};

export const commentsPlugin: ESLint.Plugin = { rules: { 'linked-comment': linkedComment } };
