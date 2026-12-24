export interface InteractiveWhiteboardStep {
  board: string;
  speech: string;
  note: string;
  emphasis: string[];
  simplifications: Array<{ from: string; to: string }>;
  zone?: 'header' | 'left-visual' | 'right-math' | 'bottom-summary';
  highlights?: Array<{ text: string; color: 'emerald' | 'sky' | 'amber' | 'rose' }>;
  visual?: {
    type: 'triangle' | 'bars' | 'diagram' | 'none';
    triangle?: {
      rightAngle?: boolean;
      angleLabel?: string;
      opposite?: { label: string; color?: string };
      adjacent?: { label: string; color?: string };
      hypotenuse?: { label: string; color?: string };
      contextScene?: 'tree-shadow' | 'ramp' | 'none';
    };
    bars?: { total: number; filled: number; label?: string; color?: string };
    nodes?: Array<{ id: string; label: string; color?: string }>;
    edges?: Array<{ from: string; to: string; label?: string }>;
  };
  checkQuestion?: {
    question: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  };
  diagram?: {
    nodes: Array<{ id: string; label: string; level: number }>;
    links: Array<{ from: string; to: string; label: string }>;
  };
}

const WHITEBOARD_ZONES = ['header', 'left-visual', 'right-math', 'bottom-summary'] as const;
const HIGHLIGHT_COLORS = ['emerald', 'sky', 'amber', 'rose'] as const;

function safeSvgColor(value: unknown): string | undefined {
  return typeof value === 'string' && /^(?:#[\da-f]{3}(?:[\da-f]{3})?|[a-z]{3,20})$/i.test(value)
    ? value
    : undefined;
}

function sanitizeVisual(value: unknown): InteractiveWhiteboardStep['visual'] | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const source = value as Record<string, unknown>;
  if (!['triangle', 'bars', 'diagram', 'none'].includes(String(source.type))) return undefined;
  const type = source.type as NonNullable<InteractiveWhiteboardStep['visual']>['type'];
  let triangle: NonNullable<InteractiveWhiteboardStep['visual']>['triangle'];
  if (type === 'triangle' && source.triangle && typeof source.triangle === 'object') {
    const raw = source.triangle as Record<string, unknown>;
    const readSide = (side: unknown): NonNullable<NonNullable<InteractiveWhiteboardStep['visual']>['triangle']>['opposite'] => {
      if (!side || typeof side !== 'object') return undefined;
      const item = side as { label?: unknown; color?: unknown };
      if (typeof item.label !== 'string' || !item.label.trim()) return undefined;
      const color = safeSvgColor(item.color);
      return { label: item.label.trim(), ...(color ? { color } : {}) };
    };
    triangle = {
      ...(typeof raw.rightAngle === 'boolean' ? { rightAngle: raw.rightAngle } : {}),
      ...(typeof raw.angleLabel === 'string' && raw.angleLabel.trim() ? { angleLabel: raw.angleLabel.trim() } : {}),
      ...(readSide(raw.opposite) ? { opposite: readSide(raw.opposite) } : {}),
      ...(readSide(raw.adjacent) ? { adjacent: readSide(raw.adjacent) } : {}),
      ...(readSide(raw.hypotenuse) ? { hypotenuse: readSide(raw.hypotenuse) } : {}),
      ...(raw.contextScene === 'tree-shadow' || raw.contextScene === 'ramp' || raw.contextScene === 'none'
        ? { contextScene: raw.contextScene }
        : {}),
    };
  }

  let bars: NonNullable<InteractiveWhiteboardStep['visual']>['bars'];
  if (type === 'bars' && source.bars && typeof source.bars === 'object') {
    const raw = source.bars as { total?: unknown; filled?: unknown; label?: unknown; color?: unknown };
    if (
      typeof raw.total === 'number' && Number.isInteger(raw.total) && raw.total > 0 && raw.total <= 100 &&
      typeof raw.filled === 'number' && Number.isInteger(raw.filled) && raw.filled >= 0 && raw.filled <= raw.total
    ) {
      const color = safeSvgColor(raw.color);
      bars = {
        total: raw.total,
        filled: raw.filled,
        ...(typeof raw.label === 'string' ? { label: raw.label.trim() } : {}),
        ...(color ? { color } : {}),
      };
    }
  }

  let nodes: NonNullable<InteractiveWhiteboardStep['visual']>['nodes'];
  let edges: NonNullable<InteractiveWhiteboardStep['visual']>['edges'];
  if (type === 'diagram' && Array.isArray(source.nodes) && source.nodes.length > 0 && source.nodes.length <= 10) {
    nodes = source.nodes.flatMap((node, index) => {
      if (!node || typeof node !== 'object') return [];
      const item = node as { id?: unknown; label?: unknown; color?: unknown };
      if (typeof item.label !== 'string' || !item.label.trim()) return [];
      const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `visual-node-${index + 1}`;
      const color = safeSvgColor(item.color);
      return [{ id, label: item.label.trim(), ...(color ? { color } : {}) }];
    });
    const nodeIds = new Set(nodes.map((node) => node.id));
    edges = Array.isArray(source.edges)
      ? source.edges.flatMap((edge) => {
        if (!edge || typeof edge !== 'object') return [];
        const item = edge as { from?: unknown; to?: unknown; label?: unknown };
        if (typeof item.from !== 'string' || typeof item.to !== 'string' || !nodeIds.has(item.from) || !nodeIds.has(item.to)) return [];
        return [{ from: item.from, to: item.to, ...(typeof item.label === 'string' ? { label: item.label.trim() } : {}) }];
      }).slice(0, 16)
      : [];
  }

  return {
    type,
    ...(triangle ? { triangle } : {}),
    ...(bars ? { bars } : {}),
    ...(nodes ? { nodes, edges: edges || [] } : {}),
  };
}

