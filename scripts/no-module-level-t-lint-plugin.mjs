const I18N_MODULE = /^(?:#\/tui|\.|\.\.(?:\/\.\.)*)\/i18n$/;
const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionDeclaration', 'FunctionExpression']);
const FIELDS = new Set(['AccessorProperty', 'PropertyDefinition']);

const runsLater = (node, parent) =>
  FUNCTIONS.has(parent.type) ||
  (FIELDS.has(parent.type) && !parent.static && parent.value === node);

const runsAtLoad = (node) => {
  for (let current = node; current.parent; current = current.parent) {
    if (runsLater(current, current.parent)) return false;
  }
  return true;
};

export default {
  meta: { name: 'kimi-tui' },
  rules: {
    'no-module-level-t': {
      meta: {
        type: 'problem',
        messages: {
          forbidden:
            'Do not call t() while the module loads: the text would stay in the default language. Keep a LocalizedText and call t() where the text is shown.',
        },
      },
      create(context) {
        return {
          ImportSpecifier(node) {
            if (node.imported.name !== 't' || !I18N_MODULE.test(node.parent.source.value)) return;
            for (const variable of context.sourceCode.getDeclaredVariables(node)) {
              for (const { identifier } of variable.references) {
                if (identifier.parent.type === 'CallExpression' && runsAtLoad(identifier)) {
                  context.report({ node: identifier, messageId: 'forbidden' });
                }
              }
            }
          },
        };
      },
    },
  },
};
