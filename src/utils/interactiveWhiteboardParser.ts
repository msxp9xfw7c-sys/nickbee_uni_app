export interface MoleculeAtom {
  id: string;
  element: string;
  x: number;
  y: number;
  label?: string;
  color?: string;
}

export interface MoleculeBond {
  from: string;
  to: string;
  order: 1 | 2 | 3;
  color?: string;
}

export interface WhiteboardCheckQuestion {
  question: string;
  options: string[];
  correctIndex: number;
  explanation: string;
  retryQuestion?: {
    question: string;
    options: string[];
    correctIndex: number;
    explanation: string;
  };
  retryExplanation?: string;
}

export interface InteractiveWhiteboardStep {
  label?: string;
  board: string;
  speech: string;
  note: string;
  emphasis: string[];
  simplifications: Array<{ from: string; to: string }>;
  zone?: 'header' | 'left-visual' | 'right-math' | 'bottom-summary';
  highlights?: Array<{ text: string; color: 'emerald' | 'sky' | 'amber' | 'rose' }>;
  visual?: {
    type: 'triangle' | 'bars' | 'diagram' | 'molecule' | 'reaction' | 'none';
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
    molecule?: {
      name?: string;
      formula?: string;
      atoms: MoleculeAtom[];
      bonds: MoleculeBond[];
    };
    reaction?: {
      reactants: Array<{ formula: string; name?: string; color?: string }>;
      products: Array<{ formula: string; name?: string; color?: string }>;
      condition?: string;
      note?: string;
    };
  };
  checkQuestion?: WhiteboardCheckQuestion;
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
  if (!['triangle', 'bars', 'diagram', 'molecule', 'reaction', 'none'].includes(String(source.type))) return undefined;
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

  let molecule: NonNullable<InteractiveWhiteboardStep['visual']>['molecule'];
  if (type === 'molecule' && source.molecule && typeof source.molecule === 'object') {
    const raw = source.molecule as { name?: unknown; formula?: unknown; atoms?: unknown; bonds?: unknown };
    if (Array.isArray(raw.atoms) && raw.atoms.length > 0 && raw.atoms.length <= 24) {
      const atoms: MoleculeAtom[] = raw.atoms.flatMap((atom, index) => {
        if (!atom || typeof atom !== 'object') return [];
        const item = atom as { id?: unknown; element?: unknown; x?: unknown; y?: unknown; label?: unknown; color?: unknown };
        const element = typeof item.element === 'string' && item.element.trim() ? item.element.trim().slice(0, 8) : '';
        if (!element) return [];
        const x = typeof item.x === 'number' && Number.isFinite(item.x) ? Math.min(95, Math.max(5, item.x)) : 50;
        const y = typeof item.y === 'number' && Number.isFinite(item.y) ? Math.min(90, Math.max(10, item.y)) : 50;
        const id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `atom-${index}`;
        const color = safeSvgColor(item.color);
        return [{
          id,
          element,
          x,
          y,
          ...(typeof item.label === 'string' && item.label.trim() ? { label: item.label.trim().slice(0, 14) } : {}),
          ...(color ? { color } : {}),
        }];
      });
      const atomIds = new Set(atoms.map((atom) => atom.id));
      const bonds: MoleculeBond[] = Array.isArray(raw.bonds)
        ? raw.bonds.flatMap((bond) => {
          if (!bond || typeof bond !== 'object') return [];
          const item = bond as { from?: unknown; to?: unknown; order?: unknown; color?: unknown };
          const from = typeof item.from === 'string' ? item.from.trim() : typeof item.from === 'number' ? atoms[item.from]?.id || '' : '';
          const to = typeof item.to === 'string' ? item.to.trim() : typeof item.to === 'number' ? atoms[item.to]?.id || '' : '';
          if (!from || !to || !atomIds.has(from) || !atomIds.has(to) || from === to) return [];
          const order: 1 | 2 | 3 = item.order === 2 ? 2 : item.order === 3 ? 3 : 1;
          const color = safeSvgColor(item.color);
          return [{ from, to, order, ...(color ? { color } : {}) }];
        }).slice(0, 32)
        : [];
      if (atoms.length > 0) {
        molecule = {
          ...(typeof raw.name === 'string' && raw.name.trim() ? { name: raw.name.trim().slice(0, 80) } : {}),
          ...(typeof raw.formula === 'string' && raw.formula.trim() ? { formula: raw.formula.trim().slice(0, 40) } : {}),
          atoms,
          bonds,
        };
      }
    }
  }