function sanitizeCheckQuestion(value: unknown): InteractiveWhiteboardStep['checkQuestion'] | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const item = value as { question?: unknown; options?: unknown; correctIndex?: unknown; explanation?: unknown };
  if (
    typeof item.question !== 'string' || !item.question.trim() ||
    !Array.isArray(item.options) || item.options.length < 2 || item.options.length > 6 ||
    !item.options.every((option) => typeof option === 'string' && option.trim()) ||
    typeof item.correctIndex !== 'number' || !Number.isInteger(item.correctIndex) ||
    item.correctIndex < 0 || item.correctIndex >= item.options.length
  ) return undefined;
  return {
    question: item.question.trim(),
    options: item.options.map((option: string) => option.trim()),
    correctIndex: item.correctIndex,
    explanation: typeof item.explanation === 'string' ? item.explanation.trim() : '',
  };
}

// Sanitizes invalid backslashes inside JSON strings before parsing.
// Replaces LaTeX commands like \neq, \frac, \alpha, \beta, etc. that
// the AI might put inside JSON strings, causing JSON.parse to fail.
function sanitizeJsonStrings(text: string): string {
  let inString = false;
  let escaped = false;
  let result = '';

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (!inString) {
      result += character;
      if (character === '"') inString = true;
      continue;
    }

    if (escaped) {
      result += character;
      escaped = false;
      continue;
    }
    if (character === '\\') {
      const next = text[index + 1];
      const isLatexCommand = /^(?:frac|sqrt|text|theta|beta|alpha|Delta|delta|neq|times|cdot|sum|int|partial|infty|right|left|begin|end|mathbb|mathbf|mathrm|log|ln|sin|cos|tan|mu|nu|rho|omega|lambda|phi|psi|epsilon|sigma)\b/i.test(text.slice(index + 1));
      if (isLatexCommand) {
        result += '\\\\';
      } else if (next && '"\\/'.includes(next)) {
        result += character;
        escaped = true;
      } else if (next === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(index + 2, index + 6))) {
        result += character;
        escaped = true;
      } else {
        result += '\\\\';
      }
      continue;
    }
    if (character === '"') inString = false;
    result += character;
  }

  return result;
}

