import React, { useEffect, useMemo, useRef } from 'react';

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

/** Splits flat tokens (which may contain newlines inside block comments) into per-line token arrays. */
function splitTokensByLine(tokens: Token[]): Token[][] {
  const lines: Token[][] = [[]];
  for (const tok of tokens) {
    if (!tok.text.includes('\n')) {
      if (tok.text.length > 0) lines[lines.length - 1].push(tok);
      continue;
    }
    const parts = tok.text.split('\n');
    parts.forEach((part, idx) => {
      if (idx > 0) lines.push([]);
      if (part.length > 0) lines[lines.length - 1].push({ kind: tok.kind, text: part });
    });
  }
  return lines;
}

export const CodeHighlight: React.FC<{
  code: string;
  filePath: string;
  testId?: string;
  highlightRange?: { startLine: number; endLine: number } | null;
  compact?: boolean;
}> = ({ code, filePath, testId, highlightRange, compact = false }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const isProperties = filePath.toLowerCase().endsWith('.properties');
  const lines = useMemo(
    () => splitTokensByLine(isProperties ? tokenizeProperties(code) : tokenizeJava(code)),
    [code, isProperties],
  );

  useEffect(() => {
    if (!highlightRange || !containerRef.current) return;
    const target = containerRef.current.querySelector<HTMLElement>(
      `[data-line="${highlightRange.startLine}"]`,
    );
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    }
  }, [highlightRange?.startLine, highlightRange?.endLine, filePath, highlightRange]);

  return (
    <div
      ref={containerRef}
      className={`scroll-thin h-full overflow-auto bg-surface-2 font-mono ${
        compact ? 'text-[0.68rem] leading-[1.45]' : 'text-[0.72rem] leading-[1.55]'
      }`}
    >
      <div data-testid={testId} className="min-w-max py-2">
        {lines.map((lineTokens, idx) => {
          const lineNum = idx + 1;
          const isHighlighted =
            highlightRange != null &&
            lineNum >= highlightRange.startLine &&
            lineNum <= highlightRange.endLine;
          return (
            <div
              key={lineNum}
              data-line={lineNum}
              data-highlighted={isHighlighted ? 'true' : undefined}
              className={`flex transition-colors ${
                isHighlighted
                  ? 'border-l-2 border-accent bg-accent/12'
                  : 'border-l-2 border-transparent hover:bg-surface-3/40'
              }`}
            >
              <span
                aria-hidden="true"
                className={`sticky left-0 z-[1] w-10 shrink-0 select-none border-r border-border/60 pr-2.5 text-right text-[0.65rem] ${
                  isHighlighted
                    ? 'bg-accent/15 font-semibold text-accent'
                    : 'bg-surface-2/95 text-subtle'
                }`}
              >
                {lineNum}
              </span>
              <span className="flex-1 whitespace-pre px-3 text-content">
                {lineTokens.length === 0
                  ? ' '
                  : lineTokens.map((tok, i) =>
                      tok.kind === 'plain' ? (
                        <React.Fragment key={i}>{tok.text}</React.Fragment>
                      ) : (
                        <span key={i} className={TOKEN_CLASSES[tok.kind]}>
                          {tok.text}
                        </span>
                      ),
                    )}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