  let reaction: NonNullable<InteractiveWhiteboardStep['visual']>['reaction'];
  if (type === 'reaction' && source.reaction && typeof source.reaction === 'object') {
    const raw = source.reaction as { reactants?: unknown; products?: unknown; condition?: unknown; note?: unknown };
    const readSpecies = (list: unknown) => Array.isArray(list)
      ? list.flatMap((entry) => {
        if (typeof entry === 'string' && entry.trim()) return [{ formula: entry.trim().slice(0, 40) }];
        if (!entry || typeof entry !== 'object') return [];
        const item = entry as { formula?: unknown; name?: unknown; color?: unknown };
        if (typeof item.formula !== 'string' || !item.formula.trim()) return [];
        const color = safeSvgColor(item.color);
        return [{
          formula: item.formula.trim().slice(0, 40),
          ...(typeof item.name === 'string' && item.name.trim() ? { name: item.name.trim().slice(0, 40) } : {}),
          ...(color ? { color } : {}),
        }];
      }).slice(0, 5)
      : [];
    const reactants = readSpecies(raw.reactants);
    const products = readSpecies(raw.products);
    if (reactants.length > 0 && products.length > 0) {
      reaction = {
        reactants,
        products,
        ...(typeof raw.condition === 'string' && raw.condition.trim() ? { condition: raw.condition.trim().slice(0, 50) } : {}),
        ...(typeof raw.note === 'string' && raw.note.trim() ? { note: raw.note.trim().slice(0, 120) } : {}),
      };
    }
  }

  return {
    type,
    ...(triangle ? { triangle } : {}),
    ...(bars ? { bars } : {}),
    ...(nodes ? { nodes, edges: edges || [] } : {}),
    ...(molecule ? { molecule } : {}),
    ...(reaction ? { reaction } : {}),
  };
}