function removeTrailingCommas(text: string): string {
  let result = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      result += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') {
      inString = true;
      result += character;
    } else if (character === ',') {
      let next = index + 1;
      while (next < text.length && /\s/.test(text[next])) next += 1;
      if (text[next] !== '}' && text[next] !== ']') result += character;
    } else {
      result += character;
    }
  }
  return result;
}

function parseJsonWithRepair(text: string): unknown | null {
  const sanitized = sanitizeJsonStrings(text);
  try {
    return JSON.parse(sanitized);
  } catch {
    try {
      return JSON.parse(removeTrailingCommas(sanitized));
    } catch {
      return null;
    }
  }
}

export interface InteractiveWhiteboardData {
  title: string;
  steps: InteractiveWhiteboardStep[];
}

export interface ParsedInteractiveWhiteboard {
  board: InteractiveWhiteboardData | null;
  cleanedText: string;
}

function extractJsonObjects(text: string): Array<{ value: unknown; source: string }> {
  const candidates: Array<{ value: unknown; source: string }> = [];
  const fencedBlocks = [...text.matchAll(/```(?:json|whiteboard)\s*([\s\S]*?)```/gi)];
  const sources = fencedBlocks.length > 0
    ? fencedBlocks.map((match) => ({ raw: match[1], source: match[0] }))
    : [];

  if (sources.length === 0) {
    for (let start = text.indexOf('{'); start >= 0; start = text.indexOf('{', start + 1)) {
      let depth = 0;
      let inString = false;
      let escaped = false;
      for (let index = start; index < text.length; index += 1) {
        const character = text[index];
        if (inString) {
          if (escaped) escaped = false;
          else if (character === '\\') escaped = true;
          else if (character === '"') inString = false;
        } else if (character === '"') inString = true;
        else if (character === '{') depth += 1;
        else if (character === '}') {
          depth -= 1;
          if (depth === 0) {
            sources.push({ raw: text.slice(start, index + 1), source: text.slice(start, index + 1) });
            break;
          }
        }
      }
    }
  }

  for (const candidate of sources) {
    const value = parseJsonWithRepair(candidate.raw);
    if (value) candidates.push({ value, source: candidate.source });
  }
  return candidates;
}

