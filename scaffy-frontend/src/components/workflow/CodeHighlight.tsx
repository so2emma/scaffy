import React, { useMemo } from 'react';

const JAVA_KEYWORDS = new Set([
  'package',
  'import',
  'public',
  'private',
  'protected',
  'class',
  'interface',
  'record',
  'enum',
  'extends',
  'implements',
  'static',
  'final',
  'void',
  'return',
  'if',
  'else',
  'for',
  'while',
  'do',
  'switch',
  'case',
  'default',
  'break',
  'continue',
  'try',
  'catch',
  'finally',
  'throw',
  'throws',
  'new',
  'this',
  'super',
  'instanceof',
  'var',
  'true',
  'false',
  'null',
  'boolean',
  'int',
  'long',
  'double',
  'float',
  'byte',
  'short',
  'char',
]);

type TokenKind = 'plain' | 'comment' | 'string' | 'annotation' | 'keyword' | 'type' | 'number' | 'key';

interface Token {
  kind: TokenKind;
  text: string;
}

const TOKEN_CLASSES: Record<TokenKind, string> = {
  plain: 'text-content',
  comment: 'text-subtle italic',
  string: 'text-emerald-600 dark:text-emerald-400',
  annotation: 'text-amber-600 dark:text-amber-400',
  keyword: 'text-indigo-600 dark:text-indigo-400 font-medium',
  type: 'text-sky-600 dark:text-sky-400',
  number: 'text-rose-600 dark:text-rose-400',
  key: 'text-sky-600 dark:text-sky-400 font-medium',
};

function tokenizeJava(code: string): Token[] {
  const tokens: Token[] = [];
  const regex =
    /(\/\*[\s\S]*?\*\/|\/\/[^\n]*|"(?:\\.|[^"\\])*"|@[A-Za-z_][A-Za-z0-9_]*|\b\d+(?:_\d+)*(?:\.\d+)?[LlFfDd]?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(code)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ kind: 'plain', text: code.slice(lastIndex, match.index) });
    }
    const text = match[0];
    let kind: TokenKind = 'plain';
    if (text.startsWith('/*') || text.startsWith('//')) {
      kind = 'comment';
    } else if (text.startsWith('"')) {
      kind = 'string';
    } else if (text.startsWith('@')) {
      kind = 'annotation';
    } else if (/^\d/.test(text)) {
      kind = 'number';
    } else if (JAVA_KEYWORDS.has(text)) {
      kind = 'keyword';
    } else if (/^[A-Z][A-Za-z0-9_]*$/.test(text)) {
      kind = 'type';
    }
    tokens.push({ kind, text });
    lastIndex = match.index + text.length;
  }

  if (lastIndex < code.length) {
    tokens.push({ kind: 'plain', text: code.slice(lastIndex) });
  }
  return tokens;
}

function tokenizeProperties(code: string): Token[] {
  const tokens: Token[] = [];
  const lines = code.split('\n');
  lines.forEach((line, idx) => {
    const suffix = idx < lines.length - 1 ? '\n' : '';
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#') || trimmed.startsWith('!')) {
      tokens.push({ kind: 'comment', text: line + suffix });
      return;
    }
    const eq = line.indexOf('=');
    if (eq > 0) {
      tokens.push({ kind: 'key', text: line.slice(0, eq) });
      tokens.push({ kind: 'plain', text: '=' });
      tokens.push({ kind: 'string', text: line.slice(eq + 1) + suffix });
      return;
    }
    tokens.push({ kind: 'plain', text: line + suffix });
  });
  return tokens;
}

export const CodeHighlight: React.FC<{
  code: string;
  filePath: string;
  testId?: string;
}> = ({ code, filePath, testId }) => {
  const isProperties = filePath.toLowerCase().endsWith('.properties');
  const tokens = useMemo(
    () => (isProperties ? tokenizeProperties(code) : tokenizeJava(code)),
    [code, isProperties],
  );
  const lineCount = useMemo(() => Math.max(1, code.split('\n').length), [code]);

  return (
    <div className="scroll-thin flex h-full overflow-auto bg-surface-2 font-mono text-[0.72rem] leading-[1.55]">
      <div
        aria-hidden="true"
        className="sticky left-0 z-[1] select-none border-r border-border/70 bg-surface-2/95 px-2.5 py-3 text-right text-[0.65rem] text-subtle"
      >
        {Array.from({ length: lineCount }, (_, i) => (
          <div key={i + 1}>{i + 1}</div>
        ))}
      </div>
      <pre data-testid={testId} className="m-0 flex-1 whitespace-pre px-3 py-3 text-content">
        {tokens.map((tok, i) =>
          tok.kind === 'plain' ? (
            <React.Fragment key={i}>{tok.text}</React.Fragment>
          ) : (
            <span key={i} className={TOKEN_CLASSES[tok.kind]}>
              {tok.text}
            </span>
          ),
        )}
      </pre>
    </div>
  );
};