function sanitizeSingleQuestion(value: unknown): Omit<WhiteboardCheckQuestion, 'retryQuestion' | 'retryExplanation'> | undefined {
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

function sanitizeCheckQuestion(value: unknown): InteractiveWhiteboardStep['checkQuestion'] | undefined {
  const base = sanitizeSingleQuestion(value);
  if (!base) return undefined;
  const source = value as { retryQuestion?: unknown; retryExplanation?: unknown };
  const retryQuestion = sanitizeSingleQuestion(source.retryQuestion);
  const retryExplanation = typeof source.retryExplanation === 'string' && source.retryExplanation.trim()
    ? source.retryExplanation.trim()
    : undefined;
  return {
    ...base,
    ...(retryQuestion ? { retryQuestion } : {}),
    ...(retryExplanation ? { retryExplanation } : {}),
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
  if (candidate.steps.length === 0 || candidate.steps.length > 8) return null;

  const steps: InteractiveWhiteboardStep[] = [];
  for (const [index, step] of candidate.steps.entries()) {
    if (!step || typeof step !== 'object') return null;
    const item = step as {
      label?: unknown;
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
    if (typeof item.board !== 'string' || !item.board.trim()) return null;
    const board = item.board
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\n')
      .replace(/\\t/g, '\t')
      .trim();
    const rawSpeech = typeof item.speech === 'string' ? item.speech : (typeof item.note === 'string' ? item.note : '');
    const speech = rawSpeech
      .replace(/\\r\\n/g, '\n')
      .replace(/\\n/g, '\n')
      .replace(/\\r/g, '\n')
      .replace(/\\t/g, '\t')
      .trim();
    if (!board) return null;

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
      ...(typeof item.label === 'string' && item.label.trim() ? { label: item.label.trim().slice(0, 40) } : {}),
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
  if (headingMatches.length === 0 || headingMatches.length > 6) return null;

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

function stripStrayMarkdown(text: string): string {
  return text
    .replace(/\*\*/g, '')
    .replace(/__+/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function makeBoardNotes(content: string): string {
  const lines = content
    .split('\n')
    .map((line) => stripStrayMarkdown(line.replace(/^\s*\d+[.)]\s*/, '')))
    .filter((line) => /[\p{L}\p{N}]{2,}/u.test(line));
  const conciseLines = lines.filter((line) => line.length <= 120);
  if (conciseLines.length > 0) return conciseLines.slice(0, 6).join('\n');

  const firstSentence = stripStrayMarkdown(content.split(/[.!?]/)[0] || '');
  return firstSentence.slice(0, 140) || stripStrayMarkdown(content).slice(0, 140);
}

function splitIntoFallbackSteps(text: string): InteractiveWhiteboardData | null {
  const normalized = text
    .replace(/<thinking>[\s\S]*?<\/thinking>/gi, '')
    .replace(/^```[^\n]*\n?/, '')
    .replace(/\n?```$/, '')
    .trim();
  if (!normalized) return null;
  if (/^\s*[\[{]/.test(normalized) || /"(?:title|steps|board|speech)"\s*:/.test(normalized)) return null;

  const headingTitle = normalized.match(/^#{1,2}\s+(.+)$/m)?.[1]?.trim();
  const boldTitle = normalized.match(/^\s*\*\*([^*\n]{4,70})\*\*/)?.[1]?.trim();
  const title = stripStrayMarkdown(headingTitle || boldTitle || 'Μάθημα στον Πίνακα').slice(0, 100);

  // First try splitting by clean numbered sections ("1. Τίτλος: ..." or "**2. Δομή:** ...").
  const numberedMatches = [...normalized.matchAll(/(?:^|\n)\s*(?:\*\*)?(\d+)[.)]\s*([^\n:*]{2,60})(?:\*\*)?\s*[:：-]?\s*/g)];
  if (numberedMatches.length >= 2) {
    const parsedSteps: InteractiveWhiteboardStep[] = numberedMatches.flatMap((match, index) => {
      const start = (match.index ?? 0) + match[0].length;
      const end = numberedMatches[index + 1]?.index ?? normalized.length;
      const label = stripStrayMarkdown(match[2]).replace(/[:：-]+$/, '').trim();
      const body = stripStrayMarkdown(normalized.slice(start, end));
      if (!/[\p{L}\p{N}]{3,}/u.test(body)) return [];
      const zone: NonNullable<InteractiveWhiteboardStep['zone']> = index === 0
        ? 'header'
        : index === numberedMatches.length - 1
          ? 'bottom-summary'
          : index % 2
            ? 'left-visual'
            : 'right-math';
      return [{
        ...(label ? { label: label.slice(0, 40) } : {}),
        board: body.slice(0, 360),
        speech: body.slice(0, 360),
        note: '',
        emphasis: [],
        simplifications: [],
        zone,
      }];
    }).slice(0, 6);
    if (parsedSteps.length >= 2) return { title, steps: parsedSteps };
  }

  // Otherwise split by meaningful paragraphs/sentences, discarding junk ("**", "1.", etc.).
  const paragraphs = normalized
    .split(/\n\s*\n/)
    .map((paragraph) => stripStrayMarkdown(paragraph.replace(/^\s*\d+[.)]\s*/, '')))
    .filter((paragraph) => /[\p{L}\p{N}]{6,}/u.test(paragraph));

  const units = paragraphs.length >= 2
    ? paragraphs
    : (stripStrayMarkdown(normalized).match(/[^.!?]+[.!?]?/g) || [])
      .map((sentence) => sentence.trim())
      .filter((sentence) => /[\p{L}\p{N}]{6,}/u.test(sentence));

  if (units.length === 0) return null;

  const stepCount = Math.min(6, Math.max(1, units.length));
  const groupedUnits = Array.from({ length: stepCount }, () => [] as string[]);
  units.forEach((unit, index) => {
    groupedUnits[Math.min(stepCount - 1, Math.floor(index * stepCount / units.length))].push(unit);
  });

  const steps = groupedUnits
    .map((group) => group.join('\n').trim())
    .filter((content) => /[\p{L}\p{N}]{4,}/u.test(content))
    .map((content, index, all): InteractiveWhiteboardStep => {
      const boardText = makeBoardNotes(content);
      return {
        board: boardText,
        speech: '',
        note: '',
        emphasis: [],
        simplifications: [],
        zone: index === 0 ? 'header' : index === all.length - 1 ? 'bottom-summary' : index % 2 ? 'left-visual' : 'right-math',
      };
    });

  return steps.length > 0 ? { title, steps } : null;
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
  return value.trim() || null;
}

function extractJsonLikeBoard(text: string): InteractiveWhiteboardData | null {
  const stepsIndex = text.indexOf('"steps"');
  if (stepsIndex < 0) return null;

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
  if (steps.length === 0) return null;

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