function validateWhiteboard(value: unknown): InteractiveWhiteboardData | null {
  if (Array.isArray(value)) {
    for (const entry of value) {
      const validated = validateWhiteboard(entry);
      if (validated) return validated;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const candidate = value as { title?: unknown; steps?: unknown };
  if (typeof candidate.title !== 'string' || !Array.isArray(candidate.steps)) return null;
  // One step is a cut or empty answer. It leaves the board stuck on "Step 1 of 1".
  if (candidate.steps.length < 2 || candidate.steps.length > 6) return null;

  const steps: InteractiveWhiteboardStep[] = [];
  for (const [index, step] of candidate.steps.entries()) {
    if (!step || typeof step !== 'object') return null;
    const item = step as {
      board?: unknown;
      speech?: unknown;
      note?: unknown;
      emphasis?: unknown;
      simplifications?: unknown;
      diagram?: unknown;
      zone?: unknown;
      highlights?: unknown;
      visual?: unknown;
      checkQuestion?: unknown;
    };
    if (typeof item.board !== 'string' || !item.board.trim() || typeof item.speech !== 'string' || !item.speech.trim()) return null;
    const board = item.board
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\n')
      .replace(/\\t/g, '\t')
      .trim();
    const speech = item.speech
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\n')
      .replace(/\\t/g, '\t')
      .trim();
    if (!board || !speech) return null;

    const emphasis = Array.isArray(item.emphasis)
      ? item.emphasis.filter((entry): entry is string => typeof entry === 'string' && Boolean(entry.trim())).slice(0, 6).map((entry) => entry.trim())
      : [];
    const simplifications = Array.isArray(item.simplifications)
      ? item.simplifications.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const change = entry as { from?: unknown; to?: unknown };
        return typeof change.from === 'string' && change.from.trim() && typeof change.to === 'string' && change.to.trim()
          ? [{ from: change.from.trim(), to: change.to.trim() }]
          : [];
      }).slice(0, 4)
      : [];

    const highlights = Array.isArray(item.highlights)
      ? item.highlights.flatMap((entry) => {
        if (!entry || typeof entry !== 'object') return [];
        const highlight = entry as { text?: unknown; color?: unknown };
        if (
          typeof highlight.text !== 'string' || !highlight.text.trim() ||
          !HIGHLIGHT_COLORS.includes(highlight.color as (typeof HIGHLIGHT_COLORS)[number])
        ) return [];
        return [{ text: highlight.text.trim(), color: highlight.color as (typeof HIGHLIGHT_COLORS)[number] }];
      }).slice(0, 8)
      : [];
    const visual = sanitizeVisual(item.visual);
    const checkQuestion = sanitizeCheckQuestion(item.checkQuestion);

    let diagram: InteractiveWhiteboardStep['diagram'];
    if (item.diagram && typeof item.diagram === 'object') {
      const source = item.diagram as { nodes?: unknown; links?: unknown };
      if (Array.isArray(source.nodes) && source.nodes.length > 0 && source.nodes.length <= 10) {
        const nodes = source.nodes.flatMap((node, index) => {
          if (!node || typeof node !== 'object') return [];
          const value = node as { id?: unknown; label?: unknown; level?: unknown };
          if (typeof value.label !== 'string' || !value.label.trim()) return [];
          const id = typeof value.id === 'string' && value.id.trim() ? value.id.trim() : `node-${index + 1}`;
          const level = typeof value.level === 'number' && Number.isInteger(value.level) ? Math.min(3, Math.max(0, value.level)) : 0;
          return [{ id, label: value.label.trim(), level }];
        });
        const nodeIds = new Set(nodes.map((node) => node.id));
        const links = Array.isArray(source.links)
          ? source.links.flatMap((link) => {
            if (!link || typeof link !== 'object') return [];
            const value = link as { from?: unknown; to?: unknown; label?: unknown };
            if (typeof value.from !== 'string' || typeof value.to !== 'string' || !nodeIds.has(value.from) || !nodeIds.has(value.to)) return [];
            return [{
              from: value.from,
              to: value.to,
              label: typeof value.label === 'string' ? value.label.trim() : '',
            }];
          }).slice(0, 16)
          : [];
        if (nodes.length > 0) diagram = { nodes, links };
      }
    }

    const zone = WHITEBOARD_ZONES.includes(item.zone as (typeof WHITEBOARD_ZONES)[number])
      ? item.zone as (typeof WHITEBOARD_ZONES)[number]
      : index === 0
        ? 'header'
        : index === candidate.steps.length - 1
          ? 'bottom-summary'
          : (visual && visual.type !== 'none') || item.diagram
            ? 'left-visual'
            : 'right-math';

    steps.push({
      board,
      speech,
      note: typeof item.note === 'string' ? item.note.trim() : '',
      emphasis,
      simplifications,
      zone,
      highlights,
      ...(visual ? { visual } : {}),
      ...(checkQuestion ? { checkQuestion } : {}),
      ...(diagram ? { diagram } : {}),
    });
  }

  return { title: candidate.title.trim() || 'Διαδραστικός πίνακας', steps };
}

function parseMarkdownDiagram(source: string): NonNullable<InteractiveWhiteboardStep['diagram']> | undefined {
  const arrowSequence = source.trim().split(/\s*(?:→|->)\s*/).map((label) => label.trim()).filter(Boolean).slice(0, 10);
  const entries = arrowSequence.length > 1
    ? arrowSequence.map((label) => ({ label, level: 0 }))
    : source.split('\n').flatMap((line) => {
      const match = line.match(/^(\s*)[-*]\s+(.+)$/);
      if (!match) return [];
      return [{ label: match[2].trim(), level: Math.min(3, Math.floor(match[1].length / 2)) }];
    }).slice(0, 10);
  if (entries.length < 2) return undefined;

  const nodes = entries.map((entry, index) => ({ id: `node-${index + 1}`, ...entry }));
  const links = nodes.flatMap((node, index) => {
    if (index === 0) return [];
    let parentIndex = index - 1;
    for (let candidate = index - 1; candidate >= 0; candidate -= 1) {
      if (nodes[candidate].level < node.level) {
        parentIndex = candidate;
        break;
      }
    }
    return [{ from: nodes[parentIndex].id, to: node.id, label: '' }];
  });
  return { nodes, links };
}

