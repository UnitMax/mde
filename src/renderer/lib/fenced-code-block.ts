import CodeBlock from '@tiptap/extension-code-block'

/**
 * Tiptap's code block, which drops a fence that still has a space before it, as one under a bullet in a numbered item
 * does. In an editor, saving would then lose the code, so the space is taken off before the block is read.
 */
export const FencedCodeBlock = CodeBlock.extend({
  parseMarkdown: (token, helpers) => CodeBlock.config.parseMarkdown!({ ...token, raw: token.raw?.trimStart() }, helpers),
})
