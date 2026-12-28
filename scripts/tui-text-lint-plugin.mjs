const I18N_MODULE = /^(?:#\/tui|\.|\.\.(?:\/\.\.)*)\/i18n$/;
const FUNCTIONS = new Set(['ArrowFunctionExpression', 'FunctionDeclaration', 'FunctionExpression']);
const FIELDS = new Set(['AccessorProperty', 'PropertyDefinition']);
const ARRAY_METHODS = new Set(['flatMap', 'forEach', 'from', 'map', 'reduce']);

const calledAtOnce = (node) => {
  const { type, callee } = node.parent;
  return type === 'CallExpression' && (callee === node || ARRAY_METHODS.has(callee.property?.name));
};

const runsLater = (node, parent) =>
  (FUNCTIONS.has(parent.type) && !calledAtOnce(parent)) ||
  (FIELDS.has(parent.type) && !parent.static && parent.value === node);

const runsAtLoad = (node) => {
  for (let current = node; current.parent; current = current.parent) {
    if (runsLater(current, current.parent)) return false;
  }
  return true;
};

const TEXT_CALLS = new Set([
  'Text',
  'TextBlock',
  'fg',
  'inlineHint',
  'showError',
  'showNotice',
  'showProgressSpinner',
  'showStatus',
  'singleLine',
  'span',
]);
const TEXT_FIELDS = new Set([
  'description',
  'detail',
  'hint',
  'label',
  'message',
  'notice',
  'placeholder',
  'text',
  'title',
]);
const PHRASE = /[A-Za-z]{2,} (?!Code\b)[A-Za-z]{2,}/;

const alternatives = (node) => {
  if (node.type === 'ConditionalExpression') {
    return [node.consequent, node.alternate].flatMap(alternatives);
  }
  if (node.type === 'LogicalExpression') return [node.left, node.right].flatMap(alternatives);
  return [node];
};

const writtenText = (node) => {
  if (node.type === 'Literal') return String(node.value);
  if (node.type === 'TemplateLiteral') return node.quasis.map((part) => part.value.raw).join('$');
  if (node.type === 'BinaryExpression') return writtenText(node.left) + writtenText(node.right);
  return '';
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
    'no-untranslated-text': {
      meta: {
        type: 'problem',
        messages: {
          forbidden:
            'This text is shown in English only. Write both languages where it is used: t({ en: \'…\', zh: \'…\' }).',
        },
      },
      create(context) {
        const check = (value) => {
          for (const node of alternatives(value)) {
            if (PHRASE.test(writtenText(node))) context.report({ node, messageId: 'forbidden' });
          }
        };
        const checkCall = ({ callee, arguments: values }) => {
          const name = callee.type === 'MemberExpression' ? callee.property.name : callee.name;
          if (TEXT_CALLS.has(name)) values.forEach(check);
        };
        return {
          CallExpression: checkCall,
          NewExpression: checkCall,
          Property({ key, value }) {
            if (TEXT_FIELDS.has(key.name)) check(value);
          },
        };
      },
    },
  },
};