function parseMarkdownFallback(text: string): InteractiveWhiteboardData | null {
  const headingMatches = [...text.matchAll(/(?:^|\n)#{1,4}[ \t]*(?:Βήμα|Step)[ \t]*\d+[ \t]*[:：-]?[ \t]*([^\n]*)/gi)];
  if (headingMatches.length < 2 || headingMatches.length > 6) return null;

  const sections = headingMatches.map((heading, index) => {
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headingMatches[index + 1]?.index ?? text.length;
    return { title: heading[1].trim(), content: text.slice(start, end).trim() };
  });
  const steps: InteractiveWhiteboardStep[] = [];

  for (const [index, section] of sections.entries()) {
    const remainingFields = '(?:Εκφώνηση|Speech|Σημείωση|Note|Έμφαση|Emphasis|Απλοποίηση|Simplification|Διάγραμμα|Diagram)';
    const boardMatch = section.content.match(new RegExp(`(?:Πίνακας|Board)\\s*:\\s*([\\s\\S]*?)(?=${remainingFields}\\s*:|$)`, 'i'));
    const speechMatch = section.content.match(new RegExp(`(?:Εκφώνηση|Speech)\\s*:\\s*([\\s\\S]*?)(?=(?:Σημείωση|Note|Έμφαση|Emphasis|Απλοποίηση|Simplification|Διάγραμμα|Diagram)\\s*:|$)`, 'i'));
    const noteMatch = section.content.match(new RegExp(`(?:Σημείωση|Note)\\s*:\\s*([\\s\\S]*?)(?=(?:Έμφαση|Emphasis|Απλοποίηση|Simplification|Διάγραμμα|Diagram)\\s*:|$)`, 'i'));
    const emphasisMatch = section.content.match(new RegExp(`(?:Έμφαση|Emphasis)\\s*:\\s*([\\s\\S]*?)(?=(?:Απλοποίηση|Simplification|Διάγραμμα|Diagram)\\s*:|$)`, 'i'));
    const simplificationMatch = section.content.match(new RegExp(`(?:Απλοποίηση|Simplification)\\s*:\\s*([\\s\\S]*?)(?=(?:Διάγραμμα|Diagram)\\s*:|$)`, 'i'));
    const diagramMatch = section.content.match(/(?:Διάγραμμα|Diagram)\s*:\s*([\s\S]*)$/i);
    if (!boardMatch?.[1]?.trim() || !speechMatch?.[1]?.trim()) return null;
    const emphasis = emphasisMatch?.[1]
      ?.split(/[\n,;|]/)
      .map((term) => term.replace(/^\s*[-*]\s*/, '').trim())
      .filter(Boolean)
      .slice(0, 6) || [];
    const simplifications = simplificationMatch?.[1]
      ?.split('\n')
      .flatMap((line) => {
        const change = line.replace(/^\s*[-*]\s*/, '').match(/^(.+?)\s*(?:→|->)\s*(.+)$/);
        return change ? [{ from: change[1].trim(), to: change[2].trim() }] : [];
      })
      .slice(0, 4) || [];
    const diagram = diagramMatch?.[1] ? parseMarkdownDiagram(diagramMatch[1]) : undefined;
    steps.push({
      board: boardMatch[1].trim(),
      speech: speechMatch[1].trim(),
      note: noteMatch?.[1]?.trim() || '',
      emphasis,
      simplifications,
      zone: index === 0 ? 'header' : index === sections.length - 1 ? 'bottom-summary' : index % 2 ? 'left-visual' : 'right-math',
      ...(diagram ? { diagram } : {}),
    });
  }

  const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() || 'Διαδραστικός πίνακας';
  return { title, steps };
}

function makeBoardNotes(content: string): string {
  const lines = content
    .split('\n')
    .map((line) => line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, '').trim())
    .filter(Boolean);
  const conciseLines = lines.filter((line) =>
    line.length <= 88 && (!/[.!?]$/.test(line) || /[=<>≤≥±√∑Δπ²³%]/.test(line) || /\\(?:frac|sqrt|Delta|neq|times)/.test(line))
  );
  if (conciseLines.length > 0) return conciseLines.slice(0, 6).join('\n');

  const firstSentence = content.split(/[.!?]/)[0].replace(/^\s*(?:θα\s+)?(?:λύσουμε|δούμε|εξετάσουμε|υπολογίσουμε)\s+/i, '').trim();
  const keywords = firstSentence.match(/[\p{L}\dΔπ√²³]+/gu)?.slice(0, 8) || [];
  return keywords.join(' · ') || content.replace(/[*_~`#]/g, '').trim().slice(0, 80);
}

function splitIntoFallbackSteps(text: string): InteractiveWhiteboardData | null {
  const normalized = text
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/^```[^\n]*\n?/, '')
    .replace(/\n?```$/, '')
    .trim();
  if (!normalized) return null;
  if (/^\s*[\[{]/.test(normalized) || /"(?:title|steps|board|speech)"\s*:/.test(normalized)) return null;

  const title = normalized.match(/^#{1,2}\s+(.+)$/m)?.[1]?.trim().slice(0, 180) || 'Διαδραστικός πίνακας';
  const paragraphs = normalized
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.replace(/^#{1,6}\s+/gm, '').trim())
    .filter(Boolean);
  const sourceUnits = paragraphs.flatMap((paragraph) => {
    const lines = paragraph.split('\n').map((line) => line.replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+)/, '').trim()).filter(Boolean);
    return lines.length > 1 ? lines : [paragraph];
  });
  let units = sourceUnits.flatMap((unit) => unit.match(/[^.!?]+[.!?]?/g)?.map((sentence) => sentence.trim()).filter(Boolean) || []);
  if (units.length === 0) units = [normalized];

  if (units.length < 4) {
    const words = normalized.split(/\s+/).filter(Boolean);
    if (words.length >= 4) {
      const stepCount = 4;
      units = Array.from({ length: stepCount }, (_, index) => {
        const start = Math.floor(index * words.length / stepCount);
        const end = Math.floor((index + 1) * words.length / stepCount);
        return words.slice(start, end).join(' ');
      }).filter(Boolean);
    }
  }

  const stepCount = Math.min(6, units.length);
  const groupedUnits = Array.from({ length: stepCount }, () => [] as string[]);
  units.forEach((unit, index) => {
    groupedUnits[Math.min(stepCount - 1, Math.floor(index * stepCount / units.length))].push(unit);
  });

  const steps = groupedUnits
    .map((group) => group.join('\n').trim())
    .filter(Boolean)
    .map((content, index, all): InteractiveWhiteboardStep => ({
      board: makeBoardNotes(content),
      speech: content.replace(/[*_~`#]/g, '').trim(),
      note: '',
      emphasis: [],
      simplifications: [],
      zone: index === 0 ? 'header' : index === all.length - 1 ? 'bottom-summary' : index % 2 ? 'left-visual' : 'right-math',
    }));

  return steps.length > 1 ? { title, steps } : null;
}

