export const substitution = (depth: number): string => `echo ${'$('.repeat(depth)}x${')'.repeat(depth)}`;

function heredoc(content: string) {
  return { source: `cat <<EOF\n${content}EOF`, node: 'heredoc_content', content };
}

export const budgetInputs = {
  quoted: () => {
    const content = 'a'.repeat(500 * 1024);
    return { source: `echo "${content}"`, node: 'string_content', content };
  },
  singleLine: () => heredoc(`${'b'.repeat(500 * 1024)}\n`),
  manyLines: () => heredoc('line of text\n'.repeat(40_000)),
  nested: () => ({ source: substitution(200), expectError: true }),
};
