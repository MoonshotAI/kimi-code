import { nameProblem, preview, rejection, type AcceptanceInput, type Rejection } from '#/model/acceptance/shared';
import { asArray, asRecord } from '#/model/protocols/json';

const FUNCTION_NAME = /^[a-zA-Z0-9_:.-]{1,128}$/;
const MULTIMODAL_RESPONSES = /^gemini-(?:[3-9]|[1-9]\d)/;
const FILE_URI = /^(?:https?|gs):\/\//i;
const RESPONSE_IMAGES = new Set(['image/png', 'image/jpeg', 'image/webp']);

export function googleRejections(input: AcceptanceInput): Rejection[] {
  return [...contentProblems(input), ...declarationProblems(input), ...signatureProblems(input), ...toolMediaProblems(input), ...fileProblems(input)];
}

function contentProblems(input: AcceptanceInput): Rejection[] {
  const contents = asArray(asRecord(input.body)['contents']).map(asRecord);
  return contents.flatMap((content, index) => {
    const parts = asArray(content['parts']).map(asRecord);
    if (parts.length === 0) return [rejection(`contents[${index}] (${String(content['role'])}) has no parts, which Gemini rejects`, `* GenerateContentRequest.contents[${index}].parts: contents.parts must not be empty.`)];
    if (content['role'] !== 'model' || parts.every((part) => part['functionCall'] === undefined)) return [];
    if (index === 0 ? input.fragment === true : contents[index - 1]?.['role'] !== 'model') return [];
    return [rejection(`contents[${index}] (model) calls functions without following a user turn or a function response, which Gemini rejects`, 'Please ensure that function call turn comes immediately after a user turn or after a function response turn.')];
  });
}

function signatureProblems(input: AcceptanceInput): Rejection[] {
  const contents = asArray(asRecord(input.body)['contents']).map(asRecord);
  const turnStart = contents.findLastIndex((content) => content['role'] !== 'model' && asArray(content['parts']).some((part) => asRecord(part)['functionResponse'] === undefined));
  return contents.flatMap((content, index) => {
    if (index < turnStart || content['role'] !== 'model') return [];
    const parts = asArray(content['parts']).map(asRecord);
    const partIndex = parts.findIndex((part) => part['functionCall'] !== undefined);
    if (partIndex === -1) return [];
    const part = parts[partIndex]!;
    const id = asRecord(part['functionCall'])['id'];
    const signature = input.sent.call(id, input.model)?.extras?.['thought_signature_b64'];
    if (typeof signature !== 'string' || part['thoughtSignature'] === signature) return [];
    return [
      rejection(
        `contents[${index}].parts[${partIndex}] replays function call ${JSON.stringify(id)} of the current turn without the thoughtSignature the model returned with it, which Gemini rejects`,
        part['thoughtSignature'] === undefined ? 'Function call is missing a thought_signature in functionCall parts. This is required for tools to work correctly.' : 'Corrupted thought signature.',
      ),
    ];
  });
}

function toolMediaProblems(input: AcceptanceInput): Rejection[] {
  if (!MULTIMODAL_RESPONSES.test(input.model ?? '')) return [];
  return asArray(asRecord(input.body)['contents']).map(asRecord).flatMap((content, index) => {
    const parts = asArray(content['parts']).map(asRecord);
    const partIndex = parts.findIndex((part, position) => parts[position - 1]?.['functionResponse'] !== undefined && RESPONSE_IMAGES.has(String(asRecord(part['inlineData'])['mimeType'])));
    if (partIndex === -1) return [];
    return [
      rejection(
        `contents[${index}].parts[${partIndex}] puts an image next to the function response it belongs to, which Gemini 3 rejects: it goes into functionResponse.parts`,
        'Requests ending with a model turn are not supported.',
      ),
    ];
  });
}

function fileProblems(input: AcceptanceInput): Rejection[] {
  return asArray(asRecord(input.body)['contents']).map(asRecord).flatMap((content, index) =>
    asArray(content['parts']).map(asRecord).flatMap((part, partIndex) =>
      [part, ...asArray(asRecord(part['functionResponse'])['parts']).map(asRecord)].flatMap((holder) => {
        const uri = asRecord(holder['fileData'])['fileUri'];
        if (typeof uri !== 'string' || FILE_URI.test(uri)) return [];
        return [rejection(`contents[${index}].parts[${partIndex}] has the file URI ${preview(uri)}, which Gemini rejects: it is neither a web URL nor a gs:// URI`, `Invalid or unsupported file uri: ${uri}`)];
      }),
    ),
  );
}

function declarationProblems(input: AcceptanceInput): Rejection[] {
  return asArray(asRecord(input.body)['tools']).flatMap((rawTool, toolIndex) =>
    asArray(asRecord(rawTool)['functionDeclarations']).flatMap((raw, index) => {
      const declaration = asRecord(raw);
      const where = `tools[${toolIndex}].functionDeclarations[${index}]`;
      return [
        nameProblem(where, declaration['name'], FUNCTION_NAME, 'Gemini'),
        isSet(declaration['parameters']) && isSet(declaration['parametersJsonSchema'])
          ? rejection(`${where} ${JSON.stringify(declaration['name'])} sets both parameters and parametersJsonSchema, which Gemini rejects: they are mutually exclusive`)
          : undefined,
      ].filter((problem) => problem !== undefined);
    }),
  );
}

function isSet(value: unknown): boolean {
  return value !== undefined && value !== null;
}