function readJsonLikeStringField(source: string, key: string, start: number, end: number): string | null {
  const marker = `"${key}"`;
  const keyIndex = source.indexOf(marker, start);
  if (keyIndex < 0 || keyIndex >= end) return null;

  let cursor = keyIndex + marker.length;
  while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
  if (source[cursor] !== ':') return null;
  cursor += 1;
  while (cursor < end && /\s/.test(source[cursor])) cursor += 1;
  if (source[cursor] !== '"') return null;
  cursor += 1;

  let value = '';
  while (cursor < end) {
    const character = source[cursor];
    if (character === '"') return value.trim();
    if (character === '\\' && cursor + 1 < end) {
      const next = source[cursor + 1];
      const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\', '/': '/' };
      value += escapes[next] ?? `\\${next}`;
      cursor += 2;
      continue;
    }
    value += character;
    cursor += 1;
  }
  // No closing quote: the answer was cut off in the middle of the string.
  return null;
}

function hasClosedStepsArray(text: string): boolean {
  const openBraces = (text.match(/{/g) || []).length;
  const closeBraces = (text.match(/}/g) || []).length;
  const openBrackets = (text.match(/\[/g) || []).length;
  const closeBrackets = (text.match(/]/g) || []).length;
  return openBraces === closeBraces && openBrackets === closeBrackets;
}

