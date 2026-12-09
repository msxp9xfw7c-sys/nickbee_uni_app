import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';

export { remarkMath };
export const safeKatex = () => rehypeKatex({ errorColor: '#fca5a5' });

const bareMathToken = /\\(?:dfrac|tfrac|frac)\s*\{(?:[^{}]|\{[^{}]*\})+\}\s*\{(?:[^{}]|\{[^{}]*\})+\}|\\sqrt\s*(?:\[[^\]]+\])?\s*\{(?:[^{}]|\{[^{}]*\})+\}|\\(?:pi|Delta|theta|alpha|beta|gamma|cdot|times|pm|neq|leq|geq|infty|sum|int|sin|cos|tan|ln|log)\b|\b[A-Za-z][A-Za-z0-9]*(?:\s*(?:\^\{[^{}]+\}|_\{[^{}]+\}|\^[-+]?\d+|_[A-Za-z0-9]+))+/g;
const protectedMarkdown = /(```[\s\S]*?```|`[^`\n]*`|\$\$[\s\S]*?\$\$|\$(?:\\.|[^$])*?\$)/g;
const inlineMath = /(\$(?:\\.|[^$])*\$)/g;
const explicitIonCharge = /(?<![A-Za-z])((?:[A-Z][a-z]?\d*)+)\^(\d*)([+-])/g;
const chemicalFormula = /(?<![\p{L}])((?:[A-Z][a-z]?\d*|\([A-Za-z0-9]+\)\d*)+)(\^\d*[+-]|[⁺⁻]|[+-])?(?![\p{L}])/gu;
const commonChargedFormulas = new Set(['H', 'Li', 'Na', 'K', 'Mg', 'Ca', 'Al', 'Fe', 'Cu', 'Zn', 'Ag', 'Cl', 'Br', 'I', 'F', 'NH4', 'OH']);
const subscriptDigits: Record<string, string> = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉' };
const superscriptDigits: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹' };

function formatChemicalFormula(value: string): string {
  return value.replace(chemicalFormula, (formula, rawBase: string, rawCharge: string | undefined) => {
    if (!/\d/.test(rawBase) && !rawCharge) return formula;
    if ((rawCharge === '+' || rawCharge === '-') && !/\d/.test(rawBase) && !commonChargedFormulas.has(rawBase)) return formula;
    const base = rawBase.replace(/([A-Z][a-z]?|\))(\d+)/g, (_match, symbol: string, digits: string) =>
      `${symbol}${[...digits].map((digit) => subscriptDigits[digit]).join('')}`
    );
    if (!rawCharge) return base;
    if (rawCharge === '+' || rawCharge === '-') {
      const monatomicIon = rawBase.match(/^([A-Z][a-z]?)(\d+)$/);
      if (monatomicIon) {
        const magnitude = [...monatomicIon[2]].map((digit) => superscriptDigits[digit]).join('');
        return `${monatomicIon[1]}${magnitude}${rawCharge === '+' ? '⁺' : '⁻'}`;
      }
      return `${base}${rawCharge === '+' ? '⁺' : '⁻'}`;
    }
    const charge = rawCharge.match(/^\^(\d*)([+-])$/);
    if (!charge) return `${base}${rawCharge}`;
    const magnitude = [...charge[1]].map((digit) => superscriptDigits[digit]).join('');
    return `${base}${magnitude}${charge[2] === '+' ? '⁺' : '⁻'}`;
  });
}

function formatBareMath(text: string): string {
  const withIonicCharges = text.replace(explicitIonCharge, (_match, formula: string, magnitude: string, sign: string) => {
    const subscriptedFormula = formula.replace(/([A-Z][a-z]?)(\d*)/g, (_part, element: string, count: string) =>
      `${element}${count ? `_{${count}}` : ''}`
    );
    return `$\\mathrm{${subscriptedFormula}}^{${magnitude}${sign}}$`;
  });
  const withMath = withIonicCharges.split(inlineMath).map((segment, index) =>
    index % 2 === 0 ? segment.replace(bareMathToken, (token) => `$${token}$`) : segment
  ).join('');
  return withMath.split(inlineMath).map((segment, index) =>
    index % 2 === 0 ? formatChemicalFormula(segment) : segment
  ).join('');
}

export function prepareMarkdown(text: string): string {
  const normalized = text
    .replace(/\\\[([\s\S]*?)\\\]/g, (_, formula: string) => `$$${formula}$$`)
    .replace(/\\\(([\s\S]*?)\\\)/g, (_, formula: string) => `$${formula}$`);
  return normalized.split(protectedMarkdown).map((segment, index) =>
    index % 2 === 0 ? formatBareMath(segment) : segment
  ).join('');
}
