import { QuizData, QuizQuestion } from '../types';

/**
 * Robustly parses and extracts quiz data from AI output text.
 * Handles:
 * 1. ```quiz or ```json code blocks containing a quiz
 * 2. Raw JSON string starting with { or containing "questions": [...]
 * 3. Text with mixed introduction and JSON
 * 4. Automatic repair of trailing commas or slight syntax variations
 */
export function parseQuizFromText(text: string): { cleanedText: string; quiz: QuizData | null } {
  if (!text || typeof text !== 'string') {
    return { cleanedText: '', quiz: null };
  }

  const trimmed = text.trim();

  const fencedBlocks = [...trimmed.matchAll(/```(?:quiz|json)?[ \t]*\r?\n?([\s\S]*?)```/gi)];
  const candidates = fencedBlocks.map((match) => ({
    source: match[0],
    json: match[1].trim(),
    start: match.index ?? 0,
    end: (match.index ?? 0) + match[0].length,
  }));
  candidates.push(...extractJsonObjects(trimmed).map(({ json, start, end }) => ({
    source: trimmed.slice(start, end),
    json,
    start,
    end,
  })));

  for (const candidate of candidates) {
    if (!candidate.json.includes('"questions"') && !candidate.json.includes("'questions'")) continue;
    const parsed = tryParseJson(candidate.json);
    if (!parsed || !isValidQuiz(parsed)) continue;
    const cleaned = `${trimmed.slice(0, candidate.start)}${trimmed.slice(candidate.end)}`.trim();
    return {
      cleanedText: cleaned || (parsed.title ? `### 🎓 ${parsed.title}` : ''),
      quiz: sanitizeQuiz(parsed),
    };
  }

  // 4. Try parsing plain text multiple-choice questions if standard JSON was not found
  const plainTextQuiz = parsePlainTextQuestions(trimmed);
  if (plainTextQuiz && plainTextQuiz.quiz.questions.length >= 2) {
    return {
      cleanedText: plainTextQuiz.introText,
      quiz: plainTextQuiz.quiz,
    };
  }

  return { cleanedText: text, quiz: null };
}

function extractJsonObjects(text: string): Array<{ json: string; start: number; end: number }> {
  const candidates: Array<{ json: string; start: number; end: number }> = [];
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
          candidates.push({ json: text.slice(start, index + 1), start, end: index + 1 });
          break;
        }
      }
    }
  }
  return candidates;
}

function repairJson(json: string): string {
  let repaired = '';
  let inString = false;
  for (let index = 0; index < json.length; index += 1) {
    const character = json[index];
    if (!inString) {
      if (character === '"') inString = true;
      repaired += character;
      continue;
    }
    if (character === '\\') {
      const next = json[index + 1];
      if (next && /^[a-z]$/i.test(next) && /^[a-z]$/i.test(json[index + 2] || '')) {
        repaired += '\\\\';
        continue;
      }
      if (next && '"\\/bfnrt'.includes(next)) {
        repaired += character + next;
        index += 1;
      } else if (next === 'u' && /^[\da-f]{4}$/i.test(json.slice(index + 2, index + 6))) {
        repaired += json.slice(index, index + 6);
        index += 5;
      } else {
        repaired += '\\\\';
      }
      continue;
    }
    if (character === '"') inString = false;
    repaired += character;
  }

  let withoutTrailingCommas = '';
  inString = false;
  let escaped = false;
  for (let index = 0; index < repaired.length; index += 1) {
    const character = repaired[index];
    if (inString) {
      withoutTrailingCommas += character;
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      inString = true;
      withoutTrailingCommas += character;
    } else if (character === ',') {
      let next = index + 1;
      while (next < repaired.length && /\s/.test(repaired[next])) next += 1;
      if (repaired[next] !== '}' && repaired[next] !== ']') withoutTrailingCommas += character;
    } else {
      withoutTrailingCommas += character;
    }
  }
  return withoutTrailingCommas;
}

function tryParseJson(jsonStr: string): any {
  try {
    return JSON.parse(repairJson(jsonStr));
  } catch {
    try { return JSON.parse(jsonStr); } catch { return null; }
  }
}

function isValidQuiz(obj: any): boolean {
  return (
    obj &&
    typeof obj === 'object' &&
    Array.isArray(obj.questions) &&
    obj.questions.length > 0 &&
    obj.questions.some((q: any) => q && q.question && Array.isArray(q.options) && q.options.length >= 2)
  );
}