function extractJsonLikeBoard(text: string): InteractiveWhiteboardData | null {
  const stepsIndex = text.indexOf('"steps"');
  if (stepsIndex < 0) return null;
  // A cut answer looks like JSON, but it has no closing brackets and gives a broken board.
  if (!hasClosedStepsArray(text)) return null;

  const boardMarkers = [...text.slice(stepsIndex).matchAll(/"board"\s*:/g)]
    .map((match) => ({ index: stepsIndex + (match.index || 0) }));
  if (boardMarkers.length === 0) return null;

  const steps: InteractiveWhiteboardStep[] = boardMarkers.flatMap((marker, index) => {
    const end = boardMarkers[index + 1]?.index ?? text.length;
    const board = readJsonLikeStringField(text, 'board', marker.index, end);
    const speech = readJsonLikeStringField(text, 'speech', marker.index, end) || board;
    if (!board) return [];
    return [{
      board,
      speech,
      note: readJsonLikeStringField(text, 'note', marker.index, end) || '',
      emphasis: [],
      simplifications: [],
      zone: index === 0 ? 'header' : index === boardMarkers.length - 1 ? 'bottom-summary' : index % 2 ? 'left-visual' : 'right-math',
    }];
  });
  // One step means the answer stopped early. Do not show a half-made board.
  if (steps.length < 2) return null;

  const title = readJsonLikeStringField(text, 'title', 0, stepsIndex) || 'Διαδραστικός πίνακας';
  return { title, steps: steps.slice(0, 6) };
}

function extractWhiteboardFallback(text: string, allowPlainText: boolean): InteractiveWhiteboardData | null {
  const board = parseMarkdownFallback(text);
  if (board) return board;

  const jsonMatches = [...text.matchAll(/```(?:json|whiteboard)?\s*([\s\S]*?)```/gi)];
  for (const match of jsonMatches) {
    const parsed = parseJsonWithRepair(match[1]);
    const validated = validateWhiteboard(parsed);
    if (validated) return validated;
  }

  const jsonLike = extractJsonLikeBoard(text);
  if (jsonLike) return jsonLike;
  return allowPlainText ? splitIntoFallbackSteps(text) : null;
}

export function parseInteractiveWhiteboard(text: string, forceStructuredFallback = false): ParsedInteractiveWhiteboard {
  if (/^\s*(?:⚠️\s*)?(?:\[(?:Σφάλμα|Error)(?:\s|\])|Failed to fetch\b|TypeError: Failed to fetch\b)/i.test(text)) {
    return { board: null, cleanedText: text };
  }

  // First, try to extract from JSON blocks (with sanitized backslashes)
  for (const candidate of extractJsonObjects(text)) {
    const board = validateWhiteboard(candidate.value);
    if (!board) continue;
    return { board, cleanedText: text.replace(candidate.source, '').trim() };
  }

  // If JSON parsing failed, try fallback regex extractor
  const fallbackData = extractWhiteboardFallback(text, forceStructuredFallback);
  if (fallbackData) {
    return { board: fallbackData, cleanedText: '' };
  }

  if (forceStructuredFallback && (
    /^\s*[\[{]/.test(text.trim()) ||
    /"(?:title|steps|board|speech)"\s*:/.test(text)
  )) {
    return { board: null, cleanedText: text };
  }

  // Final fallback: try markdown parsing
  const board = parseMarkdownFallback(text);
  if (board) return { board, cleanedText: '' };

  return { board: null, cleanedText: text };
}
