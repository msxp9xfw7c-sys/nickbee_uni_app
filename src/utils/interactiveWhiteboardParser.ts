export interface InteractiveWhiteboardStep {
  board: string;
  speech: string;
  note: string;
  emphasis: string[];
  simplifications: Array<{ from: string; to: string }>;
  diagram?: {
    nodes: Array<{ id: string; label: string; level: number }>;
    links: Array<{ from: string; to: string; label: string }>;
  };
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
    try {
      candidates.push({ value: JSON.parse(candidate.raw), source: candidate.source });
    } catch {
      continue;
    }
  }
  return candidates;
}

function validateWhiteboard(value: unknown): InteractiveWhiteboardData | null {
  if (!value || typeof value !== 'object') return null;
  const candidate = value as { title?: unknown; steps?: unknown };
  if (typeof candidate.title !== 'string' || !Array.isArray(candidate.steps)) return null;
  if (candidate.steps.length < 4 || candidate.steps.length > 6) return null;

  const steps: InteractiveWhiteboardStep[] = [];
  for (const step of candidate.steps) {
    if (!step || typeof step !== 'object') return null;
    const item = step as {
      board?: unknown;
      speech?: unknown;
      note?: unknown;
      emphasis?: unknown;
      simplifications?: unknown;
      diagram?: unknown;
    };
    if (typeof item.board !== 'string' || !item.board.trim() || typeof item.speech !== 'string' || !item.speech.trim()) return null;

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

    steps.push({
      board: item.board.trim(),
      speech: item.speech.trim(),
      note: typeof item.note === 'string' ? item.note.trim() : '',
      emphasis,
      simplifications,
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
  if (headingMatches.length < 4 || headingMatches.length > 6) return null;

  const sections = headingMatches.map((heading, index) => {
    const start = (heading.index ?? 0) + heading[0].length;
    const end = headingMatches[index + 1]?.index ?? text.length;
    return { title: heading[1].trim(), content: text.slice(start, end).trim() };
  });
  const steps: InteractiveWhiteboardStep[] = [];

  for (const section of sections) {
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
      ...(diagram ? { diagram } : {}),
    });
  }

  const title = text.match(/^#\s+(.+)$/m)?.[1]?.trim() || 'Διαδραστικός πίνακας';
  return { title, steps };
}

export function parseInteractiveWhiteboard(text: string): ParsedInteractiveWhiteboard {
  for (const candidate of extractJsonObjects(text)) {
    const board = validateWhiteboard(candidate.value);
    if (!board) continue;
    return { board, cleanedText: text.replace(candidate.source, '').trim() };
  }

  const board = parseMarkdownFallback(text);
  return { board, cleanedText: board ? '' : text };
}
