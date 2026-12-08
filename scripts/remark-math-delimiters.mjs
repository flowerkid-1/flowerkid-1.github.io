/**
 * Add LaTeX's \(...\) inline delimiters without rewriting Markdown source.
 *
 * This is a micromark text construct, so fenced code, indented code and inline
 * code retain their literal contents. Use together with remark-math for $$
 * display equations and rehype-katex for HTML output.
 */
export default function remarkMathDelimiters() {
  const data = this.data();
  (data.micromarkExtensions ??= []).push({
    text: {
      92: { name: 'mathParentheses', tokenize: tokenizeMathParentheses },
    },
  });
  (data.fromMarkdownExtensions ??= []).push({
    enter: {
      mathParentheses(token) {
        this.enter({ type: 'inlineMath', value: '' }, token);
      },
    },
    exit: {
      mathParentheses(token) {
        const node = this.stack[this.stack.length - 1];
        const value = this.sliceSerialize(token).slice(2, -2);
        this.exit(token);
        node.value = value;
        node.data = {
          hName: 'code',
          hProperties: { className: ['language-math', 'math-inline'] },
          hChildren: [{ type: 'text', value }],
        };
      },
    },
  });
}

function tokenizeMathParentheses(effects, ok, nok) {
  return start;

  function start(code) {
    if (code !== 92) return nok(code);
    effects.enter('mathParentheses');
    effects.consume(code);
    return openingParenthesis;
  }

  function openingParenthesis(code) {
    if (code !== 40) return nok(code);
    effects.consume(code);
    return inside;
  }

  function inside(code) {
    // Inline formulas stay on one line. An unmatched delimiter falls back to
    // ordinary Markdown instead of swallowing the following paragraph.
    if (code === null || code < 0) return nok(code);
    effects.consume(code);
    return code === 92 ? possibleClosingParenthesis : inside;
  }

  function possibleClosingParenthesis(code) {
    if (code === 41) {
      effects.consume(code);
      effects.exit('mathParentheses');
      return ok;
    }
    if (code === null || code < 0) return nok(code);
    // Treat a paired backslash atomically: \\ followed by ) is not a closing
    // delimiter, while commands such as \alpha remain unchanged.
    effects.consume(code);
    return inside;
  }
}