function sanitizeQuiz(raw: any): QuizData {
  const questions: QuizQuestion[] = (raw.questions || [])
    .filter((q: any) => q && q.question && Array.isArray(q.options) && q.options.length >= 2)
    .map((q: any, idx: number) => ({
      id: typeof q.id === 'number' ? q.id : idx + 1,
      question: String(q.question).trim(),
      options: q.options.map((opt: any) => String(opt).trim()),
      correctIndex:
        typeof q.correctIndex === 'number' && q.correctIndex >= 0 && q.correctIndex < q.options.length
          ? q.correctIndex
          : 0,
      explanation: q.explanation ? String(q.explanation).trim() : 'Δεν δόθηκε αναλυτική επεξήγηση.',
      topic: q.topic ? String(q.topic).trim() : (raw.courseName || 'Γενική Ύλη'),
    }));

  return {
    title: raw.title ? String(raw.title).trim() : 'Διαδραστικό Ακαδημαϊκό Κουίζ Ύλης',
    courseName: raw.courseName ? String(raw.courseName).trim() : undefined,
    difficulty: ['easy', 'medium', 'hard', 'exam'].includes(raw.difficulty)
      ? raw.difficulty
      : 'medium',
    questions,
  };
}

/**
 * Fallback parser for standard plain text numbered multiple-choice questions
 */
function parsePlainTextQuestions(text: string): { introText: string; quiz: QuizData } | null {
  // Look for patterns like "1. Question... A) ... B) ... C) ... D) ... Σωστή απάντηση:"
  const questionBlocks = text.split(/(?=\n\s*(?:[0-9]{1,2}[\.\)]|Ερώτηση\s+[0-9]{1,2}:?))/i);
  if (questionBlocks.length < 2) return null;

  const parsedQuestions: QuizQuestion[] = [];
  let intro = questionBlocks[0];

  for (let i = 1; i < questionBlocks.length; i++) {
    const block = questionBlocks[i].trim();
    if (!block) continue;

    // Extract options
    const optionMatches = [...block.matchAll(/(?:[A-DΑ-Δa-d][\.\)]|\([A-DΑ-Δa-d]\))\s*([^\n]+)/g)];
    if (optionMatches.length >= 2) {
      const options = optionMatches.map((m) => m[1].trim());

      // Extract question text before the first option
      const firstOptIndex = block.indexOf(optionMatches[0][0]);
      const questionText = block
        .substring(0, firstOptIndex)
        .replace(/^(?:[0-9]{1,2}[\.\)]|Ερώτηση\s+[0-9]{1,2}:?)\s*/i, '')
        .trim();

      // Extract correct answer / explanation if present
      let correctIndex = 0;
      let explanation = 'Βασισμένο στην πανεπιστημιακή ύλη.';
      
      const correctMatch = block.match(/(?:Σωστό|Σωστή\s+απάντηση|Correct\s+answer|Answer|Λύση)[:\s]*([A-DΑ-Δa-d1-4])/i);
      if (correctMatch) {
        const char = correctMatch[1].toUpperCase();
        if (char === 'A' || char === 'Α' || char === '1') correctIndex = 0;
        else if (char === 'B' || char === 'Β' || char === '2') correctIndex = 1;
        else if (char === 'C' || char === 'Γ' || char === '3') correctIndex = 2;
        else if (char === 'D' || char === 'Δ' || char === '4') correctIndex = 3;
      }

      const explMatch = block.match(/(?:Επεξήγηση|Explanation|Αιτιολόγηση)[:\s]*([^\n]+(?:\n[^\n]+)*)/i);
      if (explMatch) {
        explanation = explMatch[1].trim();
      }

      if (questionText && options.length >= 2) {
        parsedQuestions.push({
          id: parsedQuestions.length + 1,
          question: questionText,
          options,
          correctIndex,
          explanation,
          topic: 'Πανεπιστημιακή Ύλη',
        });
      }
    }
  }

  if (parsedQuestions.length >= 2) {
    return {
      introText: intro.trim(),
      quiz: {
        title: 'Διαδραστικό Κουίζ Επανάληψης',
        difficulty: 'medium',
        questions: parsedQuestions,
      },
    };
  }

  return null;
}
